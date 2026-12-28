use axum::{
    Router,
    body::{Body, HttpBody, to_bytes},
    extract::{
        DefaultBodyLimit, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, Request, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
mod performance;
mod records;
use futures_util::{SinkExt, StreamExt};
use orime::{extension_list, local_request, valid_job_id, valid_upstream};
use std::{
    hash::{DefaultHasher, Hasher},
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};

static TMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

async fn atomic_write(path: impl AsRef<Path>, bytes: &[u8]) -> std::io::Result<()> {
    let path = path.as_ref();
    let seq = TMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("tmp.{}.{seq}", std::process::id()));
    tokio::fs::write(&tmp, bytes).await?;
    if let Err(error) = tokio::fs::rename(&tmp, path).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(error);
    }
    Ok(())
}

struct App {
    upstream: String,
    deferred: bool,
    client: reqwest::Client,
    shutting_down: AtomicBool,
}
#[tokio::main]
async fn main() {
    let upstream = std::env::var("COMFY_URL")
        .unwrap_or("http://127.0.0.1:8188".into())
        .trim_end_matches('/')
        .to_string();
    assert!(
        valid_upstream(&upstream),
        "COMFY_URL must be a loopback http endpoint without a path"
    );
    let port: u16 = std::env::var("CANVAS_PORT")
        .unwrap_or("8199".into())
        .parse()
        .expect("invalid CANVAS_PORT");
    let app = Arc::new(App {
        upstream,
        deferred: performance::defer_start().await,
        shutting_down: AtomicBool::new(false),
        client: reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .build()
            .unwrap(),
    });
    let router = Router::new()
        .route("/", get(index))
        .route("/extensions/orime.js", get(bridge))
        .route("/canvas-api/status", get(status))
        .route(
            "/canvas-api/performance",
            get(performance::get).post(performance::save),
        )
        .route("/canvas-api/comfy/start", post(performance::start))
        .route("/canvas-api/comfy/release", post(performance::release))
        .route(
            "/canvas-api/health",
            get(|State(app): State<Arc<App>>| async move {
                axum::Json(serde_json::json!({
                    "service": "orime",
                    "pid": std::process::id(),
                    "deferred": app.deferred,
                }))
            }),
        )
        .route("/canvas-api/shutdown", post(shutdown))
        .route("/canvas-api/jobs", get(records::jobs))
        .route("/canvas-api/jobs/{id}", get(records::job))
        .route("/canvas-api/drafts", get(records::drafts).post(save_draft))
        .route("/canvas-api/drafts/{id}", get(records::draft))
        .route_service(
            "/canvas-api/recipes.mjs",
            tower_http::services::ServeFile::new("adapters/recipes.mjs"),
        )
        .route("/ws", get(ws))
        .nest_service(
            "/ui-assets",
            tower_http::services::ServeDir::new("web/ui-assets"),
        )
        .fallback(proxy)
        .layer(DefaultBodyLimit::max(8 * 1024 * 1024))
        .layer(middleware::from_fn(guard))
        .with_state(app);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .unwrap();
    println!("Orime: http://127.0.0.1:{port}");
    axum::serve(listener, router).await.unwrap();
}
async fn guard(request: Request<Body>, next: Next) -> Response {
    let h = request.headers();
    let host = h.get("host").and_then(|v| v.to_str().ok()).unwrap_or("");
    let origin = h.get("origin").and_then(|v| v.to_str().ok());
    if !local_request(host, origin) {
        return (StatusCode::FORBIDDEN, "Local origin required").into_response();
    }
    if request.method() == "POST"
        && matches!(
            request.uri().path(),
            "/canvas-api/shutdown"
                | "/canvas-api/performance"
                | "/canvas-api/comfy/start"
                | "/canvas-api/comfy/release"
        )
        && !orime::valid_control_origin(host, origin)
    {
        return (StatusCode::FORBIDDEN, "Matching local Origin required").into_response();
    }
    if h.get("sec-fetch-site").and_then(|v| v.to_str().ok()) == Some("cross-site")
        && !(request.method() == "GET"
            && h.get("sec-fetch-mode").and_then(|v| v.to_str().ok()) == Some("navigate"))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert("x-content-type-options", "nosniff".parse().unwrap());
    response
}
async fn shutdown(
    State(s): State<Arc<App>>,
    axum::Json(_): axum::Json<serde_json::Value>,
) -> Response {
    if s.shutting_down.swap(true, Ordering::SeqCst) {
        return (StatusCode::CONFLICT, "Shutdown already in progress").into_response();
    }
    let result =
        tokio::task::spawn_blocking(|| launcher("stop-orime.ps1", &["-KeepProcessId"])).await;
    if let Err(error) = result.unwrap_or_else(|e| Err(e.to_string())) {
        s.shutting_down.store(false, Ordering::SeqCst);
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("終了できませんでした: {error}"),
        )
            .into_response();
    }
    // Reply before exiting; the helper has already stopped only owned ComfyUI.
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_millis(500));
        std::process::exit(0);
    });
    axum::Json(serde_json::json!({"status":"stopping"})).into_response()
}
#[cfg(windows)]
fn launcher(script_name: &str, args: &[&str]) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    let script = std::env::current_dir()
        .map_err(|e| e.to_string())?
        .join(script_name);
    if !script.is_file() {
        return Err(format!("{script_name} がありません"));
    }
    // A long-lived ComfyUI can inherit PowerShell's pipes. Wait for the
    // launcher process only, leaving diagnostics in the server's stderr log.
    let status = std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(script)
        .args(args)
        .arg(std::process::id().to_string())
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .status()
        .map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(format!(
            "{script_name} の実行に失敗しました。.run のログを確認してください。"
        ));
    }
    Ok(())
}
#[cfg(not(windows))]
fn launcher(_: &str, _: &[&str]) -> Result<(), String> {
    // The managed launcher is Windows-only; other platforms stop just Orime.
    Ok(())
}
async fn index() -> Response {
    match tokio::fs::read("web/index.html").await {
        Ok(b) => ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], b).into_response(),
        Err(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            "Run npm install and npm run build first",
        )
            .into_response(),
    }
}
async fn bridge() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        tokio::fs::read_to_string("bridge/canvas.js")
            .await
            .unwrap_or_else(|_| include_str!("../bridge/canvas.js").into()),
    )
}
async fn save_draft(axum::Json(mut value): axum::Json<serde_json::Value>) -> Response {
    if !orime::valid_draft(&value) {
        return (
            StatusCode::BAD_REQUEST,
            "A workflow or canvas draft is required",
        )
            .into_response();
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let id = orime::next_draft_id();
    value["id"] = serde_json::json!(id);
    value["created"] = serde_json::json!(stamp.as_millis() as u64);
    let result = async {
        tokio::fs::create_dir_all("data/drafts").await?;
        atomic_write(
            format!("data/drafts/{id}.json"),
            &serde_json::to_vec(&value).unwrap(),
        )
        .await
    }
    .await;
    match result {
        Ok(_) => axum::Json(value).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}
async fn persist_history(value: &serde_json::Value) {
    if let Some(entries) = value.as_object() {
        for (id, history) in entries {
            if !valid_job_id(id) {
                continue;
            }
            let path = format!("data/jobs/{id}.json");
            if let Ok(bytes) = tokio::fs::read(&path).await
                && let Ok(mut record) = serde_json::from_slice::<serde_json::Value>(&bytes)
                && record.is_object()
            {
                let status = orime::history_status(history);
                let mut changed = record["status"] != status
                    || record.get("execution_status") != Some(&history["status"]);
                for kind in ["images", "audio"] {
                    let files = || {
                        history["outputs"]
                            .as_object()
                            .into_iter()
                            .flat_map(|o| o.values())
                            .flat_map(|o| o[kind].as_array().into_iter().flatten())
                            .filter(|i| i["type"] == "output" || i["type"] == "temp")
                    };
                    if record[kind]
                        .as_array()
                        .is_some_and(|old| old.iter().eq(files()))
                    {
                        continue;
                    }
                    record[kind] = serde_json::Value::Array(files().cloned().collect());
                    changed = true;
                }
                if !changed {
                    continue;
                }
                record["status"] = status.into();
                record["execution_status"] = history["status"].clone();
                let _ = atomic_write(&path, &serde_json::to_vec(&record).unwrap()).await;
            }
        }
    }
}
async fn status(State(s): State<Arc<App>>) -> Response {
    match s
        .client
        .get(format!("{}/system_stats", s.upstream))
        .timeout(Duration::from_secs(4))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => {
            axum::Json(serde_json::json!({"connected":true,"upstream":s.upstream})).into_response()
        }
        _ => {
            axum::Json(serde_json::json!({"connected":false,"upstream":s.upstream})).into_response()
        }
    }
}
async fn record_cancel(s: &App, id: &str) -> std::io::Result<()> {
    let path = std::path::PathBuf::from(format!("data/jobs/{id}.json"));
    if !tokio::fs::try_exists(&path).await? {
        return Ok(());
    }
    // A running interrupt is only a request. A dequeued job has no history entry.
    let queue = match s
        .client
        .get(format!("{}/queue", s.upstream))
        .timeout(Duration::from_secs(3))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r.json::<serde_json::Value>().await.ok(),
        _ => None,
    };
    let gone = queue.is_some_and(|q| {
        ["queue_running", "queue_pending"].iter().all(|key| {
            q[*key]
                .as_array()
                .is_some_and(|rows| rows.iter().all(|row| row[1] != id))
        })
    });
    // Keep the acknowledgement separate so concurrent history writes retain it.
    tokio::fs::write(
        path.with_extension("cancel"),
        if gone { "stopped" } else { "requested" },
    )
    .await
}
const MAX_PROXY_BODY: usize = 64 * 1024 * 1024;

fn matches_etag(headers: &HeaderMap, etag: &str) -> bool {
    headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .any(|tag| tag == "*" || tag.strip_prefix("W/").unwrap_or(tag) == etag)
}

async fn proxy(State(s): State<Arc<App>>, request: Request<Body>) -> Response {
    let (parts, body) = request.into_parts();
    let original = parts
        .uri
        .path_and_query()
        .map(|x| x.as_str())
        .unwrap_or("/");
    let mapped = orime::comfy_path(original);
    let path = mapped.as_str();
    let route = path.split('?').next().unwrap();
    let prompt = parts.method == "POST" && matches!(route, "/prompt" | "/api/prompt");
    let object_info = parts.method == "GET" && matches!(route, "/object_info" | "/api/object_info");
    let cancel_id = route
        .strip_prefix("/api/jobs/")
        .and_then(|p| p.strip_suffix("/cancel"))
        .filter(|id| parts.method == "POST" && valid_job_id(id));
    // Fixed loopback destination; never forward browser credentials or arbitrary Host.
    let mut req = s
        .client
        .request(parts.method, format!("{}{path}", s.upstream))
        .timeout(Duration::from_secs(120));
    let mut submitted = None;
    let mut overflow = None;
    if body.size_hint().lower() > MAX_PROXY_BODY as u64 {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    }
    if prompt {
        let Ok(bytes) = to_bytes(body, MAX_PROXY_BODY).await else {
            return StatusCode::PAYLOAD_TOO_LARGE.into_response();
        };
        submitted = serde_json::from_slice::<serde_json::Value>(&bytes).ok();
        req = req.body(bytes);
    } else if !body.is_end_stream() {
        if let Some(len) = body.size_hint().exact() {
            req = req.header(header::CONTENT_LENGTH, len);
        }
        // reqwest wraps stream errors as transport errors. Keep a separate
        // signal so an oversized chunked upload still returns 413, not 502.
        let exceeded = Arc::new(AtomicBool::new(false));
        overflow = Some(exceeded.clone());
        let mut remaining = MAX_PROXY_BODY;
        let stream = body.into_data_stream().map(move |chunk| {
            let bytes = chunk?;
            remaining = remaining.checked_sub(bytes.len()).ok_or_else(|| {
                exceeded.store(true, Ordering::Relaxed);
                axum::Error::new("proxy body too large")
            })?;
            Ok::<_, axum::Error>(bytes)
        });
        req = req.body(reqwest::Body::wrap_stream(stream));
    }
    for name in [
        header::CONTENT_TYPE,
        header::ACCEPT,
        header::RANGE,
        header::HeaderName::from_static("sec-fetch-dest"),
    ] {
        if let Some(v) = parts.headers.get(&name) {
            req = req.header(name, v);
        }
    }
    let result = req.send().await;
    if overflow.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    }
    let response = match result {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                format!("ComfyUIへ接続できません: {e}"),
            )
                .into_response();
        }
    };
    let status = response.status();
    if let Some(id) = cancel_id {
        return match response.json::<serde_json::Value>().await {
            Ok(value) => {
                if status.is_success()
                    && value["cancelled"] == true
                    && let Err(e) = record_cancel(&s, id).await
                {
                    eprintln!("Cannot persist cancellation of job {id}: {e}");
                }
                (status, axum::Json(value)).into_response()
            }
            Err(_) => StatusCode::BAD_GATEWAY.into_response(),
        };
    }
    if status.is_success() && (path.starts_with("/history/") || path.starts_with("/api/history/")) {
        return match response.json::<serde_json::Value>().await {
            Ok(value) => {
                persist_history(&value).await;
                (status, axum::Json(value)).into_response()
            }
            Err(_) => StatusCode::BAD_GATEWAY.into_response(),
        };
    }
    if let Some(submitted) = submitted {
        return match response.json::<serde_json::Value>().await {
            Ok(mut value) => {
                if status.is_success()
                    && let Some(id) = value["prompt_id"].as_str().filter(|id| valid_job_id(id))
                {
                    let saved = records::save_job(id, &submitted).await;
                    if let Err(e) = &saved {
                        eprintln!("Cannot persist job {id}: {e}");
                    }
                    if submitted["extra_data"]["aikimi"].is_object() {
                        value["orime_saved"] = saved.is_ok().into();
                    }
                }
                (status, axum::Json(value)).into_response()
            }
            Err(_) => StatusCode::BAD_GATEWAY.into_response(),
        };
    }
    if path == "/extensions" || path == "/api/extensions" {
        return match response.json::<serde_json::Value>().await {
            Ok(v) => (status, axum::Json(extension_list(v))).into_response(),
            Err(_) => StatusCode::BAD_GATEWAY.into_response(),
        };
    }
    let mut builder = Response::builder().status(status);
    for name in [
        header::CONTENT_TYPE,
        header::CACHE_CONTROL,
        header::VARY,
        header::CONTENT_DISPOSITION,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
    ] {
        if let Some(v) = response.headers().get(&name) {
            builder = builder.header(name, v);
        }
    }
    if object_info && status == StatusCode::OK {
        let Ok(bytes) = response.bytes().await else {
            return StatusCode::BAD_GATEWAY.into_response();
        };
        let mut hash = DefaultHasher::new();
        hash.write(&bytes);
        let etag = format!("\"{:016x}\"", hash.finish());
        builder = builder.header(header::ETAG, &etag);
        if matches_etag(&parts.headers, &etag) {
            return builder
                .status(StatusCode::NOT_MODIFIED)
                .body(Body::empty())
                .unwrap();
        }
        return builder.body(Body::from(bytes)).unwrap();
    }
    builder
        .body(Body::from_stream(response.bytes_stream()))
        .unwrap()
}
async fn ws(
    State(s): State<Arc<App>>,
    upgrade: WebSocketUpgrade,
    request: axum::extract::OriginalUri,
) -> Response {
    let url = format!("{}{}", s.upstream.replacen("http:", "ws:", 1), request.0);
    match tokio_tungstenite::connect_async(url).await {
        Ok((upstream, _)) => upgrade.on_upgrade(move |socket| tunnel(socket, upstream)),
        Err(_) => StatusCode::BAD_GATEWAY.into_response(),
    }
}
async fn tunnel(
    client: WebSocket,
    upstream: tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
) {
    use tokio_tungstenite::tungstenite::Message as T;
    let (mut cw, mut cr) = client.split();
    let (mut uw, mut ur) = upstream.split();
    let a = async {
        while let Some(Ok(m)) = cr.next().await {
            let m = match m {
                Message::Text(v) => T::Text(v.to_string().into()),
                Message::Binary(v) => T::Binary(v),
                Message::Ping(v) => T::Ping(v),
                Message::Pong(v) => T::Pong(v),
                Message::Close(_) => break,
            };
            if uw.send(m).await.is_err() {
                break;
            }
        }
    };
    let b = async {
        while let Some(Ok(m)) = ur.next().await {
            let m = match m {
                T::Text(v) => Message::Text(v.to_string().into()),
                T::Binary(v) => Message::Binary(v),
                T::Ping(v) => Message::Ping(v),
                T::Pong(v) => Message::Pong(v),
                T::Close(_) => break,
                _ => continue,
            };
            if cw.send(m).await.is_err() {
                break;
            }
        }
    };
    tokio::select! {_ = a=>{},_ = b=>{}}
}

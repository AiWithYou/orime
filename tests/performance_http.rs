use axum::{
    Json, Router,
    routing::{get, post},
};
use serde_json::{Value, json};
use std::{
    fs,
    net::TcpListener,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    time::Duration,
};

struct Server(Child, PathBuf);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
        let _ = std::fs::remove_dir_all(&self.1);
    }
}

async fn server(initial: Option<Value>, managed: bool) -> (Server, reqwest::Client, String) {
    with_upstream(initial, managed, "http://127.0.0.1:1").await
}

async fn with_upstream(
    initial: Option<Value>,
    managed: bool,
    upstream: &str,
) -> (Server, reqwest::Client, String) {
    let reservation = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = reservation.local_addr().unwrap().port();
    let dir = std::env::temp_dir().join(format!("orime-prefs-{}", orime::next_draft_id()));
    std::fs::create_dir(&dir).unwrap();
    if let Some(prefs) = initial {
        std::fs::create_dir(dir.join("data")).unwrap();
        std::fs::write(dir.join("data/performance.json"), prefs.to_string()).unwrap();
    }
    drop(reservation);
    let child = Command::new(env!("CARGO_BIN_EXE_orime"))
        .current_dir(&dir)
        .env("CANVAS_PORT", port.to_string())
        .env("COMFY_URL", upstream)
        .env("ORIME_MANAGED", if managed { "1" } else { "0" })
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let server = Server(child, dir);
    let client = reqwest::Client::new();
    let origin = format!("http://127.0.0.1:{port}");
    for _ in 0..100 {
        if client
            .get(format!("{origin}/canvas-api/health"))
            .send()
            .await
            .is_ok()
        {
            return (server, client, origin);
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    panic!("Server did not start")
}

async fn backend(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    url
}

#[tokio::test]
async fn preferences_survive_reload_and_manual_servers_never_manage_comfy() {
    let (server, client, origin) = server(None, false).await;
    let endpoint = format!("{origin}/canvas-api/performance");
    let file = server.1.join("data/performance.json");
    let get = || async {
        client
            .get(&endpoint)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json::<Value>()
            .await
            .unwrap()
    };
    let original = get().await;
    assert_eq!(original["managed"], false);
    assert_eq!(
        original["preferences"],
        json!({
            "preloadComfy":true, "preloadNodes":true, "autoRefresh":true,
            "unloadModels":false,"maskHistoryMiB":64
        })
    );
    assert!(!file.exists());
    let prefs = json!({
        "preloadComfy":false, "preloadNodes":false, "autoRefresh":false,
        "unloadModels":true,"maskHistoryMiB":128
    });
    for route in ["performance", "comfy/start", "comfy/release"] {
        let request = || {
            client
                .post(format!("{origin}/canvas-api/{route}"))
                .json(&prefs)
        };
        assert_eq!(request().send().await.unwrap().status(), 403);
        let reply = request().header("Origin", &origin).send().await.unwrap();
        assert_eq!(
            reply.status(),
            if route == "performance" { 200 } else { 409 }
        );
    }
    assert_eq!(get().await["preferences"], prefs);
    assert_eq!(
        serde_json::from_slice::<Value>(&std::fs::read(&file).unwrap()).unwrap(),
        prefs
    );
    for (key, value) in [
        ("maskHistoryMiB", json!(4096)),
        ("maskHistoryMiB", json!("64")),
        ("preloadComfy", json!("true")),
        ("python", json!("my-program")),
    ] {
        let mut invalid = prefs.clone();
        invalid[key] = value;
        let reply = client
            .post(&endpoint)
            .header("Origin", &origin)
            .json(&invalid)
            .send()
            .await
            .unwrap();
        assert!(reply.status().is_client_error());
    }
    assert_eq!(get().await["preferences"], prefs);
}

#[cfg(windows)]
#[tokio::test]
async fn launch_mode_uses_validated_settings_and_stays_fixed_until_restart() {
    let mut prefs = json!({
        "preloadComfy":false, "preloadNodes":false, "autoRefresh":false,
        "unloadModels":false,"maskHistoryMiB":64
    });
    for (initial, deferred) in [
        (json!({"preloadComfy":false}), false),
        (prefs.clone(), true),
    ] {
        let (_server, client, origin) = server(Some(initial), true).await;
        let get = |name: &'static str| {
            let request = client.get(format!("{origin}/canvas-api/{name}"));
            async move { request.send().await.unwrap().json::<Value>().await.unwrap() }
        };
        let current = get("performance").await;
        assert_eq!(current["managed"], true);
        assert_eq!(current["preferences"]["preloadComfy"], !deferred);
        assert_eq!(get("health").await["deferred"], deferred);
        prefs["preloadComfy"] = deferred.into();
        client
            .post(format!("{origin}/canvas-api/performance"))
            .header("Origin", &origin)
            .json(&prefs)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
        assert_eq!(get("performance").await["deferred"], deferred);
        assert_eq!(get("health").await["deferred"], deferred);
    }
}

#[cfg(windows)]
fn managed_sessions(
    server: &Server,
    other: &Server,
    origin: &str,
    upstream: &str,
) -> (PathBuf, PathBuf) {
    // Use the real launcher format, including .NET ticks and CIM precision.
    // The server's working directory contains no launcher it could invoke.
    let run = server.1.join(".run");
    fs::create_dir_all(&run).unwrap();
    fs::write(
        server.1.join("settings.local.json"),
        json!({
            "canvasPort": url::Url::parse(origin).unwrap().port().unwrap(),
            "comfyUrl": format!("{upstream}/"), "python": "fixture.exe", "comfyDirectory": "."
        })
        .to_string(),
    )
    .unwrap();
    let status = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            r#"
            $ErrorActionPreference = 'Stop'
            . ./scripts/process-lifecycle.ps1
            $server = Get-OrimeIdentity (Get-Process -Id $env:TEST_SERVER_ID)
            $other = Get-OrimeIdentity (Get-Process -Id $env:TEST_OTHER_ID)
            $engine = Get-OrimeSnapshot | Where-Object Id -eq ([int]$env:TEST_ENGINE_ID)
            if (-not $engine) { throw 'Missing mock listener process' }
            Write-OrimeProcesses (Get-OrimeSessionFile $env:TEST_RUN_DIR $server) @($server)
            Write-OrimeProcesses (Get-OrimeSessionFile $env:TEST_RUN_DIR $other) @($other,$engine)
        "#,
        ])
        .env("TEST_RUN_DIR", &run)
        .env("TEST_SERVER_ID", server.0.id().to_string())
        .env("TEST_OTHER_ID", other.0.id().to_string())
        .env("TEST_ENGINE_ID", std::process::id().to_string())
        .status()
        .unwrap();
    assert!(status.success());
    let session = |id| {
        let prefix = format!("session-{id}-");
        fs::read_dir(&run)
            .unwrap()
            .flatten()
            .find(|entry| entry.file_name().to_string_lossy().starts_with(&prefix))
            .unwrap()
            .path()
    };
    (session(server.0.id()), session(other.0.id()))
}

#[cfg(windows)]
#[tokio::test]
async fn native_release_requires_session_listener_lock_and_both_queues_idle() {
    use axum::extract::State;
    use std::os::windows::fs::OpenOptionsExt;
    struct Probe {
        lock: PathBuf,
        queue: Value,
        calls: Vec<Value>,
    }
    impl Probe {
        fn record(&mut self, call: Value) {
            assert_eq!(
                fs::File::open(&self.lock).unwrap_err().raw_os_error(),
                Some(32)
            );
            self.calls.push(call);
        }
    }
    type Shared = Arc<Mutex<Probe>>;
    let idle = json!({"queue_running": [], "queue_pending": []});
    let probe = Arc::new(Mutex::new(Probe {
        lock: PathBuf::new(),
        queue: idle.clone(),
        calls: Vec::new(),
    }));
    let url = backend(
        Router::new()
            .route(
                "/queue",
                get(|State(probe): State<Shared>| async move {
                    let mut probe = probe.lock().unwrap();
                    probe.record(json!("queue"));
                    Json(probe.queue.clone())
                }),
            )
            .route(
                "/free",
                post(
                    |State(probe): State<Shared>, Json(body): Json<Value>| async move {
                        probe.lock().unwrap().record(body);
                    },
                ),
            )
            .with_state(probe.clone()),
    )
    .await;
    let prefs = json!({
        "preloadComfy":true, "preloadNodes":true, "autoRefresh":true,
        "unloadModels":true, "maskHistoryMiB":64
    });
    let (other, _, _) = server(None, false).await;
    let (server, client, origin) = with_upstream(Some(prefs), true, &url).await;
    let (session, foreign) = managed_sessions(&server, &other, &origin, &url);
    let lock = server.1.join(".run/lifecycle.lock");
    probe.lock().unwrap().lock = lock.clone();
    let release = || {
        let request = client
            .post(format!("{origin}/canvas-api/comfy/release"))
            .header("Origin", &origin)
            .json(&json!({}))
            .timeout(Duration::from_secs(8));
        async move { request.send().await.unwrap().status() }
    };
    let write = |ledger: &Value| fs::write(&session, ledger.to_string()).unwrap();

    // Only the other server's session owns this listener. Even registering
    // a live but unrelated process in our session must not authorize release.
    let mut ledger: Value = serde_json::from_slice(&fs::read(&session).unwrap()).unwrap();
    let other_ledger: Value = serde_json::from_slice(&fs::read(&foreign).unwrap()).unwrap();
    assert_eq!(release().await, 200);
    ledger["processes"]
        .as_array_mut()
        .unwrap()
        .push(other_ledger["processes"][0].clone());
    write(&ledger);
    assert_eq!(release().await, 200);
    fs::remove_file(foreign).unwrap();
    ledger["processes"][1] = other_ledger["processes"][1].clone();
    write(&ledger);

    // A same-PID file for an older server must never be selected by glob.
    let stale = session.with_file_name(format!("session-{}-1.json", server.0.id()));
    fs::rename(&session, stale).unwrap();
    assert_eq!(release().await, 500);
    for (index, field, value) in [
        (0, "StartedUtcTicks", json!("1")),
        (0, "Path", json!("other.exe")),
        (1, "StartedUtcTicks", json!("1")),
        (1, "Path", json!("other.exe")),
        (1, "Id", json!(server.0.id())),
    ] {
        let mut invalid = ledger.clone();
        invalid["processes"][index][field] = value;
        write(&invalid);
        assert_eq!(release().await, if index == 0 { 500 } else { 200 });
    }
    write(&ledger);
    let settings = server.1.join("settings.local.json");
    let original = fs::read(&settings).unwrap();
    let mut changed: Value = serde_json::from_slice(&original).unwrap();
    changed["comfyUrl"] = json!("http://127.0.0.1:1");
    fs::write(&settings, changed.to_string()).unwrap();
    assert_eq!(release().await, 500);
    fs::write(&settings, original).unwrap();
    assert!(probe.lock().unwrap().calls.is_empty());

    for queue in [
        json!({"queue_running":[1], "queue_pending":[]}),
        json!({"queue_running":[], "queue_pending":[1]}),
        json!({"queue_running":[]}),
        json!({"queue_running":null, "queue_pending":[]}),
    ] {
        probe.lock().unwrap().queue = queue;
        assert_eq!(release().await, 200);
        assert_eq!(
            probe.lock().unwrap().calls.drain(..).collect::<Vec<_>>(),
            [json!("queue")]
        );
    }

    probe.lock().unwrap().queue = idle;
    let guard = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(0)
        .open(&lock)
        .unwrap();
    let pending = release();
    tokio::pin!(pending);
    assert!(
        tokio::time::timeout(Duration::from_millis(200), &mut pending)
            .await
            .is_err()
    );
    assert!(probe.lock().unwrap().calls.is_empty());
    drop(guard);
    assert_eq!(pending.await, 200);
    assert_eq!(
        probe.lock().unwrap().calls,
        [
            json!("queue"),
            json!({"unload_models":true, "free_memory":true})
        ]
    );
    assert!(fs::File::open(lock).is_ok());
}

#[tokio::test]
async fn submission_only_confirms_graphs_after_saving_them() {
    let prompt = post(|| async { Json(json!({"prompt_id":"test-job"})) });
    let url = backend(
        Router::new()
            .route("/prompt", prompt.clone())
            .route("/api/prompt", prompt),
    )
    .await;
    let (server, client, origin) = with_upstream(None, false, &url).await;
    let input = json!({
        "prompt":{"1":{"class_type":"SaveImage"}},
        "extra_data":{"aikimi":{"family":"sdxl"},"extra_pnginfo":{"workflow":{"nodes":[{"id":1}]}}}
    });
    let submit = |route: &str, payload: Value| {
        let request = client
            .post(format!("{origin}{route}"))
            .header("Origin", &origin)
            .json(&payload);
        async move {
            request
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap()
                .json::<Value>()
                .await
                .unwrap()
        }
    };
    let data = server.1.join("data");
    std::fs::write(&data, b"blocked").unwrap();
    let pending = submit("/prompt", input.clone()).await;
    assert_eq!(pending["prompt_id"], "test-job");
    assert_eq!(pending["orime_saved"], false);
    std::fs::remove_file(data).unwrap();
    let saved = submit("/api/prompt?client=orime", input.clone()).await;
    assert_eq!(saved["orime_saved"], true);
    let job: Value = client
        .get(format!("{origin}/canvas-api/jobs/test-job"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(job["api"], input["prompt"]);
    assert_eq!(
        job["workflow"],
        input["extra_data"]["extra_pnginfo"]["workflow"]
    );
    let external = submit("/prompt", json!({"prompt":input["prompt"]})).await;
    assert_eq!(external, json!({"prompt_id":"test-job"}));
}

#[tokio::test]
async fn object_info_revalidates_the_current_bytes_on_both_routes() {
    use axum::http::StatusCode;
    let info = Arc::new(Mutex::new((StatusCode::OK, r#"{"Node":1}"#)));
    let current = info.clone();
    let url = backend(Router::new().fallback(get(move || async move {
        let (status, bytes) = *current.lock().unwrap();
        (
            status,
            [
                ("content-type", "application/json"),
                ("cache-control", "no-cache"),
                ("vary", "Accept"),
            ],
            bytes,
        )
    })))
    .await;
    let (_server, client, origin) = with_upstream(None, false, &url).await;
    let request = |path: &str| client.get(format!("{origin}{path}"));
    let first = request("/object_info").send().await.unwrap();
    let etag = first.headers()["etag"].to_str().unwrap().to_owned();
    assert!(etag.starts_with('"') && etag.ends_with('"'));
    assert_eq!(first.text().await.unwrap(), r#"{"Node":1}"#);
    for (path, condition) in [
        ("/object_info", etag.clone()),
        ("/api/object_info?refresh=1", format!("\"older\", W/{etag}")),
        ("/api/object_info", "*".to_string()),
    ] {
        let response = request(path)
            .header("if-none-match", condition)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 304);
        assert_eq!(response.headers()["etag"], etag);
        assert_eq!(response.headers()["cache-control"], "no-cache");
        assert_eq!(response.headers()["vary"], "Accept");
        assert!(response.bytes().await.unwrap().is_empty());
    }
    *info.lock().unwrap() = (StatusCode::OK, r#"{"Node":2}"#);
    let changed = request("/api/object_info")
        .header("if-none-match", &etag)
        .send()
        .await
        .unwrap();
    assert_eq!(changed.status(), 200);
    assert_ne!(changed.headers()["etag"], etag);
    assert_eq!(changed.text().await.unwrap(), r#"{"Node":2}"#);
    let other = request("/object_info/Node")
        .header("if-none-match", "*")
        .send()
        .await
        .unwrap();
    assert_eq!(other.status(), 200);
    assert!(!other.headers().contains_key("etag"));
    *info.lock().unwrap() = (StatusCode::BAD_GATEWAY, "offline");
    let failed = request("/object_info")
        .header("if-none-match", "*")
        .send()
        .await
        .unwrap();
    assert_eq!(failed.status(), 502);
    assert_eq!(failed.text().await.unwrap(), "offline");
}

#[tokio::test]
async fn upload_reaches_the_upstream_before_the_client_finishes() {
    use axum::{body::Body, http::HeaderMap};
    use futures_util::{StreamExt, stream};
    let received = Arc::new(tokio::sync::Notify::new());
    let notify = received.clone();
    let url = backend(Router::new().route(
        "/upload/image",
        post(move |headers: HeaderMap, body: Body| async move {
            assert_eq!(headers["content-type"], "image/png");
            assert!(!headers.contains_key("cookie"));
            let mut stream = body.into_data_stream();
            let mut data = Vec::new();
            while let Some(chunk) = stream.next().await {
                data.extend_from_slice(&chunk.unwrap());
                notify.notify_one();
            }
            data
        }),
    ))
    .await;
    let (_server, client, origin) = with_upstream(None, false, &url).await;
    // Buffering the entire body before opening the upstream request deadlocks here.
    let chunks =
        stream::iter([Ok::<_, std::io::Error>("prefix")]).chain(stream::once(async move {
            received.notified().await;
            Ok("suffix")
        }));
    let response = client
        .post(format!("{origin}/upload/image"))
        .header("Content-Type", "image/png")
        .header("Cookie", "private=1")
        .body(reqwest::Body::wrap_stream(chunks))
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .unwrap();
    assert_eq!(response.text().await.unwrap(), "prefixsuffix");
}

#[tokio::test]
async fn proxy_enforces_the_same_64_mib_limit_for_declared_and_chunked_uploads() {
    use axum::body::{Body, Bytes};
    use futures_util::{StreamExt, stream};
    const LIMIT: usize = 64 * 1024 * 1024;
    let url = backend(Router::new().route(
        "/upload/image",
        post(|body: Body| async move {
            let mut body = body.into_data_stream();
            let mut size = 0;
            while let Some(Ok(bytes)) = body.next().await {
                size += bytes.len();
            }
            size.to_string()
        }),
    ))
    .await;
    let (_server, client, origin) = with_upstream(None, false, &url).await;
    let upload = || {
        client
            .post(format!("{origin}/upload/image"))
            .timeout(Duration::from_secs(20))
    };
    let declared = upload()
        .header("Content-Length", LIMIT + 1)
        .body(reqwest::Body::wrap_stream(stream::pending::<
            Result<Bytes, std::io::Error>,
        >()))
        .send()
        .await
        .unwrap();
    assert_eq!(declared.status(), 413);
    for excess in [0, 1] {
        let chunk = Bytes::from(vec![0; 64 * 1024]);
        let chunks = stream::iter(
            (0..LIMIT / chunk.len()).map(move |_| Ok::<_, std::io::Error>(chunk.clone())),
        )
        .chain(stream::iter([Ok(Bytes::from(vec![0; excess]))]));
        let response = upload()
            .body(reqwest::Body::wrap_stream(chunks))
            .send()
            .await
            .unwrap();
        if excess == 0 {
            assert_eq!(response.status(), 200);
            assert_eq!(response.text().await.unwrap(), LIMIT.to_string());
        } else {
            assert_eq!(response.status(), 413);
        }
    }
}

#[tokio::test]
async fn history_writes_only_when_a_persisted_field_changes() {
    let url = backend(Router::new().route("/history/job", get(|| async {
        Json(json!({"job":{
            "status":{"completed":true, "messages":[]},
            "outputs":{"1":{"images":[{"filename":"a.png","type":"output"}],
                "audio":[{"filename":"b.flac","type":"temp"},{"filename":"ignore","type":"input"}]}}
        }}))
    }))).await;
    let (server, client, origin) = with_upstream(None, false, &url).await;
    let jobs = server.1.join("data/jobs");
    fs::create_dir_all(&jobs).unwrap();
    let path = jobs.join("job.json");
    let expected = json!({
        "id":"job", "workflow":{"nodes":[1]}, "status":"完了",
        "images":[{"filename":"a.png","type":"output"}],
        "audio":[{"filename":"b.flac","type":"temp"}],
        "execution_status":{"completed":true,"messages":[]}
    });
    let poll = || async {
        client
            .get(format!("{origin}/history/job"))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
    };
    for key in ["status", "images", "audio", "execution_status"] {
        let mut stale = expected.clone();
        stale[key] = Value::Null;
        fs::write(&path, stale.to_string()).unwrap();
        poll().await;
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).unwrap(),
            expected,
            "{key}"
        );
    }
    // Force a distinguishable timestamp even on coarse filesystems.
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH + Duration::from_secs(86_400))
        .unwrap();
    let modified = || fs::metadata(&path).unwrap().modified().unwrap();
    let before = modified();
    poll().await;
    assert_eq!(modified(), before);
}

#[tokio::test]
async fn lists_are_bounded_and_full_graphs_load_on_demand() {
    let (server, client, origin) = server(None, false).await;
    for (kind, limit) in [("jobs", 100), ("drafts", 30)] {
        let dir = server.1.join("data").join(kind);
        std::fs::create_dir_all(&dir).unwrap();
        let endpoint = format!("{origin}/canvas-api/{kind}");
        let full = |n| {
            json!({
                "id": format!("item-{n}"), "created": n, "family":"sdxl",
                "status":"完了", "prompt":"test", "images":[{"filename":"file.png"}],
                "workflow":{"nodes":[{"id":n}]}, "api":{"1":{"class_type":"SaveImage"}},
                "settings":{"steps":25}, "execution_status":{"messages":[["execution_success",{}]]}
            })
        };
        for n in (0..=105).rev() {
            std::fs::write(dir.join(format!("item-{n}.json")), full(n).to_string()).unwrap();
        }
        std::fs::write(dir.join("broken.json"), b"not json").unwrap();
        let list = client
            .get(&endpoint)
            .send()
            .await
            .unwrap()
            .json::<Vec<Value>>()
            .await
            .unwrap();
        assert_eq!(list.len(), limit);
        for (i, item) in list.iter().enumerate() {
            assert_eq!(item["created"], 105 - i);
            for key in ["workflow", "api", "settings", "execution_status"] {
                assert!(item.get(key).is_none(), "{key} should be fetched on demand");
            }
        }
        if kind == "jobs" {
            assert_eq!(list[0]["hasGraph"], true);
            assert_eq!(list[0]["images"][0]["filename"], "file.png");
        } else {
            assert_eq!(
                list[0],
                json!({"id":"item-105","family":"sdxl","created":105})
            );
        }
        let selected = client
            .get(format!("{endpoint}/item-105"))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert_eq!(selected, full(105));
        for bad in ["missing", "..%2Fitem-2", "item-2.json", "broken"] {
            let response = client
                .get(format!("{endpoint}/{bad}"))
                .send()
                .await
                .unwrap();
            assert!(response.status().is_client_error(), "{bad}");
        }
    }
}

use axum::{Router, http::HeaderMap, routing::get};
use std::{
    net::TcpListener,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    time::Duration,
};

struct Fixture {
    child: Child,
    dir: PathBuf,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[tokio::test]
async fn view_preserves_destination_and_svg_response_headers() {
    let backend = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let upstream = backend.local_addr().unwrap();
    let seen = Arc::new(Mutex::new(Vec::<Option<String>>::new()));
    let seen_req = Arc::clone(&seen);
    let mock = Router::new().route(
        "/view",
        get(move |headers: HeaderMap| {
            let seen_req = Arc::clone(&seen_req);
            async move {
                let dest = headers
                    .get("sec-fetch-dest")
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_owned);
                seen_req.lock().unwrap().push(dest.clone());
                let mut result = HeaderMap::new();
                let image = dest.as_deref() == Some("image");
                result.insert(
                    "content-type",
                    if image {
                        "image/svg+xml"
                    } else {
                        "application/octet-stream"
                    }
                    .parse()
                    .unwrap(),
                );
                if !image {
                    result.insert(
                        "content-disposition",
                        r#"attachment; filename="out.svg""#.parse().unwrap(),
                    );
                }
                result.insert("vary", "Sec-Fetch-Dest".parse().unwrap());
                result.insert("cache-control", "no-store".parse().unwrap());
                result.insert("x-content-type-options", "nosniff".parse().unwrap());
                (result, "<svg/>")
            }
        }),
    );
    let task = tokio::spawn(async move { axum::serve(backend, mock).await.unwrap() });
    let port_reservation = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = port_reservation.local_addr().unwrap().port();
    let dir = std::env::temp_dir().join(format!("orime-{}-{port}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    drop(port_reservation);
    let child = Command::new(env!("CARGO_BIN_EXE_orime"))
        .current_dir(&dir)
        .env("CANVAS_PORT", port.to_string())
        .env("COMFY_URL", format!("http://{upstream}"))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let _fixture = Fixture { child, dir };
    let client = reqwest::Client::new();
    let url = format!("http://127.0.0.1:{port}");
    for _ in 0..100 {
        if client
            .get(format!("{url}/canvas-api/jobs"))
            .send()
            .await
            .is_ok()
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    for dest in [Some("image"), None, Some("document"), Some("empty")] {
        let mut request = client.get(format!("{url}/view?filename=out.svg"));
        if let Some(value) = dest {
            request = request.header("sec-fetch-dest", value);
        }
        let response = request.send().await.unwrap().error_for_status().unwrap();
        let h = response.headers();
        if dest == Some("image") {
            assert_eq!(h["content-type"], "image/svg+xml");
        } else {
            assert_eq!(h["content-type"], "application/octet-stream");
            assert_eq!(
                h["content-disposition"],
                r#"attachment; filename="out.svg""#
            );
        }
        assert_eq!(h["vary"], "Sec-Fetch-Dest");
        assert_eq!(h["cache-control"], "no-store");
        assert_eq!(h["x-content-type-options"], "nosniff");
        assert_eq!(response.text().await.unwrap(), "<svg/>");
    }
    assert_eq!(
        *seen.lock().unwrap(),
        vec![
            Some("image".to_string()),
            None,
            Some("document".to_string()),
            Some("empty".to_string()),
        ]
    );
    task.abort();
}

use serde_json::{Value, json};
use std::{
    net::TcpListener,
    path::PathBuf,
    process::{Child, Command, Stdio},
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

#[tokio::test]
async fn submission_only_confirms_graphs_after_saving_them() {
    use axum::{Json, Router, routing::post};
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let backend = Router::new().route(
        "/prompt",
        post(|| async { Json(json!({"prompt_id":"test-job"})) }),
    );
    let task = tokio::spawn(async move { axum::serve(listener, backend).await.unwrap() });
    let (server, client, origin) = with_upstream(None, false, &url).await;
    let input = json!({
        "prompt":{"1":{"class_type":"SaveImage"}},
        "extra_data":{"aikimi":{"family":"sdxl"},"extra_pnginfo":{"workflow":{"nodes":[{"id":1}]}}}
    });
    let submit = |payload: Value| {
        let request = client
            .post(format!("{origin}/prompt"))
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
    let pending = submit(input.clone()).await;
    assert_eq!(pending["prompt_id"], "test-job");
    assert_eq!(pending["orime_saved"], false);
    std::fs::remove_file(data).unwrap();
    let saved = submit(input.clone()).await;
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
    let external = submit(json!({"prompt":input["prompt"]})).await;
    assert_eq!(external, json!({"prompt_id":"test-job"}));
    task.abort();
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

use crate::{App, atomic_write, launcher};
use axum::{
    Json,
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::sync::Arc;

const FILE: &str = "data/performance.json";

fn defaults() -> Value {
    json!({
        "preloadComfy": true,
        "preloadNodes": true,
        "autoRefresh": true,
        "unloadModels": false,
        "maskHistoryMiB": 64
    })
}

fn valid(value: &Value) -> bool {
    let Some(fields) = value.as_object() else {
        return false;
    };
    fields.len() == 5
        && [
            "preloadComfy",
            "preloadNodes",
            "autoRefresh",
            "unloadModels",
        ]
        .iter()
        .all(|key| value[key].is_boolean())
        && matches!(value["maskHistoryMiB"].as_u64(), Some(16 | 64 | 128 | 256))
}

async fn preferences() -> Value {
    tokio::fs::read(FILE)
        .await
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .filter(valid)
        .unwrap_or_else(defaults)
}

fn managed() -> bool {
    cfg!(windows) && std::env::var("ORIME_MANAGED").as_deref() == Ok("1")
}

pub async fn defer_start() -> bool {
    managed() && preferences().await["preloadComfy"] == false
}

pub async fn get(State(app): State<Arc<App>>) -> Json<Value> {
    Json(json!({
        "preferences": preferences().await,
        "managed": managed(),
        "deferred": app.deferred,
    }))
}

pub async fn save(Json(value): Json<Value>) -> Response {
    if !valid(&value) {
        return (StatusCode::BAD_REQUEST, "パフォーマンス設定が不正です").into_response();
    }
    if tokio::fs::create_dir_all("data").await.is_err()
        || atomic_write(FILE, value.to_string().as_bytes())
            .await
            .is_err()
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            "設定を保存できませんでした",
        )
            .into_response();
    }
    Json(value).into_response()
}

pub async fn start(Json(_): Json<Value>) -> Response {
    control("Start").await
}

pub async fn release(Json(_): Json<Value>) -> Response {
    if preferences().await["unloadModels"] != true {
        return StatusCode::CONFLICT.into_response();
    }
    control("Release").await
}

async fn control(action: &'static str) -> Response {
    if !managed() {
        return (StatusCode::CONFLICT, "専用のComfyUIがありません").into_response();
    }
    let result = tokio::task::spawn_blocking(move || {
        launcher("start-orime.ps1", &["-ComfyAction", action, "-ServerId"])
    })
    .await;
    match result.unwrap_or_else(|error| Err(error.to_string())) {
        Ok(()) => Json(json!({"ok": true})).into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error).into_response(),
    }
}

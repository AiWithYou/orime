use axum::{
    Json,
    extract::Path,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use orime::valid_job_id;
use serde_json::{Value, json};
use std::fs;

const JOBS: &str = "data/jobs";
const DRAFTS: &str = "data/drafts";

pub async fn jobs() -> Response {
    list(JOBS, 100).await
}
pub async fn drafts() -> Response {
    list(DRAFTS, 30).await
}
pub async fn job(Path(id): Path<String>) -> Response {
    detail(JOBS, &id).await
}
pub async fn draft(Path(id): Path<String>) -> Response {
    detail(DRAFTS, &id).await
}

pub async fn save_job(id: &str, submission: &Value) -> std::io::Result<()> {
    let created = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let metadata = &submission["extra_data"]["aikimi"];
    let record = json!({
        "id": id,
        "created": created,
        "status": "未確認",
        "family": metadata["family"].as_str().unwrap_or("ComfyUI"),
        "prompt": metadata["prompt"].as_str().unwrap_or(""),
        "workflow": submission["extra_data"]["extra_pnginfo"]["workflow"],
        "api": submission["prompt"],
        "images": []
    });
    tokio::fs::create_dir_all(JOBS).await?;
    crate::atomic_write(format!("{JOBS}/{id}.json"), &serde_json::to_vec(&record)?).await
}

async fn detail(folder: &str, id: &str) -> Response {
    if valid_job_id(id)
        && let Ok(bytes) = tokio::fs::read(format!("{folder}/{id}.json")).await
        && let Ok(record) = serde_json::from_slice::<Value>(&bytes)
        && record["id"] == id
    {
        return Json(record).into_response();
    }
    (
        StatusCode::NOT_FOUND,
        "保存したデータを読み込めませんでした。",
    )
        .into_response()
}

// Read a directory on one blocking worker. Keep at most the visible summaries
// plus the single record being decoded, regardless of workflow size.
async fn list(folder: &'static str, limit: usize) -> Response {
    match tokio::task::spawn_blocking(move || recent(folder, limit)).await {
        Ok(records) => Json(records).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

fn recent(folder: &str, limit: usize) -> Vec<Value> {
    let mut rows = Vec::with_capacity(limit + 1);
    let Ok(entries) = fs::read_dir(folder) else {
        return rows;
    };
    let created = |row: &Value| row["created"].as_u64().unwrap_or(0);
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().is_none_or(|ext| ext != "json") {
            continue;
        }
        let Some(record) = fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        else {
            continue;
        };
        let Some(id) = record["id"].as_str().filter(|s| valid_job_id(s)) else {
            continue;
        };
        if path.file_stem().and_then(|s| s.to_str()) != Some(id) {
            continue;
        }
        let time = created(&record);
        let pos = rows.partition_point(|row| created(row) >= time);
        if pos >= limit {
            continue;
        }
        let summary = if folder == JOBS {
            job_summary(record)
        } else {
            json!({"id": id, "family": record["family"], "created": time})
        };
        rows.insert(pos, summary);
        rows.truncate(limit);
    }
    if folder == JOBS {
        for row in &mut rows {
            let id = row["id"].as_str().unwrap();
            if let Ok(receipt) = fs::read(format!("{JOBS}/{id}.cancel")) {
                row["cancelRequested"] = true.into();
                if !matches!(row["status"].as_str(), Some("完了" | "失敗" | "停止")) {
                    row["status"] = if receipt == b"stopped" {
                        "停止"
                    } else {
                        "停止要求中"
                    }
                    .into();
                }
            }
        }
    }
    rows
}

fn job_summary(mut record: Value) -> Value {
    let failed = record["status"] == "失敗";
    record["hasGraph"] =
        (record["workflow"]["nodes"].is_array() || record["api"].is_object()).into();
    record.as_object_mut().unwrap().retain(|key, _| {
        matches!(
            key.as_str(),
            "id" | "created"
                | "status"
                | "family"
                | "prompt"
                | "images"
                | "audio"
                | "hasGraph"
                | "error"
                | "cancelRequested"
        ) || (failed && key == "execution_status")
    });
    record
}

use axum::{
    Json,
    extract::Path,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use orime::valid_job_id;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    path::{Path as FsPath, PathBuf},
    sync::{LazyLock, Mutex},
    time::SystemTime,
};

const JOBS: &str = "data/jobs";
const DRAFTS: &str = "data/drafts";

type SummaryCache = HashMap<(PathBuf, SystemTime, u64), Value>;
static JOB_CACHE: LazyLock<Mutex<SummaryCache>> = LazyLock::new(Mutex::default);
static DRAFT_CACHE: LazyLock<Mutex<SummaryCache>> = LazyLock::new(Mutex::default);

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
    let created = SystemTime::now()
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

// Separate locks let drafts and jobs load independently. Only compact summaries
// survive a scan; full graphs are still read on demand by detail().
async fn list(folder: &'static str, limit: usize) -> Response {
    let jobs = folder == JOBS;
    let cache = if jobs { &JOB_CACHE } else { &DRAFT_CACHE };
    match tokio::task::spawn_blocking(move || recent(FsPath::new(folder), limit, jobs, cache)).await
    {
        Ok(records) => Json(records).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

fn read_summary(path: &FsPath, jobs: bool) -> Option<Value> {
    let record: Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    let id = record["id"].as_str().filter(|s| valid_job_id(s))?;
    if path.file_stem()?.to_str()? != id {
        return None;
    }
    Some(if jobs {
        job_summary(record)
    } else {
        json!({"id": id, "family": record["family"], "created": record["created"].as_u64().unwrap_or(0)})
    })
}

fn recent(folder: &FsPath, limit: usize, jobs: bool, cache: &Mutex<SummaryCache>) -> Vec<Value> {
    let mut cache = cache.lock().unwrap_or_else(|err| err.into_inner());
    let mut rows = Vec::with_capacity(limit + 1);
    let Ok(entries) = fs::read_dir(folder) else {
        cache.clear();
        return rows;
    };
    // Move matching entries into the new map so deleted and superseded keys expire.
    let mut next = HashMap::with_capacity(cache.len());
    let created = |row: &Value| row["created"].as_u64().unwrap_or(0);
    let mut consider = |summary: &Value| {
        let time = created(summary);
        let pos = rows.partition_point(|row| created(row) >= time);
        if pos < limit {
            rows.insert(pos, summary.clone());
            rows.truncate(limit);
        }
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().is_none_or(|ext| ext != "json") {
            continue;
        }
        if let Ok(metadata) = entry.metadata()
            && metadata.is_file()
            && let Ok(modified) = metadata.modified()
        {
            let key = (path, modified, metadata.len());
            if let Some(summary) = cache.remove(&key).or_else(|| read_summary(&key.0, jobs)) {
                consider(&summary);
                next.insert(key, summary);
            }
        } else if let Some(summary) = read_summary(&path, jobs) {
            // A symlink's own timestamp cannot validate its target.
            consider(&summary);
        }
    }
    *cache = next;
    drop(cache);
    // Cancellation receipts change independently of the JSON record.
    if jobs {
        for row in &mut rows {
            let id = row["id"].as_str().unwrap();
            if let Ok(receipt) = fs::read(folder.join(format!("{id}.cancel"))) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    struct TestDir(PathBuf);

    impl TestDir {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("orime-records-{}", orime::next_draft_id()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn summary_cache_hits_and_invalidates_on_mtime_length_and_deletion() {
        let dir = TestDir::new();
        let cache = Mutex::default();
        let path = dir.0.join("abc.json");
        let read = || recent(&dir.0, 100, true, &cache);
        let write = |prompt: &str, time| {
            let data = json!({"id":"abc", "created":7, "prompt":prompt, "api":{}, "workflow":{"nodes":[]}});
            fs::write(&path, data.to_string()).unwrap();
            fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(UNIX_EPOCH + Duration::from_secs(time))
                .unwrap();
        };
        write("old", 1_700_000_000);
        let first = read();
        assert_eq!(first[0]["hasGraph"], true);
        assert!(first[0].get("api").is_none() && first[0].get("workflow").is_none());
        // A marker only in memory distinguishes a cache hit from a second parse.
        cache.lock().unwrap().values_mut().next().unwrap()["prompt"] = "cached".into();
        assert_eq!(read()[0]["prompt"], "cached");
        write("new", 1_700_000_010);
        assert_eq!(read()[0]["prompt"], "new");
        write("longer", 1_700_000_010);
        assert_eq!(read()[0]["prompt"], "longer");
        assert_eq!(cache.lock().unwrap().len(), 1);
        fs::remove_file(path).unwrap();
        assert!(read().is_empty());
        assert!(cache.lock().unwrap().is_empty());
    }

    #[test]
    fn cancellation_receipts_do_not_stick_to_cached_summaries() {
        let dir = TestDir::new();
        let cache = Mutex::default();
        let receipt = dir.0.join("a.cancel");
        fs::write(dir.0.join("a.json"), r#"{"id":"a","status":"生成中"}"#).unwrap();
        let read = || recent(&dir.0, 100, true, &cache);
        assert_eq!(read()[0]["status"], "生成中");
        fs::write(&receipt, "requested").unwrap();
        assert_eq!(read()[0]["status"], "停止要求中");
        fs::write(&receipt, "stopped").unwrap();
        assert_eq!(read()[0]["status"], "停止");
        fs::remove_file(receipt).unwrap();
        let restored = read();
        assert_eq!(restored[0]["status"], "生成中");
        assert!(restored[0].get("cancelRequested").is_none());
    }

    #[test]
    fn drafts_cache_only_valid_summaries_even_beyond_the_visible_limit() {
        let dir = TestDir::new();
        let cache = Mutex::default();
        for (id, created) in [("old", 1), ("new", 2)] {
            let data =
                json!({"id":id,"created":created,"family":"sdxl","settings":{"prompt":"draft"}});
            fs::write(dir.0.join(format!("{id}.json")), data.to_string()).unwrap();
        }
        fs::write(dir.0.join("wrong.json"), r#"{"id":"other"}"#).unwrap();
        fs::write(dir.0.join("broken.json"), "{").unwrap();
        let read = || recent(&dir.0, 1, false, &cache);
        assert_eq!(read(), [json!({"id":"new","created":2,"family":"sdxl"})]);
        assert_eq!(cache.lock().unwrap().len(), 2);
        fs::remove_file(dir.0.join("new.json")).unwrap();
        assert_eq!(read(), [json!({"id":"old","created":1,"family":"sdxl"})]);
        assert_eq!(cache.lock().unwrap().len(), 1);
    }
}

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
    if !managed() {
        return (StatusCode::CONFLICT, "専用のComfyUIがありません").into_response();
    }
    let result = tokio::task::spawn_blocking(|| {
        launcher("start-orime.ps1", &["-ComfyAction", "Start", "-ServerId"])
    })
    .await;
    match result.unwrap_or_else(|error| Err(error.to_string())) {
        Ok(()) => Json(json!({"ok": true})).into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error).into_response(),
    }
}

pub async fn release(
    #[cfg(windows)] State(app): State<Arc<App>>,
    Json(_): Json<Value>,
) -> Response {
    if preferences().await["unloadModels"] != true {
        return StatusCode::CONFLICT.into_response();
    }
    if !managed() {
        return (StatusCode::CONFLICT, "専用のComfyUIがありません").into_response();
    }
    #[cfg(windows)]
    if let Err(error) = native::release(&app).await {
        eprintln!("Cannot release ComfyUI models: {error}");
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            "モデルを解放できませんでした",
        )
            .into_response();
    }
    Json(json!({"ok": true})).into_response()
}

#[cfg(windows)]
mod native {
    use super::{App, Value};
    use std::{
        collections::HashMap,
        fs,
        net::{Ipv4Addr, Ipv6Addr, SocketAddr},
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
        time::{Duration, Instant},
    };

    type Error = Box<dyn std::error::Error + Send + Sync>;
    const TIMEOUT: Duration = Duration::from_secs(4);

    // Interoperate with Enter-OrimeLifecycle's FileShare.None, including
    // its retry policy. The file stays on disk when the handle is dropped.
    async fn lifecycle_lock() -> std::io::Result<tokio::fs::File> {
        tokio::fs::create_dir_all(".run").await?;
        let start = Instant::now();
        loop {
            match tokio::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .share_mode(0)
                .open(".run/lifecycle.lock")
                .await
            {
                Err(e)
                    if e.raw_os_error() == Some(32)
                        && start.elapsed() < Duration::from_secs(15) =>
                {
                    tokio::time::sleep(Duration::from_millis(75)).await;
                }
                result => return result,
            }
        }
    }

    pub(super) async fn release(app: &App) -> Result<(), Error> {
        let _lock = lifecycle_lock().await?;
        let upstream = app.upstream.clone();
        let Some((address, engine)) =
            tokio::task::spawn_blocking(move || owned_listener(&upstream)).await??
        else {
            return Ok(());
        };
        // Use the exact loopback address we checked, including for localhost.
        let queue = app
            .client
            .get(format!("http://{address}/queue"))
            .timeout(TIMEOUT)
            .send()
            .await?;
        if !queue.status().is_success() {
            return Err(format!("queue: {}", queue.status()).into());
        }
        let queue = queue.json::<Value>().await?;
        if !["queue_running", "queue_pending"]
            .iter()
            .all(|key| queue[*key].as_array().is_some_and(Vec::is_empty))
            || !engine.listening(address, false)
        {
            return Ok(());
        }

        // The listener can change during /queue or while connecting. Withhold
        // the payload until the HTTP client has selected a live connection.
        const FREE: &str = r#"{"unload_models":true,"free_memory":true}"#;
        let body = reqwest::Body::wrap_stream(futures_util::stream::once(async move {
            engine
                .listening(address, true)
                .then_some(FREE)
                .ok_or("ComfyUI connection changed")
        }));
        let mut response = app
            .client
            .post(format!("http://{address}/free"))
            .timeout(TIMEOUT)
            .header("Content-Type", "application/json")
            .header("Content-Length", FREE.len())
            .body(body)
            .send()
            .await?;
        if !response.status().is_success() {
            return Err(format!("free: {}", response.status()).into());
        }
        while response.chunk().await?.is_some() {}
        Ok(())
    }

    fn read_json(path: &str) -> Result<Value, Error> {
        let bytes = fs::read(path)?;
        Ok(serde_json::from_slice(
            bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes),
        )?)
    }

    fn owned_listener(upstream: &str) -> Result<Option<(SocketAddr, Process)>, Error> {
        let settings = read_json("settings.local.json")?;
        let port = match &settings["canvasPort"] {
            Value::Null => 8199,
            Value::String(port) => port.parse::<u16>()?,
            port => serde_json::from_value::<u16>(port.clone())?,
        };
        let endpoint = match &settings["comfyUrl"] {
            Value::Null => "http://127.0.0.1:8188",
            Value::String(s) if s.is_empty() => "http://127.0.0.1:8188",
            Value::String(s) => s.trim_end_matches('/'),
            _ => return Err("Invalid ComfyUI URL".into()),
        };
        if !endpoint.eq_ignore_ascii_case(upstream)
            || std::env::var("CANVAS_PORT")? != port.to_string()
            || ["python", "comfyDirectory"]
                .iter()
                .any(|key| settings[*key].as_str().is_none_or(str::is_empty))
        {
            return Err("ComfyUI launch settings changed".into());
        }
        let url = url::Url::parse(upstream)?;
        let ip = match url.host_str() {
            Some("127.0.0.1" | "localhost") => Ipv4Addr::LOCALHOST.into(),
            Some("[::1]") => Ipv6Addr::LOCALHOST.into(),
            _ => return Err("Expected loopback".into()),
        };
        let address = SocketAddr::new(ip, url.port_or_known_default().ok_or("Missing port")?);
        let server = Process::open(std::process::id()).ok_or("Unknown server process")?;
        let ledger = read_json(&format!(".run/session-{}-{}.json", server.id, server.ticks))?;
        let entries = ledger["processes"]
            .as_array()
            .ok_or("Invalid process record")?;
        if ledger["version"] != 1 || !server.matches(entries) {
            return Err("Unrecognized server session".into());
        }
        if entries.iter().all(|entry| entry["Id"] == server.id) {
            return Ok(None);
        }
        let Some(engine) = listener_pid(address, false).and_then(Process::open) else {
            return Ok(None);
        };
        if engine.id == server.id || !engine.owned_by(entries) {
            return Ok(None);
        }
        Ok(Some((address, engine)))
    }

    // Win32 ABI for the same identity and listener information used by
    // scripts/process-lifecycle.ps1 and start-orime.ps1.
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> RawHandle;
        fn GetProcessTimes(
            process: RawHandle,
            created: *mut u64,
            exit: *mut u64,
            kernel: *mut u64,
            user: *mut u64,
        ) -> i32;
        fn K32EnumProcessModules(
            process: RawHandle,
            modules: *mut RawHandle,
            bytes: u32,
            needed: *mut u32,
        ) -> i32;
        fn K32GetModuleFileNameExW(
            process: RawHandle,
            module: RawHandle,
            path: *mut u16,
            len: u32,
        ) -> u32;
        fn CompareStringOrdinal(
            a: *const u16,
            alen: i32,
            b: *const u16,
            blen: i32,
            ignore_case: i32,
        ) -> i32;
        fn WaitForSingleObject(handle: RawHandle, milliseconds: u32) -> u32;
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> RawHandle;
        fn Process32FirstW(snapshot: RawHandle, entry: *mut ProcessEntry) -> i32;
        fn Process32NextW(snapshot: RawHandle, entry: *mut ProcessEntry) -> i32;
    }

    struct Process {
        handle: OwnedHandle,
        id: u32,
        ticks: u64,
    }

    fn open_process(id: u32, access: u32) -> Option<OwnedHandle> {
        // SAFETY: OpenProcess returns a new handle or NULL.
        let raw = unsafe { OpenProcess(access, 0, id) };
        (!raw.is_null()).then(|| unsafe { OwnedHandle::from_raw_handle(raw) })
    }

    impl Process {
        fn open(id: u32) -> Option<Self> {
            const QUERY_LIMITED_INFORMATION: u32 = 0x1000;
            const SYNCHRONIZE: u32 = 0x100000;
            let handle = open_process(id, QUERY_LIMITED_INFORMATION | SYNCHRONIZE)?;
            let raw = handle.as_raw_handle();
            let (mut created, mut exit, mut kernel, mut user) = (0, 0, 0, 0);
            // SAFETY: each FILETIME is two consecutive DWORDs.
            if unsafe { GetProcessTimes(raw, &mut created, &mut exit, &mut kernel, &mut user) } == 0
            {
                return None;
            }
            // FILETIME -> .NET UTC ticks, truncated to CIM microseconds.
            let ticks = 504_911_232_000_000_000 + created - created % 10;
            Some(Self { handle, id, ticks })
        }

        fn matches(&self, entries: &[Value]) -> bool {
            let ticks = self.ticks.to_string();
            entries.iter().any(|entry| {
                entry["Id"] == self.id
                    && entry["StartedUtcTicks"] == ticks
                    && entry["Path"]
                        .as_str()
                        .is_some_and(|path| self.matches_path(path))
            })
        }

        fn matches_path(&self, path: &str) -> bool {
            // Only inspect modules after the pinned PID and start time match.
            const QUERY_INFORMATION: u32 = 0x400;
            const VM_READ: u32 = 0x10;
            let Some(handle) = open_process(self.id, QUERY_INFORMATION | VM_READ) else {
                return false;
            };
            let raw = handle.as_raw_handle();
            // Match PowerShell's MainModule.FileName. QueryFullProcessImageNameW
            // resolves junctions (e.g. versioned Python installs) unlike the ledger.
            let mut module = std::ptr::null_mut();
            let mut needed = 0;
            let bytes = size_of::<RawHandle>() as u32;
            // SAFETY: request space for exactly one module (the executable).
            if unsafe { K32EnumProcessModules(raw, &mut module, bytes, &mut needed) } == 0
                || module.is_null()
            {
                return false;
            }
            let expected: Vec<_> = path.encode_utf16().collect();
            if expected.is_empty() || expected.len() > 32767 {
                return false;
            }
            // Allow an extra character and the null terminator so a longer
            // path cannot be truncated to a match.
            let mut actual = vec![0u16; expected.len() + 2];
            // SAFETY: buffer lengths are in UTF-16 units. Compare only fully
            // initialized, equal-length paths. CSTR_EQUAL is 2.
            unsafe {
                let len =
                    K32GetModuleFileNameExW(raw, module, actual.as_mut_ptr(), actual.len() as u32);
                len as usize == expected.len()
                    && CompareStringOrdinal(
                        expected.as_ptr(),
                        len as i32,
                        actual.as_ptr(),
                        len as i32,
                        1,
                    ) == 2
            }
        }

        fn listening(&self, address: SocketAddr, connected: bool) -> bool {
            const WAIT_TIMEOUT: u32 = 258;
            // SAFETY: the process handle stays open across both HTTP calls.
            listener_pid(address, connected) == Some(self.id)
                && unsafe { WaitForSingleObject(self.handle.as_raw_handle(), 0) == WAIT_TIMEOUT }
        }

        fn owned_by(&self, entries: &[Value]) -> bool {
            if self.matches(entries) {
                return true;
            }
            // A wrapper can launch the actual listener after registration.
            // Walk only its ancestors, never adopting the Orime server tree.
            let mut parents = parent_ids();
            let (mut id, mut ticks) = (self.id, self.ticks);
            while let Some(parent) = parents.remove(&id).and_then(Process::open) {
                if parent.id == std::process::id() || parent.ticks > ticks {
                    break;
                }
                if parent.matches(entries) {
                    return true;
                }
                (id, ticks) = (parent.id, parent.ticks);
            }
            false
        }
    }

    #[repr(C)]
    struct ProcessEntry {
        size: u32,
        usage: u32,
        pid: u32,
        heap: usize,
        module: u32,
        threads: u32,
        parent: u32,
        priority: i32,
        flags: u32,
        exe: [u16; 260],
    }

    fn parent_ids() -> HashMap<u32, u32> {
        const TH32CS_SNAPPROCESS: u32 = 2;
        let mut parents = HashMap::new();
        // SAFETY: the snapshot owns its handle on success. PROCESSENTRY32W
        // contains only integers and requires dwSize before the first call.
        unsafe {
            let raw = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if raw.is_null() || raw as isize == -1 {
                return parents;
            }
            let _snapshot = OwnedHandle::from_raw_handle(raw);
            let mut entry: ProcessEntry = std::mem::zeroed();
            entry.size = size_of::<ProcessEntry>() as u32;
            let mut ok = Process32FirstW(raw, &mut entry);
            while ok != 0 {
                parents.insert(entry.pid, entry.parent);
                ok = Process32NextW(raw, &mut entry);
            }
        }
        parents
    }

    #[link(name = "iphlpapi")]
    unsafe extern "system" {
        fn GetExtendedTcpTable(
            table: *mut u32,
            size: *mut u32,
            sorted: i32,
            family: u32,
            class: i32,
            reserved: u32,
        ) -> u32;
    }

    fn tcp_table(family: u32) -> Option<Vec<u32>> {
        const TCP_TABLE_OWNER_PID_ALL: i32 = 5;
        const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
        let mut table = vec![0u32; 1024];
        for _ in 0..3 {
            let mut size = (table.len() * 4) as u32;
            // SAFETY: the table is DWORD-aligned and size is in bytes.
            let result = unsafe {
                GetExtendedTcpTable(
                    table.as_mut_ptr(),
                    &mut size,
                    0,
                    family,
                    TCP_TABLE_OWNER_PID_ALL,
                    0,
                )
            };
            match result {
                0 => return Some(table),
                ERROR_INSUFFICIENT_BUFFER => table.resize((size as usize).div_ceil(4), 0),
                _ => return None,
            }
        }
        None
    }

    fn listener_pid(address: SocketAddr, require_connection: bool) -> Option<u32> {
        const AF_INET: u32 = 2;
        const AF_INET6: u32 = 23;
        const LISTEN: u32 = 2;
        const ESTABLISHED: u32 = 5;
        let (family, stride) = if address.is_ipv4() {
            (AF_INET, 6)
        } else {
            (AF_INET6, 14)
        };
        let table = tcp_table(family)?;
        let count = (table[0] as usize).checked_mul(stride)?;
        let mut owner = None;
        let (mut listening, mut connected) = (false, false);
        for row in table.get(1..=count)?.chunks_exact(stride) {
            // MIB_TCPROW_OWNER_PID / MIB_TCP6ROW_OWNER_PID. Only exact
            // loopback binds qualify, never a wildcard.
            let (state, port, pid) = match row {
                [state, ip, port, _, _, pid] if ip.to_ne_bytes() == [127, 0, 0, 1] => {
                    (*state, *port, *pid)
                }
                [0, 0, 0, last, 0, port, _, _, _, _, _, _, state, pid]
                    if last.to_ne_bytes() == [0, 0, 0, 1] =>
                {
                    (*state, *port, *pid)
                }
                _ => continue,
            };
            if u16::from_be(port as u16) != address.port() {
                continue;
            }
            match state {
                LISTEN => listening = true,
                ESTABLISHED => connected = true,
                _ => continue,
            }
            // Reject ambiguous binds and pooled connections to a previous
            // owner of the port before both the queue check and the release.
            if owner.replace(pid).is_some_and(|other| other != pid) {
                return None;
            }
        }
        owner.filter(|_| listening && (connected || !require_connection))
    }
}

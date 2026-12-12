param(
    [switch]$NoBrowser,
    [ValidateSet('Start', 'Release')][string]$ComfyAction,
    [int]$ServerId
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Set-Location -LiteralPath $PSScriptRoot
New-Item -ItemType Directory -Force '.run' | Out-Null
. "$PSScriptRoot/scripts/process-lifecycle.ps1"
$runDirectory = Join-Path $PSScriptRoot '.run'
$processFile = $null
$launched = @()
function Start-OrimeComfy($Config, [uri]$Endpoint, $Port) {
    if ($Config.pythonPath) {
        $packagePath = (Resolve-Path -LiteralPath $Config.pythonPath).Path
        $env:PYTHONPATH = if ($env:PYTHONPATH) { "$packagePath;$env:PYTHONPATH" } else { $packagePath }
    }
    $listen = if ($Endpoint.Host -eq '[::1]') { '::1' } else { '127.0.0.1' }
    $arguments = @('main.py', '--listen', $listen, '--port', $Endpoint.Port.ToString(), '--disable-auto-launch')
    if ($Config.comfyArgs) { $arguments += @($Config.comfyArgs) }
    # Quote each Windows argument so model/config paths containing spaces work.
    $quoted = $arguments | ForEach-Object { '"' + (($_ -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"' }
    Start-Process -FilePath $Config.python -ArgumentList ($quoted -join ' ') -WorkingDirectory $Config.comfyDirectory -WindowStyle Hidden -RedirectStandardOutput ".run/comfy-$Port.stdout.log" -RedirectStandardError ".run/comfy-$Port.stderr.log" -PassThru
}

$lock = Enter-OrimeLifecycle $runDirectory
try {
    $config = if (Test-Path 'settings.local.json') { Get-Content 'settings.local.json' -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null }
    $port = if ($config.canvasPort) { [int]$config.canvasPort } else { 8199 }
    $endpoint = if ($config.comfyUrl) { $config.comfyUrl.TrimEnd('/') } else { 'http://127.0.0.1:8188' }
    if ($ComfyAction -and ($env:CANVAS_PORT -ne "$port" -or $env:COMFY_URL -ne $endpoint)) {
        throw '接続先が変更されました。Orimeを再起動してください。'
    }
    $env:CANVAS_PORT = $port.ToString()
    $env:COMFY_URL = $endpoint
    $comfyUri = [uri]$env:COMFY_URL
    if ($comfyUri.Scheme -ne 'http' -or -not $comfyUri.IsLoopback -or $comfyUri.AbsolutePath -ne '/' -or $comfyUri.UserInfo -or $comfyUri.Query -or $comfyUri.Fragment) { throw 'ComfyUIの接続先にはローカルPCのHTTPアドレスを指定してください。' }
    if ($ComfyAction) {
        $server = Get-Process -Id $ServerId
        try { $identity = Get-OrimeIdentity $server } finally { $server.Dispose() }
        $session = Get-OrimeSessionFile $runDirectory $identity
        $record = @(Read-OrimeProcesses $session)
        if (-not ($record | Where-Object { Test-OrimeIdentity $_ $identity }) -or -not $config.python -or -not $config.comfyDirectory) {
            throw 'この起動に対応する専用のComfyUIがありません。'
        }
        $engine = @(Select-OrimeProcesses @($record | Where-Object Id -ne $ServerId) @(Get-OrimeSnapshot))
        if ($ComfyAction -eq 'Release') {
            if (-not $engine.Count) { return }
            $address = if ($comfyUri.Host -eq '[::1]') { '::1' } else { '127.0.0.1' }
            $listener = Get-NetTCPConnection -State Listen -LocalAddress $address -LocalPort $comfyUri.Port -ErrorAction SilentlyContinue
            if (-not $listener -or $listener.OwningProcess -notin $engine.Id) { return }
            $queue = Invoke-RestMethod "$endpoint/queue" -TimeoutSec 4
            if (Test-OrimeComfyIdle $queue) {
                Invoke-RestMethod "$endpoint/free" -Method Post -ContentType 'application/json' -Body '{"unload_models":true,"free_memory":true}' -TimeoutSec 4 | Out-Null
            }
        } elseif (-not $engine.Count -and -not (Test-OrimePortListening $comfyUri.Port)) {
            $process = Start-OrimeComfy $config $comfyUri $port
            $launched += $process
            Register-OrimeEngine $session $identity $process
        }
        return
    }
    $healthUrl = "http://127.0.0.1:$port/canvas-api/health"
    $running = $null
    if (Test-OrimePortListening $port) {
        try { $running = Invoke-RestMethod $healthUrl -TimeoutSec 2 } catch { $running = $null }
    }
    if ($running.service -ne 'orime') {
        Clear-OrimeFinishedSessions $runDirectory
        $binary = Join-Path $PSScriptRoot 'orime.exe'
        if (-not (Test-Path -LiteralPath $binary)) {
            $binary = Join-Path $PSScriptRoot 'target/release/orime.exe'
            if (Get-Command cargo -ErrorAction SilentlyContinue) {
                & cargo build --release --locked
                if ($LASTEXITCODE -ne 0) { throw 'Rustのビルドに失敗しました。' }
            } elseif (-not (Test-Path -LiteralPath $binary)) { throw 'Rustを導入するか、ビルド済みパッケージを利用してください。' }
        }
        $env:ORIME_MANAGED = $null
        if ($config.python -and $config.comfyDirectory -and -not (Test-OrimePortListening $comfyUri.Port)) {
            $env:ORIME_MANAGED = '1'
        }
        $canvasProcess = Start-Process -FilePath $binary -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput ".run/canvas-$port.stdout.log" -RedirectStandardError ".run/canvas-$port.stderr.log" -PassThru
        $launched += $canvasProcess
        $processFile = Get-OrimeSessionFile $runDirectory (Get-OrimeIdentity $canvasProcess)
        Register-OrimeProcess $processFile $canvasProcess
        for ($i=0; $i -lt 134; $i++) {
            if ($canvasProcess.HasExited) { break }
            if (Test-OrimePortListening $port) {
                try { $running = Invoke-RestMethod $healthUrl -TimeoutSec 2 } catch { $running = $null }
            }
            if ($running.service -eq 'orime' -and $running.pid -eq $canvasProcess.Id) { break }
            Start-Sleep -Milliseconds 75
        }
        if ($running.service -ne 'orime' -or $running.pid -ne $canvasProcess.Id -or $canvasProcess.HasExited) {
            throw "画面サーバーが起動しませんでした。.run/canvas-$port.stderr.log を確認してください。"
        }
        if ($env:ORIME_MANAGED -and -not $running.deferred -and -not (Test-OrimePortListening $comfyUri.Port)) {
            $comfyProcess = Start-OrimeComfy $config $comfyUri $port
            $launched += $comfyProcess
            Register-OrimeEngine $processFile (Get-OrimeIdentity $canvasProcess) $comfyProcess
        }
    }
    Write-Output "Orime: http://127.0.0.1:$port"
    if (-not $NoBrowser) { Start-Process "http://127.0.0.1:$port" }
} catch {
    if ($launched.Count) {
        $roots = @(foreach ($process in $launched) { if (-not $process.HasExited) { Get-OrimeIdentity $process } })
        if ($processFile -and (Test-Path -LiteralPath $processFile)) { $roots += @(Read-OrimeProcesses $processFile) }
        $null = Stop-OrimeTargets @(Select-OrimeProcesses $roots @(Get-OrimeSnapshot))
        if ($processFile -and (Test-Path -LiteralPath $processFile)) { Remove-Item -LiteralPath $processFile }
    }
    throw
} finally {
    foreach ($process in $launched) { $process.Dispose() }
    $lock.Dispose()
}

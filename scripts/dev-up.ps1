# Note: do NOT set $ErrorActionPreference = 'Stop' here — native commands
# (docker.exe, docker compose) write to stderr during normal operation, and
# in PowerShell 5.1 those lines surface as NativeCommandError records that
# would terminate the script under 'Stop'.

function Test-DockerDaemon {
    cmd /c "docker info >nul 2>&1"
    return $LASTEXITCODE -eq 0
}

function Start-DockerDesktop {
    $candidates = @(
        "$env:ProgramFiles\Docker\Docker\Docker Desktop.exe",
        "${env:ProgramFiles(x86)}\Docker\Docker\Docker Desktop.exe",
        "$env:LOCALAPPDATA\Docker\Docker\Docker Desktop.exe"
    )
    $exe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $exe) {
        Write-Host "Docker Desktop executable not found. Install Docker Desktop or start it manually." -ForegroundColor Red
        exit 1
    }
    Write-Host "Starting Docker Desktop..." -ForegroundColor Cyan
    Start-Process -FilePath $exe | Out-Null
}

function Wait-DockerDaemon {
    param([int]$TimeoutSeconds = 180)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt $TimeoutSeconds) {
        if (Test-DockerDaemon) {
            Write-Host "Docker daemon is ready." -ForegroundColor Green
            return
        }
        Start-Sleep -Seconds 2
    }
    Write-Host "Docker daemon did not become ready within $TimeoutSeconds seconds." -ForegroundColor Red
    exit 1
}

function Test-PostgresRunning {
    $id = cmd /c 'docker ps --filter "name=homemovienest-postgres" --filter "status=running" -q 2>nul'
    if ($LASTEXITCODE -ne 0) { return $false }
    return -not [string]::IsNullOrWhiteSpace($id)
}

if (Test-DockerDaemon) {
    Write-Host "Docker daemon already running." -ForegroundColor Green
} else {
    Start-DockerDesktop
    Wait-DockerDaemon
}

if (Test-PostgresRunning) {
    Write-Host "Postgres container already running." -ForegroundColor Green
} else {
    Write-Host "Starting Postgres container..." -ForegroundColor Cyan
    & docker compose up -d --wait postgres
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Failed to start Postgres container." -ForegroundColor Red
        exit 1
    }
}

# The app's own server (server.js) starts Next.js: it is what knows the
# network address of a connection. Not `next dev` directly.
Write-Host "Starting the dev server (node server.js --dev)..." -ForegroundColor Cyan
& node server.js --dev
exit $LASTEXITCODE

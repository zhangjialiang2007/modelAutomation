$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$url = 'http://127.0.0.1:5273/'
$healthUrl = 'http://127.0.0.1:5273/api/health'

function Test-FaceService {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $healthUrl -TimeoutSec 2
        return $response.StatusCode -eq 200
    }
    catch {
        return $false
    }
}

if (Test-FaceService) {
    Start-Process $url
    exit 0
}

$python = Join-Path $root '.venv\Scripts\python.exe'
$launcher = Join-Path $root 'start_face.py'
if (-not (Test-Path $python)) {
    Write-Error 'Project Python environment was not found.'
    exit 1
}
if (-not (Test-Path $launcher)) {
    Write-Error 'Python startup file was not found.'
    exit 1
}

Start-Process -FilePath $python -ArgumentList 'start_face.py' -WorkingDirectory $root

for ($attempt = 0; $attempt -lt 20; $attempt++) {
    Start-Sleep -Seconds 1
    if (Test-FaceService) {
        Start-Process $url
        exit 0
    }
}

Write-Error 'Service did not start within 20 seconds. Check the Python console for errors.'
exit 1

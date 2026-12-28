param([ValidateSet('start', 'stop', 'restart')] [string]$Action = 'start')
$ErrorActionPreference = 'Stop'
$url = 'http://127.0.0.1:8000/viewer.html'
$serverArgs = "-m http.server 8000 --bind 127.0.0.1 --directory `"$PSScriptRoot`""

# Match the project directory and full server arguments, never just the port.
$server = Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object {
    $_.CommandLine -and (($_.CommandLine -replace '^[^\r\n]*? -m ', '-m ').Trim().Replace('"','') -eq $serverArgs.Replace('"',''))
}
if ($Action -ne 'start') {
    foreach ($item in $server) {
        $process = Get-Process -Id $item.ProcessId
        $process.Kill()
        if (!$process.WaitForExit(5000)) { throw 'Server did not stop.' }
    }
    if ($Action -eq 'stop') { exit 0 }
    $server = $null
}

if (!$server) {
    $python = (Get-Command python.exe).Source
    $child = Start-Process $python -ArgumentList $serverArgs -WindowStyle Hidden -PassThru
    # Wait for Python to bind before opening the browser.
    for ($i = 0; $i -lt 50; $i++) {
        if ($child.HasExited) { throw 'Startup failed. Check Python and port 8000.' }
        $listener = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object { $_.Port -eq 8000 }
        if ($listener -and (Get-NetTCPConnection -LocalPort 8000 -State Listen -OwningProcess $child.Id -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 100
    }
    if ($i -eq 50) {
        if (!$child.HasExited) { $child.Kill() }
        throw 'viewer.html is not available.'
    }
}
Write-Host $url
if (!$env:GUIDE_NO_BROWSER) { Start-Process $url }

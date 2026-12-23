param([ValidateRange(1,65535)][int]$Port)

$ErrorActionPreference = "Stop"

if (-not $PSBoundParameters.ContainsKey('Port')) {
  $projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($node) { $nodePath = $node.Source }
  else {
    $localNode = Get-ChildItem -Path (Join-Path $projectRoot '.node-runtime/node-v*/node.exe') -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $localNode) { throw 'Node.js is required to resolve the configured port. Pass -Port explicitly.' }
    $nodePath = $localNode.FullName
  }
  $Port = & $nodePath (Join-Path $PSScriptRoot 'resolve-workbench-port.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'Could not resolve workbench port.' }
}

$rsshubStopScript = Join-Path $PSScriptRoot "rsshub-stop.ps1"
if (Test-Path -LiteralPath $rsshubStopScript -PathType Leaf) {
  try {
    & $rsshubStopScript
  } catch {
    Write-Output "Could not stop RSSHub: $($_.Exception.Message)"
  }
}

$connections = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $connections) {
  Write-Output "No process is listening on port $Port. Workbench is not running."
  exit 0
}

$pids = $connections | Select-Object -ExpandProperty OwningProcess -Unique
foreach ($pidValue in $pids) {
  $process = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
  if (-not $process) { continue }
  if ($process.ProcessName -ne 'node') {
    Write-Output "Port $Port is held by $($process.ProcessName) (PID $pidValue), not node.exe. Skipping."
    continue
  }
  Stop-Process -Id $pidValue -Force
  Write-Output "Stopped workbench server (PID $pidValue)."
}

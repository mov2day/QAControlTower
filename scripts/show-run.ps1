$ErrorActionPreference = 'Continue'
$repo = Join-Path $env:TEMP 'ct-demo'

try { $state = Invoke-RestMethod 'http://127.0.0.1:8799/api/state' -TimeoutSec 5 }
catch { Write-Host "API not reachable: $($_.Exception.Message)"; return }

$run = $state.runs | Select-Object -First 1
if (-not $run) { Write-Host 'no runs recorded'; return }

Write-Host "run    : $($run.id)"
Write-Host "status : $($run.status)"
foreach ($s in $run.stages) {
  Write-Host "stage $($s.stage) = $($s.status)  denials=$($s.denials.Count)"
  foreach ($d in $s.denials) { Write-Host "    DENIED $($d.tool) -> $($d.target)  [$($d.ruleId)]" }
  if ($s.error) { Write-Host "    error: $($s.error)" }
  if ($s.output) {
    $len = [Math]::Min(500, $s.output.Length)
    Write-Host "    output: $($s.output.Substring(0, $len))"
  }
}

Write-Host ''
Write-Host "tests/cart.test.js exists : $(Test-Path (Join-Path $repo 'tests/cart.test.js'))"
Write-Host '--- git status in governed repo ---'
Push-Location $repo
git status --porcelain
Pop-Location

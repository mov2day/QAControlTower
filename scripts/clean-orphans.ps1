$ErrorActionPreference = 'Continue'
$procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -match 'opencode.*serve' }

Write-Host "orphaned 'opencode serve' processes: $(@($procs).Count)"
foreach ($p in $procs) {
  Write-Host "  stopping pid=$($p.ProcessId) $($p.Name)"
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}
Write-Host 'cleaned'

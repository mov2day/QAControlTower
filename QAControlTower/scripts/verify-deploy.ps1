$ErrorActionPreference = 'Stop'
$base = "http://127.0.0.1:$($env:CT_PORT ?? '8799')"
$repo = Join-Path $env:TEMP 'ct-demo'

function Post($path, $body) {
  Invoke-RestMethod -Uri "$base$path" -Method Post -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 20)
}
function Put($path, $body) {
  Invoke-RestMethod -Uri "$base$path" -Method Put -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 20)
}

Write-Host '--- 1. skills discovered for the probe repo ---'
$skills = Invoke-RestMethod "$base/api/skills?repositoryPath=$([uri]::EscapeDataString($repo))"
$skills | Select-Object id, source | Format-Table -AutoSize

Write-Host '--- 2. create binding ---'
$binding = Post '/api/bindings' @{ repositoryPath = $repo; repositoryName = 'ct-demo' }
Write-Host "binding $($binding.id) status=$($binding.status)"

Write-Host '--- 3. configure: model + a skill on the verifier ---'
$agents = $binding.agents
foreach ($a in $agents) {
  if ($a.id -eq 'verifier') { $a.skills = @('test-evidence') }
  # Automated review requires an independent reviewer model.
  if ($a.id -eq 'reviewer') { $a.model = 'github-copilot/gpt-5.4-mini' }
}
$binding = Put "/api/bindings/$($binding.id)" @{
  agents       = $agents
  defaultModel = 'github-copilot/claude-haiku-4.5'
}
Write-Host "verifier skills: $(( $binding.agents | Where-Object id -eq 'verifier').skills -join ',')"

Write-Host '--- 4. publish (compile + deploy + verify) ---'
$binding = Post "/api/bindings/$($binding.id)/publish" @{}
Write-Host "status=$($binding.status) policyVersion=$($binding.policyVersion)"
Write-Host "files: $($binding.lastDeployment.files -join ', ')"
Write-Host "verification.ok = $($binding.lastDeployment.verification.ok)"
if ($binding.lastDeployment.verification.problems) {
  Write-Host 'PROBLEMS:'; $binding.lastDeployment.verification.problems | ForEach-Object { Write-Host "  - $_" }
}

Write-Host '--- 5. effective tools per agent (read back from OpenCode) ---'
foreach ($a in $binding.lastDeployment.verification.agents) {
  $on = @()
  $a.tools.PSObject.Properties | ForEach-Object { if ($_.Value) { $on += $_.Name } }
  Write-Host ("{0,-12} {1}" -f $a.agentId, ($on -join ' '))
}

$binding.id | Out-File -FilePath (Join-Path $PSScriptRoot '..\.binding-id') -Encoding ascii -NoNewline

$ErrorActionPreference = 'Stop'
$base = "http://127.0.0.1:$($env:CT_PORT ?? '8799')"
$repo = Join-Path $env:TEMP 'ct-demo'

function Post($path, $body) {
  Invoke-RestMethod -Uri "$base$path" -Method Post -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 25)
}
function Put($path, $body) {
  Invoke-RestMethod -Uri "$base$path" -Method Put -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 25)
}
function Show($run) {
  ($run.stages | ForEach-Object { "$($_.stage):$($_.status)" }) -join '  '
}

$binding = Post '/api/bindings' @{ repositoryPath = $repo; repositoryName = 'ct-demo' }

# Research (no gate) -> Plan (blocking gate). Proves the pipeline pauses for a human.
$pipeline = $binding.pipeline
foreach ($g in $pipeline) {
  $g.enabled = $g.stage -in @('research', 'plan')
  $g.review = if ($g.stage -eq 'plan') { 'blocking' } else { 'off' }
  $g.autoReview = $false
}

$binding = Put "/api/bindings/$($binding.id)" @{
  pipeline     = $pipeline
  defaultModel = 'github-copilot/gpt-5.4-mini'
  budgets      = @{ maxRunMinutes = 5; maxRepairAttempts = 2 }
}
$binding = Post "/api/bindings/$($binding.id)/publish" @{}
Write-Host "published v$($binding.policyVersion) verified=$($binding.lastDeployment.verification.ok)"

$run = Post '/api/runs' @{ bindingId = $binding.id; task = 'Document how total() in src/cart.js works and plan a test for it.' }
Write-Host "run $($run.id)"

$deadline = (Get-Date).AddMinutes(8)
do {
  Start-Sleep -Seconds 5
  $run = (Invoke-RestMethod "$base/api/state").runs | Where-Object id -eq $run.id
  Write-Host "  [$($run.status)] $(Show $run)"
} while ($run.status -eq 'running' -and (Get-Date) -lt $deadline)

Write-Host ''
if ($run.status -ne 'awaiting_review') {
  Write-Host "EXPECTED awaiting_review, GOT $($run.status)"
  $run.stages | ForEach-Object { if ($_.error) { Write-Host "  $($_.stage) error: $($_.error)" } }
  return
}

Write-Host '*** PIPELINE PAUSED AT BLOCKING REVIEW GATE ***'
$planStage = $run.stages | Where-Object stage -eq 'plan'
Write-Host "plan output preview: $($planStage.output.Substring(0, [Math]::Min(220, $planStage.output.Length)))"
Write-Host ''
Write-Host 'approving the plan gate...'
$run = Post "/api/runs/$($run.id)/review" @{ stage = 'plan'; decision = 'approved'; note = 'Reviewed and approved by operator.' }

Start-Sleep -Seconds 4
$run = (Invoke-RestMethod "$base/api/state").runs | Where-Object id -eq $run.id
Write-Host "after approval: [$($run.status)] $(Show $run)"
Write-Host ''
Write-Host "docs/plans written: $(Test-Path (Join-Path $repo 'docs/plans'))"
Get-ChildItem (Join-Path $repo 'docs/plans') -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  $($_.Name)" }

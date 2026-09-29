$ErrorActionPreference = 'Stop'
$base = "http://127.0.0.1:$($env:CT_PORT ?? '8799')"
$repo = Join-Path $env:TEMP 'ct-demo'

function Post($path, $body) {
  Invoke-RestMethod -Uri "$base$path" -Method Post -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 25)
}
function Put($path, $body) {
  Invoke-RestMethod -Uri "$base$path" -Method Put -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 25)
}

$binding = Post '/api/bindings' @{ repositoryPath = $repo; repositoryName = 'ct-demo' }
$pipeline = $binding.pipeline
foreach ($g in $pipeline) {
  $g.enabled = $g.stage -in @('research', 'plan')
  $g.review = 'off'
  $g.autoReview = $true
}
$agents = $binding.agents
foreach ($a in $agents) {
  # The planner can never write its plan, so the blocking plan-written check must fail every round.
  if ($a.id -eq 'planner') { $a.authority.edit.allow = @('nowhere/**') }
  if ($a.id -eq 'reviewer') { $a.model = 'github-copilot/claude-haiku-4.5' }
}
$binding = Put "/api/bindings/$($binding.id)" @{
  pipeline     = $pipeline
  agents       = $agents
  defaultModel = 'github-copilot/gpt-5.4-mini'
  budgets      = @{ maxRunMinutes = 5; maxRepairAttempts = 0; maxReviewRounds = 1 }
}
$binding = Post "/api/bindings/$($binding.id)/publish" @{}
Write-Host "published v$($binding.policyVersion) verified=$($binding.lastDeployment.verification.ok)"

$run = Post '/api/runs' @{ bindingId = $binding.id; task = 'Plan a unit test for total() in src/cart.js.' }
Write-Host "run $($run.id)"
$last = ''
$deadline = (Get-Date).AddMinutes(15)
do {
  Start-Sleep -Seconds 5
  $run = (Invoke-RestMethod "$base/api/state").runs | Where-Object id -eq $run.id
  $line = "[$($run.status)] " + (($run.stages | ForEach-Object { "$($_.stage):$($_.status) reviews=$((@($_.autoReviews) | ForEach-Object verdict) -join '>')" }) -join '  ')
  if ($line -ne $last) { Write-Host "  $line"; $last = $line }
} while ($run.status -eq 'running' -and (Get-Date) -lt $deadline)

Write-Host ''
Write-Host '================ RESULT ================'
foreach ($s in $run.stages) {
  foreach ($r in @($s.autoReviews)) {
    $failed = (@($r.checks) | Where-Object { -not $_.passed } | ForEach-Object id) -join ','
    Write-Host "$($s.stage) round $($r.round): $($r.verdict) by $($r.model)  failedChecks=[$failed]"
  }
}
Write-Host "escalation: $($run.escalation.reason) - $($run.escalation.detail)"
$plan = $run.stages | Where-Object stage -eq 'plan'
$research = $run.stages | Where-Object stage -eq 'research'
$pass = $run.status -eq 'awaiting_review' -and
  $run.escalation.reason -eq 'review_rounds_exhausted' -and
  @($plan.autoReviews).Count -eq 2 -and
  @($research.autoReviews).Count -ge 1 -and
  (@($research.autoReviews)[-1].verdict -eq 'pass')
Write-Host ($pass ? 'PASS: research reviewed independently; plan reworked once then escalated' : 'CHECK: see details above')

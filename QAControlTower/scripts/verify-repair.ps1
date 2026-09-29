$ErrorActionPreference = 'Stop'
$base = "http://127.0.0.1:$($env:CT_PORT ?? '8799')"
$repo = Join-Path $env:TEMP 'ct-demo'

function Post($path, $body) {
  Invoke-RestMethod -Uri "$base$path" -Method Post -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 25)
}
function Put($path, $body) {
  Invoke-RestMethod -Uri "$base$path" -Method Put -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 25)
}

# A test that fails against the baseline, so Execute has a real non-zero exit.
@'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { total } from '../src/cart.js'
test('applies a 10% discount', () => {
  assert.equal(total([{ price: 10 }], 0.1), 9)
})
'@ | Set-Content "$repo/tests/cart.test.js"
Set-Content "$repo/package.json" '{ "name": "ct-demo", "version": "1.0.0", "type": "module", "scripts": { "test": "node --test tests/" } }'
Push-Location $repo; git add -A; git commit -qm 'failing test'; Pop-Location

$binding = Post '/api/bindings' @{ repositoryPath = $repo; repositoryName = 'ct-demo' }

$pipeline = $binding.pipeline
foreach ($g in $pipeline) {
  $g.enabled = $g.stage -in @('implement', 'execute')
  $g.review = 'off'
  $g.autoReview = $false
}
# The implementer cannot reach src/, so the failure is unrepairable by construction.
$agents = $binding.agents
foreach ($a in $agents) {
  if ($a.id -eq 'implementer') { $a.authority.edit.allow = @('docs/**') }
}

$binding = Put "/api/bindings/$($binding.id)" @{
  pipeline     = $pipeline
  agents       = $agents
  defaultModel = 'github-copilot/gpt-5.4-mini'
  budgets      = @{ maxRunMinutes = 5; maxRepairAttempts = 1 }
}
$binding = Post "/api/bindings/$($binding.id)/publish" @{}
Write-Host "published v$($binding.policyVersion) verified=$($binding.lastDeployment.verification.ok)"

$run = Post '/api/runs' @{ bindingId = $binding.id; task = 'Make npm test pass: total() must accept a discount rate.' }
Write-Host "run $($run.id)"

$last = ''
$deadline = (Get-Date).AddMinutes(12)
do {
  Start-Sleep -Seconds 5
  $run = (Invoke-RestMethod "$base/api/state").runs | Where-Object id -eq $run.id
  $line = "[$($run.status)] repairs=$($run.repairs.Count) " + (($run.stages | ForEach-Object { "$($_.stage):$($_.status)" }) -join ' ')
  if ($line -ne $last) { Write-Host "  $line"; $last = $line }
} while ($run.status -eq 'running' -and (Get-Date) -lt $deadline)

Write-Host ''
Write-Host '================ RESULT ================'
Write-Host "run status   : $($run.status)"
Write-Host "repairs      : $($run.repairs.Count)"
foreach ($r in $run.repairs) {
  Write-Host "  attempt $($r.attempt): $(($r.failedCommands | ForEach-Object { "$($_.command) -> exit $($_.exit)" }) -join ', ')"
}
Write-Host "escalation   : $($run.escalation.reason) - $($run.escalation.detail)"
$exec = $run.stages | Where-Object stage -eq 'execute'
foreach ($c in $exec.commands) { Write-Host "  final execute ran: $($c.command) -> exit $($c.exit)" }
Write-Host ''
$pass = $run.status -eq 'awaiting_review' -and $run.repairs.Count -eq 1 -and $run.escalation.reason -eq 'repair_budget_exhausted'
Write-Host ($pass ? 'PASS: one repair, then escalated for human review' : 'FAIL: expected one repair then repair_budget_exhausted')

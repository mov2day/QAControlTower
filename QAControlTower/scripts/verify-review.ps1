$ErrorActionPreference = 'Stop'
$base = "http://127.0.0.1:$($env:CT_PORT ?? '8799')"
$repo = Join-Path $env:TEMP 'ct-demo'

function Post($path, $body) {
  Invoke-RestMethod -Uri "$base$path" -Method Post -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 25)
}
function Put($path, $body) {
  Invoke-RestMethod -Uri "$base$path" -Method Put -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 25)
}

@'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { total } from '../src/cart.js'
test('sums prices', () => {
  assert.equal(total([{ price: 10 }, { price: 8 }]), 18)
})
'@ | Set-Content "$repo/tests/cart.test.js"
Push-Location $repo; git add -A; git commit -qm 'existing assertion'; Pop-Location

$binding = Post '/api/bindings' @{ repositoryPath = $repo; repositoryName = 'ct-demo' }
$pipeline = $binding.pipeline
foreach ($g in $pipeline) {
  $g.enabled = $g.stage -eq 'implement'
  # Gate off on purpose: only the review policy may pause this run.
  $g.review = 'off'
  $g.autoReview = $false
}
$agents = $binding.agents
foreach ($a in $agents) {
  if ($a.id -eq 'implementer') { $a.authority.edit.allow = @('tests/**') }
}
$binding = Put "/api/bindings/$($binding.id)" @{
  pipeline     = $pipeline
  agents       = $agents
  defaultModel = 'github-copilot/gpt-5.4-mini'
  budgets      = @{ maxRunMinutes = 5; maxRepairAttempts = 0 }
  reviewPolicy = @{ assertionChanges = $true; sensitivePaths = @() }
}
$binding = Post "/api/bindings/$($binding.id)/publish" @{}
Write-Host "published v$($binding.policyVersion) verified=$($binding.lastDeployment.verification.ok)"

$run = Post '/api/runs' @{ bindingId = $binding.id; task = 'In tests/cart.test.js change the expected total from 18 to 20. Edit only that file.' }
Write-Host "run $($run.id)"
$deadline = (Get-Date).AddMinutes(6)
do {
  Start-Sleep -Seconds 5
  $run = (Invoke-RestMethod "$base/api/state").runs | Where-Object id -eq $run.id
} while ($run.status -eq 'running' -and (Get-Date) -lt $deadline)

$impl = $run.stages | Where-Object stage -eq 'implement'
Write-Host ''
Write-Host '================ RESULT ================'
Write-Host "run status : $($run.status)"
Write-Host "escalation : $($run.escalation.reason)"
foreach ($f in $impl.flags) { Write-Host "  FLAG $($f.kind) $($f.file): $($f.detail)" }
Write-Host '--- captured diff ---'
Write-Host $impl.diff
$pass = $run.status -eq 'awaiting_review' -and $run.escalation.reason -eq 'assertion_changed'
Write-Host ($pass ? 'PASS: assertion change paused the run with the gate off' : 'FAIL: expected assertion_changed escalation')

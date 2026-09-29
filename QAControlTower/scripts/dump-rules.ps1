$ErrorActionPreference = 'Stop'
$repo = Join-Path $env:TEMP 'ct-demo'
$out = Join-Path $PSScriptRoot 'rules.json'
$agent = if ($args.Count -gt 0) { $args[0] } else { 'research' }

Push-Location $repo
& opencode debug agent $agent *>&1 | Out-File $out -Encoding utf8
Pop-Location

$raw = Get-Content $out -Raw
$start = $raw.IndexOf('{')
$end = $raw.LastIndexOf('}')
$j = $raw.Substring($start, $end - $start + 1) | ConvertFrom-Json

$i = 0
foreach ($rule in $j.permission) {
  '{0,3}  {1,-20} {2,-34} {3}' -f $i, $rule.permission, $rule.pattern, $rule.action
  $i++
}

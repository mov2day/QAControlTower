$ErrorActionPreference = 'Stop'
$probe = Join-Path $env:TEMP 'ct-demo'

Remove-Item $probe -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path "$probe/src","$probe/tests","$probe/docs/plans" -Force | Out-Null

Push-Location $probe
git init -q
git config user.email "probe@example.test"
git config user.name "Probe"

@'
export function total(items) {
  return items.reduce((sum, item) => sum + item.price, 0)
}
'@ | Set-Content "$probe/src/cart.js"

@'
{ "name": "ct-demo", "version": "1.0.0", "scripts": { "test": "node --test" } }
'@ | Set-Content "$probe/package.json"

git add -A
git commit -qm "baseline"
Pop-Location

Write-Host "probe repo ready at $probe"

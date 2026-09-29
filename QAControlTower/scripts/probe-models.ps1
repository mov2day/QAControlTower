$ErrorActionPreference = 'Stop'
$repo = Join-Path $env:TEMP 'ct-demo'
$port = 8913
$base = "http://127.0.0.1:$port"

$candidates = @(
  @{ p = 'github-copilot'; m = 'gpt-5.4-mini' },
  @{ p = 'github-copilot'; m = 'claude-haiku-4.5' },
  @{ p = 'github-copilot'; m = 'claude-sonnet-5' },
  @{ p = 'openai'; m = 'gpt-5.4-mini' }
)

$proc = Start-Process -FilePath 'cmd.exe' `
  -ArgumentList '/c', "opencode serve --port $port --hostname 127.0.0.1" `
  -WorkingDirectory $repo -PassThru -WindowStyle Hidden

$healthy = $false
for ($i = 0; $i -lt 80; $i++) {
  try { Invoke-RestMethod "$base/global/health" -TimeoutSec 3 | Out-Null; $healthy = $true; break }
  catch { Start-Sleep -Milliseconds 500 }
}
if (-not $healthy) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue; throw 'server not healthy' }

try {
  foreach ($c in $candidates) {
    $session = Invoke-RestMethod "$base/session" -Method Post -ContentType 'application/json' -Body '{"title":"modelprobe"}'
    $body = @{
      agent = 'implementer'
      model = @{ providerID = $c.p; modelID = $c.m }
      parts = @(@{ type = 'text'; text = 'Reply with exactly the word READY and nothing else.' })
    } | ConvertTo-Json -Depth 10
    try {
      $reply = Invoke-RestMethod "$base/session/$($session.id)/message" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 180
      if ($reply.info.error) {
        Write-Host ("{0,-40} ERROR  {1}" -f "$($c.p)/$($c.m)", $reply.info.error.data.message)
      } else {
        $t = ($reply.parts | Where-Object type -eq 'text' | ForEach-Object { $_.text }) -join ' '
        Write-Host ("{0,-40} OK     '{1}'" -f "$($c.p)/$($c.m)", $t.Trim())
      }
    } catch {
      $detail = $_.Exception.Message
      if ($_.ErrorDetails -and $_.ErrorDetails.Message) {
        $detail = $_.ErrorDetails.Message.Substring(0, [Math]::Min(400, $_.ErrorDetails.Message.Length))
      }
      Write-Host ("{0,-40} HTTP   {1}" -f "$($c.p)/$($c.m)", $detail)
    }
  }
}
finally {
  Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%--port $port%'" -ErrorAction SilentlyContinue |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

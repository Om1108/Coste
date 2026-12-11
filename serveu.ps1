param(
  [int]$Port = 8766
)

$Root = $PSScriptRoot
$ConfigPath = Join-Path $Root "twilio.config.json"

function Get-TwilioConfig {
  $cfg = @{
    accountSid = $env:TWILIO_ACCOUNT_SID
    authToken  = $env:TWILIO_AUTH_TOKEN
    fromNumber = $env:TWILIO_FROM_NUMBER
    messagingServiceSid = $env:TWILIO_MESSAGING_SERVICE_SID
  }
  if (Test-Path $ConfigPath -PathType Leaf) {
    try {
      $fileCfg = Get-Content $ConfigPath -Raw | ConvertFrom-Json
      if (-not $cfg.accountSid -and $fileCfg.accountSid) { $cfg.accountSid = $fileCfg.accountSid }
      if (-not $cfg.authToken  -and $fileCfg.authToken)  { $cfg.authToken  = $fileCfg.authToken }
      if (-not $cfg.fromNumber -and $fileCfg.fromNumber) { $cfg.fromNumber = $fileCfg.fromNumber }
      if (-not $cfg.messagingServiceSid -and $fileCfg.messagingServiceSid) { $cfg.messagingServiceSid = $fileCfg.messagingServiceSid }
    } catch { }
  }
  return $cfg
}

function Send-Json($Context, [int]$StatusCode, $Obj) {
  $json = $Obj | ConvertTo-Json -Depth 6 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $Context.Response.StatusCode = $StatusCode
  $Context.Response.ContentType = "application/json; charset=utf-8"
  $Context.Response.ContentLength64 = $bytes.Length
  $Context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
  $Context.Response.Close()
}

function Read-JsonBody($Request) {
  $sr = New-Object System.IO.StreamReader($Request.InputStream, $Request.ContentEncoding)
  $raw = $sr.ReadToEnd()
  $sr.Close()
  if ([string]::IsNullOrWhiteSpace($raw)) { return @{} }
  return $raw | ConvertFrom-Json
}

$Listener = New-Object System.Net.HttpListener
$Listener.Prefixes.Add("http://127.0.0.1:$Port/")
$Listener.Start()
Write-Host "UrbanFlow 3D serving $Root at http://127.0.0.1:$Port/ (Twilio SMS API enabled)"

$MimeTypes = @{
  '.html' = 'text/html; charset=utf-8'
  '.css'  = 'text/css; charset=utf-8'
  '.js'   = 'application/javascript; charset=utf-8'
  '.json' = 'application/json; charset=utf-8'
  '.png'  = 'image/png'
  '.svg'  = 'image/svg+xml'
}

try {
  while ($Listener.IsListening) {
    $Context = $Listener.GetContext()
    $ReqPath = $Context.Request.Url.AbsolutePath.TrimStart('/')
    $Method = $Context.Request.HttpMethod.ToUpperInvariant()

    # API: GET /api/twilio-status (never returns authToken)
    if ($ReqPath -eq 'api/twilio-status' -and $Method -eq 'GET') {
      $cfg = Get-TwilioConfig
      Send-Json $Context 200 @{
        configured = ([bool]$cfg.accountSid -and [bool]$cfg.authToken)
        hasFrom = ([bool]$cfg.fromNumber -or [bool]$cfg.messagingServiceSid)
        fromNumber = ($cfg.fromNumber | Out-String).Trim()
        accountSidMasked = if ($cfg.accountSid -and $cfg.accountSid.Length -gt 8) { $cfg.accountSid.Substring(0,6) + "..." + $cfg.accountSid.Substring($cfg.accountSid.Length - 4) } else { "" }
      }
      continue
    }

    # API: POST /api/twilio-config (save From number or MessagingServiceSid locally)
    if ($ReqPath -eq 'api/twilio-config' -and $Method -eq 'POST') {
      try {
        $body = Read-JsonBody $Context.Request
        $cfg = Get-TwilioConfig
        $newCfg = [ordered]@{
          accountSid = $cfg.accountSid
          authToken = $cfg.authToken
          fromNumber = if ($null -ne $body.fromNumber) { "$($body.fromNumber)".Trim() } else { $cfg.fromNumber }
          messagingServiceSid = if ($null -ne $body.messagingServiceSid) { "$($body.messagingServiceSid)".Trim() } else { $cfg.messagingServiceSid }
        }
        $newCfg | ConvertTo-Json -Depth 4 | Set-Content -Path $ConfigPath -Encoding UTF8
        Send-Json $Context 200 @{ ok = $true; fromNumber = $newCfg.fromNumber; hasFrom = ([bool]$newCfg.fromNumber -or [bool]$newCfg.messagingServiceSid) }
      } catch {
        Send-Json $Context 400 @{ ok = $false; error = $_.Exception.Message }
      }
      continue
    }

    # API: POST /api/send-sms -> calls Twilio Messages REST API
    if ($ReqPath -eq 'api/send-sms' -and $Method -eq 'POST') {
      try {
        $body = Read-JsonBody $Context.Request
        $cfg = Get-TwilioConfig
        $toNum = ("$($body.to)" -replace '[^\+\d]', '').Trim()
        $smsBody = "$($body.body)"

        if (-not $cfg.accountSid -or -not $cfg.authToken) {
          Send-Json $Context 400 @{ ok = $false; error = "Twilio credentials not configured on server." }
          continue
        }
        if (-not $cfg.fromNumber -and -not $cfg.messagingServiceSid) {
          Send-Json $Context 400 @{ ok = $false; needsFromNumber = $true; error = "No Twilio From phone number configured. Claim a number in Twilio Console and enter it in Twilio From #." }
          continue
        }
        if ([string]::IsNullOrWhiteSpace($toNum) -or $toNum.Length -lt 8) {
          Send-Json $Context 400 @{ ok = $false; error = "Invalid recipient phone number: $($body.to)" }
          continue
        }

        $pair = "$($cfg.accountSid):$($cfg.authToken)"
        $b64 = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes($pair))
        $uri = "https://api.twilio.com/2010-04-01/Accounts/$($cfg.accountSid)/Messages.json"
        $form = @{ To = $toNum; Body = $smsBody }
        if ($cfg.messagingServiceSid) { $form.MessagingServiceSid = $cfg.messagingServiceSid }
        else { $form.From = $cfg.fromNumber }

        $encodedBody = ($form.GetEnumerator() | ForEach-Object {
          "$([System.Uri]::EscapeDataString([string]$_.Key))=$([System.Uri]::EscapeDataString([string]$_.Value))"
        }) -join '&'
        $res = Invoke-RestMethod -Method Post -Uri $uri -Headers @{ Authorization = "Basic $b64" } -Body $encodedBody -ContentType "application/x-www-form-urlencoded"
        Send-Json $Context 200 @{ ok = $true; sid = $res.sid; status = $res.status; to = $res.to; from = $res.from }
      } catch {
        $errMsg = $_.Exception.Message
        if ($_.ErrorDetails -and $_.ErrorDetails.Message) {
          try {
            $twErr = $_.ErrorDetails.Message | ConvertFrom-Json
            if ($twErr.message) { $errMsg = "Twilio ($($twErr.code)): $($twErr.message)" }
          } catch { $errMsg = $_.ErrorDetails.Message }
        }
        Send-Json $Context 502 @{ ok = $false; error = $errMsg }
      }
      continue
    }

    if ([string]::IsNullOrWhiteSpace($ReqPath)) { $ReqPath = 'index.html' }
    $FullPath = [System.IO.Path]::GetFullPath((Join-Path $Root $ReqPath))

    if (-not $FullPath.StartsWith($Root) -or -not (Test-Path $FullPath -PathType Leaf)) {
      $Context.Response.StatusCode = 404
      $Bytes = [System.Text.Encoding]::UTF8.GetBytes("Not Found")
      $Context.Response.OutputStream.Write($Bytes, 0, $bytes.Length)
      $Context.Response.Close()
      continue
    }

    $Ext = [System.IO.Path]::GetExtension($FullPath).ToLowerInvariant()
    $ContentType = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { 'application/octet-stream' }
    $Bytes = [System.IO.File]::ReadAllBytes($FullPath)
    $Context.Response.ContentType = $ContentType
    $Context.Response.ContentLength64 = $Bytes.Length
    $Context.Response.OutputStream.Write($Bytes, 0, $Bytes.Length)
    $Context.Response.Close()
  }
} finally {
  $Listener.Stop()
}

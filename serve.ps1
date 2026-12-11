param(
  [int]$Port = 8765
)

$Root = $PSScriptRoot
$ConfigPath = Join-Path $Root "twilio.config.json"

function Get-TwilioConfig {
  $cfg = @{
    accountSid = $env:TWILIO_ACCOUNT_SID
    authToken  = $env:TWILIO_AUTH_TOKEN
    channel    = "whatsapp"
    whatsappFrom = "whatsapp:+14155238886"
    fromNumber = $env:TWILIO_FROM_NUMBER
    recipientNumber = $env:TWILIO_RECIPIENT_NUMBER
    messagingServiceSid = $env:TWILIO_MESSAGING_SERVICE_SID
  }
  if (Test-Path $ConfigPath -PathType Leaf) {
    try {
      $fileCfg = Get-Content $ConfigPath -Raw | ConvertFrom-Json
      if (-not $cfg.accountSid -and $fileCfg.accountSid) { $cfg.accountSid = $fileCfg.accountSid }
      if (-not $cfg.authToken  -and $fileCfg.authToken)  { $cfg.authToken  = $fileCfg.authToken }
      if ($fileCfg.channel) { $cfg.channel = $fileCfg.channel }
      if ($fileCfg.whatsappFrom) { $cfg.whatsappFrom = $fileCfg.whatsappFrom }
      if (-not $cfg.fromNumber -and $fileCfg.fromNumber) { $cfg.fromNumber = $fileCfg.fromNumber }
      if (-not $cfg.recipientNumber -and $fileCfg.recipientNumber) { $cfg.recipientNumber = $fileCfg.recipientNumber }
      if (-not $cfg.messagingServiceSid -and $fileCfg.messagingServiceSid) { $cfg.messagingServiceSid = $fileCfg.messagingServiceSid }
    } catch { }
  }
  return $cfg
}

function Normalize-Phone([string]$Num) {
  $raw = "$Num".Trim() -replace '^whatsapp:', ''
  $clean = ($raw -replace '[^\+\d]', '').Trim()
  if ($clean -match '^\d{10}$') { return "+91$clean" }
  if ($clean -match '^\d{11,15}$') { return "+$clean" }
  return $clean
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
Write-Host "AgriFlow 3D serving $Root at http://127.0.0.1:$Port/ (Twilio WhatsApp + SMS API enabled)"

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

    if ($ReqPath -eq 'api/twilio-status' -and $Method -eq 'GET') {
      $cfg = Get-TwilioConfig
      Send-Json $Context 200 @{
        configured = ([bool]$cfg.accountSid -and [bool]$cfg.authToken)
        channel = ($cfg.channel | Out-String).Trim()
        whatsappFrom = ($cfg.whatsappFrom | Out-String).Trim()
        hasFrom = ([bool]$cfg.fromNumber -or [bool]$cfg.messagingServiceSid)
        fromNumber = ($cfg.fromNumber | Out-String).Trim()
        recipientNumber = ($cfg.recipientNumber | Out-String).Trim()
        accountSidMasked = if ($cfg.accountSid -and $cfg.accountSid.Length -gt 8) { $cfg.accountSid.Substring(0,6) + "..." + $cfg.accountSid.Substring($cfg.accountSid.Length - 4) } else { "" }
      }
      continue
    }

    if ($ReqPath -eq 'api/twilio-config' -and $Method -eq 'POST') {
      try {
        $body = Read-JsonBody $Context.Request
        $cfg = Get-TwilioConfig
        $newFrom = if ($null -ne $body.fromNumber) { Normalize-Phone "$($body.fromNumber)" } else { $cfg.fromNumber }
        $newRecip = if ($null -ne $body.recipientNumber) { Normalize-Phone "$($body.recipientNumber)" } else { $cfg.recipientNumber }
        $newChannel = if ($body.channel) { "$($body.channel)".Trim().ToLowerInvariant() } else { $cfg.channel }
        $newWaFrom = if ($body.whatsappFrom) {
          $normWa = Normalize-Phone "$($body.whatsappFrom)"
          if ($normWa) { "whatsapp:$normWa" } else { $cfg.whatsappFrom }
        } else { $cfg.whatsappFrom }

        $newCfg = [ordered]@{
          accountSid = $cfg.accountSid
          authToken = $cfg.authToken
          channel = if ($newChannel -in @('whatsapp', 'sms')) { $newChannel } else { 'whatsapp' }
          whatsappFrom = $newWaFrom
          fromNumber = $newFrom
          recipientNumber = $newRecip
          messagingServiceSid = if ($null -ne $body.messagingServiceSid) { "$($body.messagingServiceSid)".Trim() } else { $cfg.messagingServiceSid }
        }
        $newCfg | ConvertTo-Json -Depth 4 | Set-Content -Path $ConfigPath -Encoding UTF8
        Send-Json $Context 200 @{
          ok = $true
          channel = $newCfg.channel
          whatsappFrom = $newCfg.whatsappFrom
          fromNumber = $newCfg.fromNumber
          recipientNumber = $newCfg.recipientNumber
          hasFrom = ([bool]$newCfg.fromNumber -or [bool]$newCfg.messagingServiceSid)
        }
      } catch {
        Send-Json $Context 400 @{ ok = $false; error = $_.Exception.Message }
      }
      continue
    }

    if ($ReqPath -eq 'api/send-sms' -and $Method -eq 'POST') {
      try {
        $body = Read-JsonBody $Context.Request
        $cfg = Get-TwilioConfig
        $channel = if ($body.channel) { "$($body.channel)".Trim().ToLowerInvariant() } else { $cfg.channel }
        if (-not $channel) { $channel = "whatsapp" }

        $rawTo = if ($body.to) { "$($body.to)" } else { $cfg.recipientNumber }
        $toNum = Normalize-Phone $rawTo
        $smsBody = "$($body.body)"

        if (-not $cfg.accountSid -or -not $cfg.authToken) {
          Send-Json $Context 400 @{ ok = $false; error = "Twilio credentials not configured on server." }
          continue
        }
        if ([string]::IsNullOrWhiteSpace($toNum) -or $toNum.Length -lt 10) {
          Send-Json $Context 400 @{ ok = $false; error = "Invalid farmer phone number: $rawTo" }
          continue
        }

        $pair = "$($cfg.accountSid):$($cfg.authToken)"
        $b64 = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes($pair))
        $uri = "https://api.twilio.com/2010-04-01/Accounts/$($cfg.accountSid)/Messages.json"

        if ($channel -eq 'whatsapp') {
          $waFrom = if ($cfg.whatsappFrom) { $cfg.whatsappFrom } else { "whatsapp:+14155238886" }
          $waTo = "whatsapp:$toNum"
          $form = @{ From = $waFrom; To = $waTo; Body = $smsBody }
        } else {
          if (-not $cfg.fromNumber -and -not $cfg.messagingServiceSid) {
            Send-Json $Context 400 @{ ok = $false; needsFromNumber = $true; to = $toNum; error = "Set Twilio From # to send SMS to $toNum." }
            continue
          }
          $form = @{ To = $toNum; Body = $smsBody }
          if ($cfg.messagingServiceSid) { $form.MessagingServiceSid = $cfg.messagingServiceSid }
          else { $form.From = $cfg.fromNumber }
        }

        $encodedBody = ($form.GetEnumerator() | ForEach-Object {
          "$([System.Uri]::EscapeDataString([string]$_.Key))=$([System.Uri]::EscapeDataString([string]$_.Value))"
        }) -join '&'
        $res = Invoke-RestMethod -Method Post -Uri $uri -Headers @{ Authorization = "Basic $b64" } -Body $encodedBody -ContentType "application/x-www-form-urlencoded"
        Send-Json $Context 200 @{ ok = $true; channel = $channel; sid = $res.sid; status = $res.status; to = $res.to; from = $res.from }
      } catch {
        $errMsg = $_.Exception.Message
        $needsJoin = $false
        if ($_.ErrorDetails -and $_.ErrorDetails.Message) {
          try {
            $twErr = $_.ErrorDetails.Message | ConvertFrom-Json
            if ($twErr.code -eq 63015 -or $twErr.code -eq 63016 -or ($channel -eq 'whatsapp' -and $twErr.code -eq 21654)) {
              $needsJoin = $true
              $errMsg = "Join Twilio WhatsApp Sandbox first: open Twilio Console -> Messaging -> Try WhatsApp, and send your 'join <words>' code on WhatsApp to +14155238886 from $toNum."
            } elseif ($twErr.message) {
              $errMsg = "Twilio ($($twErr.code)): $($twErr.message)"
            }
          } catch { $errMsg = $_.ErrorDetails.Message }
        }
        Send-Json $Context 502 @{ ok = $false; needsSandboxJoin = $needsJoin; error = $errMsg }
      }
      continue
    }

    if ([string]::IsNullOrWhiteSpace($ReqPath)) { $ReqPath = 'index.html' }
    $FullPath = [System.IO.Path]::GetFullPath((Join-Path $Root $ReqPath))

    if (-not $FullPath.StartsWith($Root) -or -not (Test-Path $FullPath -PathType Leaf)) {
      $Context.Response.StatusCode = 404
      $Bytes = [System.Text.Encoding]::UTF8.GetBytes("Not Found")
      $Context.Response.OutputStream.Write($Bytes, 0, $Bytes.Length)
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

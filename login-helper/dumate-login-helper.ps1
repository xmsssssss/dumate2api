param(
  [Parameter(Mandatory = $true)]
  [string]$AdminUrl,

  [Parameter(Mandatory = $true)]
  [string]$PairingCode,

  [string]$LoginUrl = 'https://login.bce.baidu.com/?passport_phone=true&from=dumate&loginScene=dumate&redirect=https%3A%2F%2Fconsole.bce.baidu.com%2F'
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$script:helperWs = $null
$script:cdpPort = 0
$script:browserProcess = $null
$script:profileDir = $null
$script:cdpId = 0

function Write-Step {
  param([string]$Message)
  Write-Host "[dumate] $Message" -ForegroundColor Cyan
}

function Write-WarnStep {
  param([string]$Message)
  Write-Host "[dumate] $Message" -ForegroundColor Yellow
}

function Get-BrowserPath {
  $candidates = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
  )
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
      return $candidate
    }
  }
  throw 'Chrome or Edge was not found. Install one of them and retry.'
}

function Get-FreeLoopbackPort {
  $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
  $listener.Start()
  try {
    return ([Net.IPEndPoint]$listener.LocalEndpoint).Port
  } finally {
    $listener.Stop()
  }
}

function Wait-DevToolsBrowser {
  param(
    [int]$Port,
    [int]$TimeoutSeconds = 30
  )
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if ($script:browserProcess -and $script:browserProcess.HasExited) {
      throw 'The browser exited before its login page became ready.'
    }
    try {
      $version = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 2
      if ($version -and $version.webSocketDebuggerUrl) {
        return [string]$version.webSocketDebuggerUrl
      }
    } catch {
      # Chrome may still be starting.
    }
    Start-Sleep -Milliseconds 250
  }
  throw 'Timed out while waiting for the browser debugging endpoint.'
}

function Close-DevToolsSocket {
  if ($script:helperWs) {
    try {
      $script:helperWs.Abort()
    } catch {
      # Best-effort cleanup only.
    }
    try {
      $script:helperWs.Dispose()
    } catch {
      # Best-effort cleanup only.
    }
  }
  $script:helperWs = $null
}

function Connect-DevTools {
  param([string]$WebSocketUrl)
  Close-DevToolsSocket
  $script:helperWs = [Net.WebSockets.ClientWebSocket]::new()
  $cts = [Threading.CancellationTokenSource]::new(10000)
  try {
    $null = $script:helperWs.ConnectAsync([Uri]$WebSocketUrl, $cts.Token).GetAwaiter().GetResult()
  } finally {
    $cts.Dispose()
  }
}

function Ensure-DevToolsConnected {
  if ($script:helperWs -and $script:helperWs.State -eq [Net.WebSockets.WebSocketState]::Open) {
    return
  }
  $version = Invoke-RestMethod -Uri "http://127.0.0.1:$($script:cdpPort)/json/version" -TimeoutSec 3
  if (-not $version -or -not $version.webSocketDebuggerUrl) {
    throw 'The browser debugging endpoint is unavailable.'
  }
  Connect-DevTools -WebSocketUrl ([string]$version.webSocketDebuggerUrl)
}

function Invoke-Cdp {
  param(
    [string]$Method,
    [hashtable]$Params = @{},
    [int]$TimeoutMs = 10000
  )
  Ensure-DevToolsConnected

  $script:cdpId += 1
  $requestId = $script:cdpId
  $payload = @{
    id = $requestId
    method = $Method
    params = $Params
  } | ConvertTo-Json -Compress -Depth 20
  $bytes = [Text.Encoding]::UTF8.GetBytes($payload)
  $segment = [ArraySegment[byte]]::new($bytes)
  $cts = [Threading.CancellationTokenSource]::new($TimeoutMs)
  try {
    $null = $script:helperWs.SendAsync(
      $segment,
      [Net.WebSockets.WebSocketMessageType]::Text,
      $true,
      $cts.Token
    ).GetAwaiter().GetResult()

    while ($true) {
      $stream = [IO.MemoryStream]::new()
      try {
        do {
          $buffer = New-Object byte[] 65536
          $receiveSegment = [ArraySegment[byte]]::new($buffer)
          $result = $script:helperWs.ReceiveAsync($receiveSegment, $cts.Token).GetAwaiter().GetResult()
          if ($result.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Close) {
            throw 'The browser closed the debugging connection.'
          }
          $stream.Write($buffer, 0, $result.Count)
        } while (-not $result.EndOfMessage)
        $text = [Text.Encoding]::UTF8.GetString($stream.ToArray())
      } finally {
        $stream.Dispose()
      }

      $message = $text | ConvertFrom-Json
      if ($message.id -ne $requestId) {
        continue
      }
      if ($message.error) {
        throw "Browser command failed: $($message.error.message)"
      }
      return $message.result
    }
  } catch {
    Close-DevToolsSocket
    throw
  } finally {
    $cts.Dispose()
  }
}

function Get-AuthCookie {
  $result = Invoke-Cdp -Method 'Storage.getCookies'
  $unique = [System.Collections.Hashtable]::new([StringComparer]::Ordinal)
  foreach ($cookie in @($result.cookies)) {
    if ([string]::IsNullOrEmpty($cookie.name) -or [string]::IsNullOrEmpty($cookie.value)) {
      continue
    }
    $domain = ([string]$cookie.domain).Trim().TrimStart('.').ToLowerInvariant()
    $isAllowedDomain = (
      $domain -eq 'baidu.com' -or
      $domain.EndsWith('.baidu.com') -or
      $domain -eq 'dumate.cn' -or
      $domain.EndsWith('.dumate.cn')
    )
    if (-not $isAllowedDomain) {
      continue
    }
    $path = [string]$cookie.path
    if ([string]::IsNullOrEmpty($path)) {
      $path = '/'
    }
    $key = "$($cookie.name)`0$domain`0$path"
    $unique[$key] = $cookie
  }

  $byName = [System.Collections.Hashtable]::new([StringComparer]::Ordinal)
  foreach ($cookie in $unique.Values) {
    $cookieName = [string]$cookie.name
    $current = $byName[$cookieName]
    if (-not $current) {
      $byName[$cookieName] = $cookie
      continue
    }
    $domain = ([string]$cookie.domain).Trim().TrimStart('.').ToLowerInvariant()
    $currentDomain = ([string]$current.domain).Trim().TrimStart('.').ToLowerInvariant()
    $path = [string]$cookie.path
    $currentPath = [string]$current.path
    if (
      $domain.Length -gt $currentDomain.Length -or
      ($domain.Length -eq $currentDomain.Length -and $path.Length -gt $currentPath.Length)
    ) {
      $byName[$cookieName] = $cookie
    }
  }
  $cookie = @($byName.Values | ForEach-Object {
    "$($_.name)=$($_.value)"
  }) -join '; '
  return @{
    cookie = $cookie
    has_bduss = $byName.ContainsKey('BDUSS')
    has_bduss_bfess = $byName.ContainsKey('BDUSS_BFESS')
    has_console = $byName.ContainsKey('bce-long-term-sessionid')
    has_cassid = $byName.ContainsKey('CASSSID')
  }
}

function Get-OpenPageCount {
  $targets = Invoke-Cdp -Method 'Target.getTargets'
  return @($targets.targetInfos | Where-Object { $_.type -eq 'page' }).Count
}

function Submit-HelperCookie {
  param([string]$Cookie)

  $body = @{
    pairing_code = $PairingCode
    cookie = $Cookie
  } | ConvertTo-Json -Compress -Depth 5
  $bodyBytes = [Text.Encoding]::UTF8.GetBytes($body)

  try {
    return Invoke-RestMethod `
      -Method Post `
      -Uri "$AdminUrl/api/admin/web-accounts/login/helper/submit" `
      -ContentType 'application/json; charset=utf-8' `
      -Headers @{ 'User-Agent' = 'dumate2api-login-helper/1.0' } `
      -Body $bodyBytes `
      -TimeoutSec 90
  } catch {
    $detail = $_.ErrorDetails.Message
    if (-not $detail -and $_.Exception.Response) {
      try {
        $reader = [IO.StreamReader]::new($_.Exception.Response.GetResponseStream())
        try {
          $detail = $reader.ReadToEnd()
        } finally {
          $reader.Dispose()
        }
      } catch {
        # Fall through to the transport error below.
      }
    }
    if ($detail) {
      try {
        $parsed = $detail | ConvertFrom-Json
        if ($parsed.error) {
          $detail = $parsed.error
        }
      } catch {
        # Keep the raw response when it is not JSON.
      }
    }
    throw "The admin server rejected the login result: $detail"
  }
}

function Stop-Helper {
  if ($script:helperWs -and $script:helperWs.State -eq [Net.WebSockets.WebSocketState]::Open) {
    try {
      $null = Invoke-Cdp -Method 'Browser.close' -TimeoutMs 2000
    } catch {
      # The browser may close the socket before replying.
    }
  }
  Close-DevToolsSocket

  if ($script:browserProcess -and -not $script:browserProcess.HasExited) {
    Start-Sleep -Milliseconds 500
    if (-not $script:browserProcess.HasExited) {
      Stop-Process -Id $script:browserProcess.Id -Force -ErrorAction SilentlyContinue
    }
  }
  $script:browserProcess = $null

  if ($script:profileDir) {
    $tempRoot = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\') + '\'
    $profile = [IO.Path]::GetFullPath($script:profileDir)
    if ($profile.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase)) {
      for ($attempt = 0; $attempt -lt 5; $attempt++) {
        try {
          Remove-Item -LiteralPath $profile -Recurse -Force
          break
        } catch {
          Start-Sleep -Milliseconds 500
        }
      }
    }
  }
  $script:profileDir = $null
}

try {
  if ($AdminUrl -notmatch '^[A-Za-z][A-Za-z0-9+.-]*://') {
    $AdminUrl = "http://$AdminUrl"
  }
  $adminUri = [Uri]$AdminUrl
  if ($adminUri.Scheme -notin @('http', 'https')) {
    throw 'Admin URL must start with http:// or https://.'
  }
  $AdminUrl = $AdminUrl.TrimEnd('/')
  $PairingCode = $PairingCode.Trim()
  if (-not $PairingCode) {
    throw 'Pairing code is empty.'
  }

  $browser = Get-BrowserPath
  $port = Get-FreeLoopbackPort
  $script:cdpPort = $port
  $script:profileDir = Join-Path $env:TEMP (
    "dumate-login-helper-$PID-" + [Guid]::NewGuid().ToString('N')
  )
  New-Item -ItemType Directory -Path $script:profileDir | Out-Null

  Write-Step "Opening $browser"
  $arguments = @(
    "--remote-debugging-port=$port",
    "--user-data-dir=`"$($script:profileDir)`"",
    '--no-first-run',
    '--no-default-browser-check',
    '--start-maximized',
    $LoginUrl
  ) -join ' '
  $script:browserProcess = Start-Process `
    -FilePath $browser `
    -ArgumentList $arguments `
    -PassThru

  $browserWsUrl = Wait-DevToolsBrowser -Port $port
  Connect-DevTools -WebSocketUrl $browserWsUrl
  Write-Step 'Complete the Baidu login in the browser window.'

  $deadline = (Get-Date).AddMinutes(15)
  $nextSettle = [DateTime]::MinValue
  $bdussSeenAt = $null
  $consoleSeenAt = $null
  $bdussAnnounced = $false
  $consoleOnlyAnnounced = $false
  $settleIdx = 0
  $emptyPagesCount = 0
  $cdpFailCount = 0
  while ((Get-Date) -lt $deadline) {
    if ($script:browserProcess.HasExited) {
      throw 'The browser window was closed before login completed.'
    }

    try {
      $pageCount = Get-OpenPageCount
      if ($pageCount -le 0) {
        $emptyPagesCount += 1
        if ($emptyPagesCount -ge 3) {
          throw 'The browser window was closed before login completed.'
        }
        Start-Sleep -Milliseconds 1000
        continue
      }
      $emptyPagesCount = 0
      $auth = Get-AuthCookie
      $cdpFailCount = 0
    } catch {
      if ($script:browserProcess.HasExited) {
        throw 'The browser window was closed before login completed.'
      }
      $cdpFailCount += 1
      if ($cdpFailCount -ge 5) {
        throw
      }
      Start-Sleep -Milliseconds 1000
      continue
    }

    if ($auth.has_bduss -and $auth.has_console) {
      Write-Step 'Login detected. Submitting the credential to the admin server.'
      $response = Submit-HelperCookie -Cookie $auth.cookie
      $accountName = ''
      if ($response.account -and $response.account.name) {
        $accountName = [string]$response.account.name
      }
      if ($accountName) {
        Write-Host "[dumate] Account added: $accountName" -ForegroundColor Green
      } else {
        Write-Host '[dumate] Account added successfully.' -ForegroundColor Green
      }
      exit 0
    }

    if ($auth.has_bduss -and -not $bdussAnnounced) {
      $bdussAnnounced = $true
      $bdussSeenAt = Get-Date
      Write-Step 'Baidu login detected (BDUSS).'
    }

    if ($auth.has_bduss -and -not $auth.has_console -and $bdussSeenAt -and (((Get-Date) - $bdussSeenAt).TotalSeconds -ge 3) -and (Get-Date) -ge $nextSettle) {
      Write-Step 'Establishing the Baidu console session...'
      $settleUrls = @(
        'https://console.bce.baidu.com/',
        'https://console.bce.baidu.com/ai/#/app/dumate/overview'
      )
      $url = $settleUrls[$settleIdx % $settleUrls.Count]
      $settleIdx += 1
      try {
        $null = Invoke-Cdp -Method 'Target.createTarget' -Params @{ url = $url }
      } catch {
        # Keep polling; the cookie may already be present.
      }
      $nextSettle = (Get-Date).AddSeconds(8)
    } elseif (-not $auth.has_bduss -and $auth.has_console) {
      if (-not $consoleSeenAt) {
        $consoleSeenAt = Get-Date
      }
      if (-not $consoleOnlyAnnounced) {
        $consoleOnlyAnnounced = $true
        Write-WarnStep 'Console session detected without BDUSS. Waiting briefly, then submitting session cookie...'
      }
      if (((Get-Date) - $consoleSeenAt).TotalSeconds -ge 4) {
        Write-Step 'Submitting console session credential to the admin server.'
        $response = Submit-HelperCookie -Cookie $auth.cookie
        $accountName = ''
        if ($response.account -and $response.account.name) {
          $accountName = [string]$response.account.name
        }
        if ($accountName) {
          Write-Host "[dumate] Account added: $accountName" -ForegroundColor Green
        } else {
          Write-Host '[dumate] Account added successfully.' -ForegroundColor Green
        }
        exit 0
      }
    }

    Start-Sleep -Milliseconds 1200
  }

  throw 'The pairing code expired after 15 minutes. Generate a new code and retry.'
} catch {
  Write-Host "[dumate] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  Stop-Helper
}

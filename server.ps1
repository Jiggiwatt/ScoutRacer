# ScoutRacer Local Web & CSV Storage Server
# Zero-install server using Windows built-in PowerShell 5.1 (.NET TcpListener)
# Runs on http://127.0.0.1:<port>/ (a secure context for Web Serial API in Edge/Chrome)
# without needing Administrator rights, HTTP.sys, Python, or Node.js.

param(
    [int]$Port = 8765,
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppDir = Join-Path $RootDir 'app'
$ConfigDir = Join-Path $RootDir 'config'
$DataDir = Join-Path $RootDir 'data'
$SettingsPath = Join-Path $ConfigDir 'settings.json'

if (-not (Test-Path $ConfigDir)) { New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null }
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }

$CsvHeaders = @('RaceId', 'RaceNumber', 'Timestamp', 'EventName', 'Track', 'RacerName', 'Place', 'TimeSeconds', 'Status', 'GateMode', 'Source')
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Get-DefaultSettings {
    return [ordered]@{
        eventName             = 'Scout Buggy Race'
        currentRaceFile       = (Join-Path $DataDir 'current_race_results.csv')
        historicalResultsFile = (Join-Path $DataDir 'historical_results.csv')
        gateMode              = 'manual'
        electronicTriggerType = 'dtr'
        electronicPulseMs     = 300
        electronicCommand     = 'S'
        electronicCountdown   = $true
        baudRate              = 9600
        decimalPlaces         = 4
        autoMaskEmptyLanes    = $true
        pollGateSwitch        = $true
        trackCount            = 4
    }
}

function Load-Settings {
    $defaults = Get-DefaultSettings
    if (-not (Test-Path $SettingsPath)) {
        Save-Settings $defaults
        return $defaults
    }
    try {
        $raw = [System.IO.File]::ReadAllText($SettingsPath, [System.Text.Encoding]::UTF8)
        $loaded = $raw | ConvertFrom-Json
        $merged = [ordered]@{}
        foreach ($key in $defaults.Keys) {
            if ($null -ne $loaded.PSObject.Properties[$key]) {
                $merged[$key] = $loaded.$key
            } else {
                $merged[$key] = $defaults[$key]
            }
        }
        return $merged
    } catch {
        Write-Warning "Could not parse settings.json, restoring defaults: $_"
        Save-Settings $defaults
        return $defaults
    }
}

function Save-Settings($settingsObj) {
    $json = $settingsObj | ConvertTo-Json -Depth 5
    [System.IO.File]::WriteAllText($SettingsPath, $json, $Utf8NoBom)
}

function Ensure-CsvFile([string]$FilePath) {
    if ([string]::IsNullOrWhiteSpace($FilePath)) {
        throw "CSV file path cannot be empty."
    }
    $parent = Split-Path -Parent $FilePath
    if (-not [string]::IsNullOrWhiteSpace($parent) -and -not (Test-Path $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    if (-not (Test-Path $FilePath)) {
        $headerLine = ($CsvHeaders -join ',') + "`r`n"
        [System.IO.File]::WriteAllText($FilePath, $headerLine, $Utf8NoBom)
    }
}

function Escape-CsvField($Value) {
    if ($null -eq $Value) { return '' }
    $str = [string]$Value
    if ($str.Contains('"') -or $str.Contains(',') -or $str.Contains("`r") -or $str.Contains("`n")) {
        return '"' + $str.Replace('"', '""') + '"'
    }
    return $str
}

function Read-CsvResults([string]$FilePath) {
    if ([string]::IsNullOrWhiteSpace($FilePath) -or -not (Test-Path $FilePath)) {
        return @()
    }
    $content = [System.IO.File]::ReadAllText($FilePath, [System.Text.Encoding]::UTF8)
    if ([string]::IsNullOrWhiteSpace($content)) {
        return @()
    }
    try {
        $rows = @(Import-Csv -Path $FilePath -Encoding UTF8)
        return $rows
    } catch {
        Write-Warning "Error reading CSV at ${FilePath}: $_"
        return @()
    }
}

function Write-CsvRows([string]$FilePath, $Rows) {
    Ensure-CsvFile $FilePath
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.AppendLine(($CsvHeaders -join ','))
    foreach ($row in $Rows) {
        $fields = @()
        foreach ($h in $CsvHeaders) {
            $val = ''
            if ($row -is [System.Collections.IDictionary]) {
                if ($row.Contains($h)) { $val = $row[$h] }
            } elseif ($null -ne $row.PSObject.Properties[$h]) {
                $val = $row.$h
            }
            $fields += (Escape-CsvField $val)
        }
        [void]$sb.AppendLine(($fields -join ','))
    }
    [System.IO.File]::WriteAllText($FilePath, $sb.ToString(), $Utf8NoBom)
}

function Append-CsvRows([string]$FilePath, $NewRows) {
    Ensure-CsvFile $FilePath
    $existing = [System.IO.File]::ReadAllText($FilePath, [System.Text.Encoding]::UTF8)
    $sb = New-Object System.Text.StringBuilder
    if ([string]::IsNullOrWhiteSpace($existing)) {
        [void]$sb.AppendLine(($CsvHeaders -join ','))
    } elseif (-not $existing.EndsWith("`n")) {
        [void]$sb.AppendLine('')
    }
    foreach ($row in $NewRows) {
        $fields = @()
        foreach ($h in $CsvHeaders) {
            $val = ''
            if ($row -is [System.Collections.IDictionary]) {
                if ($row.Contains($h)) { $val = $row[$h] }
            } elseif ($null -ne $row.PSObject.Properties[$h]) {
                $val = $row.$h
            }
            $fields += (Escape-CsvField $val)
        }
        [void]$sb.AppendLine(($fields -join ','))
    }
    [System.IO.File]::AppendAllText($FilePath, $sb.ToString(), $Utf8NoBom)
}

function Get-FileStats([string]$FilePath) {
    $exists = (-not [string]::IsNullOrWhiteSpace($FilePath)) -and (Test-Path $FilePath)
    $rowCount = 0
    $raceCount = 0
    if ($exists) {
        $rows = @(Read-CsvResults $FilePath)
        $rowCount = $rows.Count
        if ($rowCount -gt 0) {
            $raceIds = @($rows | ForEach-Object { $_.RaceId } | Where-Object { $_ } | Select-Object -Unique)
            $raceCount = $raceIds.Count
        }
    }
    return [ordered]@{
        path      = $FilePath
        exists    = $exists
        rowCount  = $rowCount
        raceCount = $raceCount
    }
}

function Open-WindowsFileDialog([string]$Mode, [string]$InitialPath, [string]$Title) {
    $runspace = [System.Management.Automation.Runspaces.RunspaceFactory]::CreateRunspace()
    $runspace.ApartmentState = 'STA'
    $runspace.ThreadOptions = 'ReuseThread'
    $runspace.Open()
    try {
        $ps = [PowerShell]::Create()
        $ps.Runspace = $runspace
        [void]$ps.AddScript({
            param($m, $initPath, $dlgTitle)
            Add-Type -AssemblyName System.Windows.Forms
            $owner = New-Object System.Windows.Forms.Form
            $owner.TopMost = $true
            $owner.StartPosition = 'CenterScreen'
            $owner.Width = 0
            $owner.Height = 0

            if ($m -eq 'save') {
                $dlg = New-Object System.Windows.Forms.SaveFileDialog
                $dlg.OverwritePrompt = $false
                $dlg.CreatePrompt = $false
            } else {
                $dlg = New-Object System.Windows.Forms.OpenFileDialog
                $dlg.CheckFileExists = $false
            }
            $dlg.Filter = 'CSV Spreadsheets (*.csv)|*.csv|All Files (*.*)|*.*'
            $dlg.DefaultExt = 'csv'
            $dlg.Title = $dlgTitle

            if (-not [string]::IsNullOrWhiteSpace($initPath)) {
                $dir = Split-Path -Parent $initPath
                $file = Split-Path -Leaf $initPath
                if (-not [string]::IsNullOrWhiteSpace($dir) -and (Test-Path $dir)) {
                    $dlg.InitialDirectory = $dir
                }
                if (-not [string]::IsNullOrWhiteSpace($file)) {
                    $dlg.FileName = $file
                }
            }

            $result = $dlg.ShowDialog($owner)
            $owner.Dispose()
            if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
                return $dlg.FileName
            }
            return $null
        }).AddArgument($Mode).AddArgument($InitialPath).AddArgument($Title)

        $selected = $ps.Invoke()
        $ps.Dispose()
        if ($selected -and $selected.Count -gt 0) {
            return [string]$selected[0]
        }
        return $null
    } finally {
        $runspace.Close()
        $runspace.Dispose()
    }
}

function Get-StatusText([int]$Code) {
    switch ($Code) {
        200 { return 'OK' }
        400 { return 'Bad Request' }
        403 { return 'Forbidden' }
        404 { return 'Not Found' }
        405 { return 'Method Not Allowed' }
        500 { return 'Internal Server Error' }
        default { return 'OK' }
    }
}

function Send-RawHttpResponse($Stream, [int]$StatusCode, [string]$ContentType, [byte[]]$BodyBytes, [hashtable]$ExtraHeaders = @{}) {
    $statusText = Get-StatusText $StatusCode
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append("HTTP/1.1 $StatusCode $statusText`r`n")
    [void]$sb.Append("Content-Type: $ContentType`r`n")
    [void]$sb.Append("Content-Length: $($BodyBytes.Length)`r`n")
    [void]$sb.Append("Connection: close`r`n")
    foreach ($k in $ExtraHeaders.Keys) {
        [void]$sb.Append("${k}: $($ExtraHeaders[$k])`r`n")
    }
    [void]$sb.Append("`r`n")

    $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($sb.ToString())
    $Stream.Write($headerBytes, 0, $headerBytes.Length)
    if ($BodyBytes.Length -gt 0) {
        $Stream.Write($BodyBytes, 0, $BodyBytes.Length)
    }
    $Stream.Flush()
}

function Send-JsonResponse($Stream, $Data, [int]$StatusCode = 200) {
    $json = $Data | ConvertTo-Json -Depth 6
    if ($null -eq $json) { $json = '{}' }
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    Send-RawHttpResponse $Stream $StatusCode 'application/json; charset=utf-8' $bytes @{ 'Cache-Control' = 'no-store' }
}

function Send-FileResponse($Stream, [string]$FilePath, [hashtable]$ExtraHeaders = @{}) {
    $ext = [System.IO.Path]::GetExtension($FilePath).ToLowerInvariant()
    $mimeTypes = @{
        '.html' = 'text/html; charset=utf-8'
        '.css'  = 'text/css; charset=utf-8'
        '.js'   = 'application/javascript; charset=utf-8'
        '.json' = 'application/json; charset=utf-8'
        '.svg'  = 'image/svg+xml'
        '.png'  = 'image/png'
        '.ico'  = 'image/x-icon'
        '.csv'  = 'text/csv; charset=utf-8'
    }
    $contentType = if ($mimeTypes.ContainsKey($ext)) { $mimeTypes[$ext] } else { 'application/octet-stream' }
    $bytes = [System.IO.File]::ReadAllBytes($FilePath)
    $headers = @{ 'Cache-Control' = 'no-cache' }
    foreach ($k in $ExtraHeaders.Keys) { $headers[$k] = $ExtraHeaders[$k] }
    Send-RawHttpResponse $Stream 200 $contentType $bytes $headers
}

function Read-HttpRequest($Stream) {
    # Read headers byte-by-byte until \r\n\r\n
    $headerMem = New-Object System.IO.MemoryStream
    $b0 = 0; $b1 = 0; $b2 = 0; $b3 = 0
    $foundEnd = $false
    while ($true) {
        $next = $Stream.ReadByte()
        if ($next -lt 0) { break }
        $headerMem.WriteByte([byte]$next)
        $b0 = $b1; $b1 = $b2; $b2 = $b3; $b3 = $next
        if ($b0 -eq 13 -and $b1 -eq 10 -and $b2 -eq 13 -and $b3 -eq 10) {
            $foundEnd = $true
            break
        }
        if ($headerMem.Length -gt 65536) { break }
    }
    if (-not $foundEnd -or $headerMem.Length -eq 0) {
        return $null
    }

    $headerText = [System.Text.Encoding]::ASCII.GetString($headerMem.ToArray())
    $lines = $headerText -split "`r`n"
    if ($lines.Count -eq 0) { return $null }

    $reqParts = $lines[0] -split ' '
    if ($reqParts.Count -lt 2) { return $null }

    $method = $reqParts[0].ToUpperInvariant()
    $rawTarget = $reqParts[1]
    $pathOnly = ($rawTarget -split '\?')[0]

    $headers = @{}
    for ($i = 1; $i -lt $lines.Count; $i++) {
        $line = $lines[$i]
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $idx = $line.IndexOf(':')
        if ($idx -gt 0) {
            $k = $line.Substring(0, $idx).Trim().ToLowerInvariant()
            $v = $line.Substring($idx + 1).Trim()
            $headers[$k] = $v
        }
    }

    $body = ''
    if ($headers.ContainsKey('content-length')) {
        $len = [int]$headers['content-length']
        if ($len -gt 0) {
            $buf = New-Object byte[] $len
            $offset = 0
            while ($offset -lt $len) {
                $read = $Stream.Read($buf, $offset, $len - $offset)
                if ($read -le 0) { break }
                $offset += $read
            }
            $body = [System.Text.Encoding]::UTF8.GetString($buf, 0, $offset)
        }
    }

    return [PSCustomObject]@{
        Method  = $method
        Path    = $pathOnly
        Headers = $headers
        Body    = $body
    }
}

function Open-BrowserUrl([string]$Url) {
    $edgePaths = @(
        "$env:ProgramFiles(x86)\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
    )
    $chromePaths = @(
        "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
        "$env:ProgramFiles(x86)\Google\Chrome\Application\chrome.exe",
        "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
    )
    foreach ($p in ($edgePaths + $chromePaths)) {
        if (Test-Path $p) {
            Start-Process -FilePath $p -ArgumentList $Url
            return
        }
    }
    Start-Process $Url
}

# Initialize settings and default CSV files on first launch
$initialSettings = Load-Settings
Ensure-CsvFile $initialSettings.currentRaceFile
Ensure-CsvFile $initialSettings.historicalResultsFile

# In-memory live race state for real-time Audience Scoreboard synchronization
$script:LiveState = [ordered]@{
    updatedAt    = (Get-Date).ToString('o')
    eventName    = $initialSettings.eventName
    decimalPlaces = $initialSettings.decimalPlaces
    racePhase    = 'idle'
    nextRaceNum  = 1
    gateMode     = $initialSettings.gateMode
    countdown    = $null
    raceStartedAt = $null
    lineup       = @()
    currentHeat  = $null
}

# Find an available port starting at $Port
$listener = $null
$boundPort = $Port
for ($tryPort = $Port; $tryPort -lt ($Port + 20); $tryPort++) {
    $candidate = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $tryPort)
    try {
        $candidate.Start()
        $listener = $candidate
        $boundPort = $tryPort
        break
    } catch {
        try { $candidate.Stop() } catch {}
    }
}

if ($null -eq $listener) {
    throw "Unable to start local server on ports $Port..$($Port + 19)."
}

$serverUrl = "http://127.0.0.1:$boundPort/"
Write-Host "ScoutRacer is running at $serverUrl" -ForegroundColor Green
Write-Host "Current Race File:       $($initialSettings.currentRaceFile)"
Write-Host "Historical Results File: $($initialSettings.historicalResultsFile)"
Write-Host ""
Write-Host "Keep this window open while racing. Press Ctrl+C (or Q) to stop." -ForegroundColor Yellow

if (-not $NoBrowser) {
    Open-BrowserUrl $serverUrl
}

try {
    while ($true) {
        if (-not $listener.Pending()) {
            try {
                if (-not [Console]::IsInputRedirected -and [Console]::KeyAvailable) {
                    $key = [Console]::ReadKey($true)
                    if ($key.Key -eq [ConsoleKey]::Q) {
                        break
                    }
                }
            } catch {}
            Start-Sleep -Milliseconds 50
            continue
        }
        $client = $listener.AcceptTcpClient()
        try {
            $client.ReceiveTimeout = 10000
            $client.SendTimeout = 10000
            $stream = $client.GetStream()
            $req = Read-HttpRequest $stream
            if ($null -eq $req) { continue }

            $path = $req.Path
            $method = $req.Method

            try {
                # --- API Routes ---
                if ($path -eq '/api/health' -and $method -eq 'GET') {
                    Send-JsonResponse $stream @{
                        ok      = $true
                        version = '1.1.0'
                        port    = $boundPort
                        rootDir = $RootDir
                    }
                    continue
                }

                if ($path -eq '/api/live-state' -and $method -eq 'GET') {
                    Send-JsonResponse $stream $script:LiveState
                    continue
                }

                if ($path -eq '/api/live-state' -and $method -eq 'POST') {
                    if (-not [string]::IsNullOrWhiteSpace($req.Body)) {
                        $incomingLive = $req.Body | ConvertFrom-Json
                        $nextLive = [ordered]@{ updatedAt = (Get-Date).ToString('o') }
                        foreach ($prop in $incomingLive.PSObject.Properties) {
                            $nextLive[$prop.Name] = $prop.Value
                        }
                        $script:LiveState = $nextLive
                    }
                    Send-JsonResponse $stream @{ ok = $true; updatedAt = $script:LiveState.updatedAt }
                    continue
                }

                if ($path -eq '/api/settings' -and $method -eq 'GET') {
                    $s = Load-Settings
                    Send-JsonResponse $stream @{
                        settings        = $s
                        currentFileInfo = (Get-FileStats $s.currentRaceFile)
                        historyFileInfo = (Get-FileStats $s.historicalResultsFile)
                    }
                    continue
                }

                if ($path -eq '/api/settings' -and $method -eq 'POST') {
                    $incoming = $req.Body | ConvertFrom-Json
                    $current = Load-Settings
                    foreach ($prop in $incoming.PSObject.Properties) {
                        if ($current.Contains($prop.Name)) {
                            $current[$prop.Name] = $prop.Value
                        }
                    }
                    if (-not [string]::IsNullOrWhiteSpace($current.currentRaceFile)) {
                        Ensure-CsvFile $current.currentRaceFile
                    }
                    if (-not [string]::IsNullOrWhiteSpace($current.historicalResultsFile)) {
                        Ensure-CsvFile $current.historicalResultsFile
                    }
                    Save-Settings $current
                    Send-JsonResponse $stream @{
                        ok              = $true
                        settings        = $current
                        currentFileInfo = (Get-FileStats $current.currentRaceFile)
                        historyFileInfo = (Get-FileStats $current.historicalResultsFile)
                    }
                    continue
                }

                if ($path -eq '/api/browse-file' -and $method -eq 'POST') {
                    $payload = if ($req.Body) { $req.Body | ConvertFrom-Json } else { $null }
                    $mode = if ($payload -and $payload.mode) { [string]$payload.mode } else { 'save' }
                    $initPath = if ($payload -and $payload.initialPath) { [string]$payload.initialPath } else { $DataDir }
                    $title = if ($payload -and $payload.title) { [string]$payload.title } else { 'Select CSV File' }
                    $chosen = Open-WindowsFileDialog -Mode $mode -InitialPath $initPath -Title $title
                    Send-JsonResponse $stream @{
                        cancelled = ($null -eq $chosen)
                        path      = $chosen
                    }
                    continue
                }

                if ($path -eq '/api/open-folder' -and $method -eq 'POST') {
                    $payload = if ($req.Body) { $req.Body | ConvertFrom-Json } else { $null }
                    $targetPath = if ($payload -and $payload.path) { [string]$payload.path } else { $DataDir }
                    $dir = if (Test-Path $targetPath -PathType Container) { $targetPath } else { Split-Path -Parent $targetPath }
                    if (-not [string]::IsNullOrWhiteSpace($dir) -and (Test-Path $dir)) {
                        Start-Process explorer.exe -ArgumentList "`"$dir`""
                        Send-JsonResponse $stream @{ ok = $true }
                    } else {
                        Send-JsonResponse $stream @{ ok = $false; error = 'Folder does not exist yet.' } 404
                    }
                    continue
                }

                if ($path -eq '/api/results' -and $method -eq 'GET') {
                    $s = Load-Settings
                    Ensure-CsvFile $s.currentRaceFile
                    $rows = @(Read-CsvResults $s.currentRaceFile)
                    Send-JsonResponse $stream @{
                        filePath = $s.currentRaceFile
                        rows     = $rows
                        fileInfo = (Get-FileStats $s.currentRaceFile)
                    }
                    continue
                }

                if ($path -eq '/api/results' -and $method -eq 'POST') {
                    $s = Load-Settings
                    $payload = $req.Body | ConvertFrom-Json
                    $newRows = @($payload.rows)
                    if ($newRows.Count -eq 0) {
                        Send-JsonResponse $stream @{ ok = $false; error = 'No race rows provided.' } 400
                        continue
                    }
                    Append-CsvRows -FilePath $s.currentRaceFile -NewRows $newRows
                    $allRows = @(Read-CsvResults $s.currentRaceFile)
                    Send-JsonResponse $stream @{
                        ok       = $true
                        filePath = $s.currentRaceFile
                        saved    = $newRows.Count
                        rows     = $allRows
                        fileInfo = (Get-FileStats $s.currentRaceFile)
                    }
                    continue
                }

                if ($path -like '/api/results/*' -and $method -eq 'DELETE') {
                    $raceId = [System.Uri]::UnescapeDataString($path.Substring('/api/results/'.Length))
                    $s = Load-Settings
                    $existing = @(Read-CsvResults $s.currentRaceFile)
                    $remaining = @($existing | Where-Object { $_.RaceId -ne $raceId })
                    Write-CsvRows -FilePath $s.currentRaceFile -Rows $remaining
                    Send-JsonResponse $stream @{
                        ok       = $true
                        removed  = ($existing.Count - $remaining.Count)
                        rows     = $remaining
                        fileInfo = (Get-FileStats $s.currentRaceFile)
                    }
                    continue
                }

                if ($path -eq '/api/results/export' -and $method -eq 'GET') {
                    $s = Load-Settings
                    Ensure-CsvFile $s.currentRaceFile
                    $fileName = Split-Path -Leaf $s.currentRaceFile
                    Send-FileResponse $stream $s.currentRaceFile @{ 'Content-Disposition' = "attachment; filename=`"$fileName`"" }
                    continue
                }

                # --- Static Web App Files ---
                $relPath = if ($path -eq '/') { 'index.html' } else { $path.TrimStart('/') }
                $relPath = $relPath -replace '/', [System.IO.Path]::DirectorySeparatorChar
                $fullPath = [System.IO.Path]::GetFullPath((Join-Path $AppDir $relPath))
                $appRootFull = [System.IO.Path]::GetFullPath($AppDir)

                if (-not $fullPath.StartsWith($appRootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                    Send-JsonResponse $stream @{ error = 'Forbidden' } 403
                    continue
                }

                if (Test-Path $fullPath -PathType Leaf) {
                    Send-FileResponse $stream $fullPath
                } else {
                    Send-JsonResponse $stream @{ error = "Not found: $path" } 404
                }
            } catch {
                Write-Warning "Request error ($method $path): $_"
                try {
                    Send-JsonResponse $stream @{ ok = $false; error = $_.Exception.Message } 500
                } catch {}
            }
        } finally {
            try { $client.Close() } catch {}
        }
    }
} finally {
    if ($listener) {
        $listener.Stop()
    }
    Write-Host ""
    Write-Host "ScoutRacer server stopped." -ForegroundColor Cyan
}

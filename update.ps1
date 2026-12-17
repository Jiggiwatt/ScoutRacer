# ScoutRacer Self-Updater (Zero-Install Windows PowerShell 5.1)
# Updates ScoutRacer from the public GitHub repository without requiring Git or GitHub login.
# Preserves local data\ (*.csv race results) and config\ (settings.json).

param(
    [string]$RepoOwner = 'Jiggiwatt',
    [string]$RepoName  = 'ScoutRacer',
    [string]$Branch    = 'main'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$GitDir  = Join-Path $RootDir '.git'

function Find-GitExe {
    $cmd = Get-Command git -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { return $cmd.Source }
    $candidates = @(
        "$env:ProgramFiles\Git\cmd\git.exe",
        "$env:ProgramFiles(x86)\Git\cmd\git.exe",
        "$env:LOCALAPPDATA\Programs\Git\cmd\git.exe"
    )
    foreach ($p in $candidates) {
        if (Test-Path $p) { return $p }
    }
    return $null
}

# ------------------------------------------------------------------
# Option 1: If this folder is a Git clone and Git is installed, pull
# ------------------------------------------------------------------
$gitExe = Find-GitExe
if ((Test-Path $GitDir) -and $gitExe) {
    Write-Host "Git repository detected — pulling latest changes from GitHub..." -ForegroundColor Cyan
    & $gitExe -C $RootDir pull --ff-only origin $Branch
    if ($LASTEXITCODE -eq 0) {
        Write-Host ""
        Write-Host "ScoutRacer is up to date!" -ForegroundColor Green
        Write-Host "If ScoutRacer is currently open in your browser, press Ctrl+F5 to reload." -ForegroundColor Yellow
        exit 0
    } else {
        Write-Host ""
        Write-Host "Git pull could not fast-forward cleanly (you may have local edits or no internet)." -ForegroundColor Red
        exit 1
    }
}

# ------------------------------------------------------------------
# Option 2: Zero-install download from public GitHub ZIP archive
# ------------------------------------------------------------------
# Windows 10 PowerShell 5.1 requires explicitly enabling TLS 1.2 for GitHub
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$zipUrl    = "https://github.com/$RepoOwner/$RepoName/archive/refs/heads/$Branch.zip"
$tempBase  = Join-Path $env:TEMP ("ScoutRacer-Update-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$zipPath   = Join-Path $tempBase 'latest.zip'
$extractTo = Join-Path $tempBase 'extracted'

# Top-level folders/files that must NEVER be overwritten on the race PC
$ProtectedTopLevel = @('data', 'config', '.git')

try {
    New-Item -ItemType Directory -Path $tempBase -Force | Out-Null

    Write-Host "Downloading from $zipUrl ..." -ForegroundColor Cyan
    Invoke-WebRequest -Uri $zipUrl -OutFile $zipPath -UseBasicParsing

    Write-Host "Extracting update..." -ForegroundColor Cyan
    Expand-Archive -Path $zipPath -DestinationPath $extractTo -Force

    # GitHub ZIP extracts into a single top folder like ScoutRacer-main\
    $extractedRoot = Get-ChildItem -Path $extractTo -Directory | Select-Object -First 1
    if ($null -eq $extractedRoot) {
        throw "Downloaded archive did not contain the expected folder structure."
    }

    $copiedCount = 0
    $sourceRootFull = $extractedRoot.FullName

    Get-ChildItem -Path $sourceRootFull -Recurse -File | ForEach-Object {
        $relPath = $_.FullName.Substring($sourceRootFull.Length).TrimStart('\', '/')
        $topSegment = ($relPath -split '[\\/]' | Select-Object -First 1).ToLowerInvariant()

        if ($ProtectedTopLevel -contains $topSegment) {
            return
        }

        $destPath = Join-Path $RootDir $relPath
        $destDir  = Split-Path -Parent $destPath
        if (-not (Test-Path $destDir)) {
            New-Item -ItemType Directory -Path $destDir -Force | Out-Null
        }

        Copy-Item -Path $_.FullName -Destination $destPath -Force
        $copiedCount++
    }

    Write-Host ""
    Write-Host "Update complete! ($copiedCount application files updated.)" -ForegroundColor Green
    Write-Host "Your race results (data\) and settings (config\) were NOT changed." -ForegroundColor Green
    Write-Host ""
    Write-Host "Next steps:" -ForegroundColor Yellow
    Write-Host "  - If ScoutRacer is running, close it (Ctrl+C or Q) and start Start-ScoutRacer.bat again."
    Write-Host "  - Press Ctrl+F5 in your browser tab so Edge/Chrome loads the newest files."
} catch {
    Write-Host ""
    Write-Host "Update failed: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host ""
    Write-Host "Common causes:" -ForegroundColor Yellow
    Write-Host "  1. This PC is not connected to the internet."
    Write-Host "  2. The GitHub repository is set to Private (must be Public for login-free updates)."
    Write-Host "  3. A ScoutRacer file is currently locked open — close ScoutRacer and try again."
    exit 1
} finally {
    if (Test-Path $tempBase) {
        Remove-Item -Path $tempBase -Recurse -Force -ErrorAction SilentlyContinue
    }
}

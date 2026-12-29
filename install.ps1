# Thin render-fit installer for Windows. No admin: everything goes into the
# user's app directory (%LOCALAPPDATA%\render-fit, or RENDER_FIT_HOME).
$ErrorActionPreference = "Stop"

# Keep in sync with cli/lib/tools.mjs (TOOL_PINS.node).
$NodeVersion = "26.15.1"
$ManifestUrlDefault = "https://raw.githubusercontent.com/maadeval/render-fit/main/latest.json"
$AppFiles = @(
  "bin", "cli", "scripts", "blender", "web", "skill", "wrappers", "plugins",
  ".claude-plugin", "install.sh", "install.ps1", "AGENTS.md", "package.json",
  "package-lock.json", "requirements.txt", "README.md"
)

function Write-Log([string]$Message) {
  Write-Host "[render-fit] $Message"
}

function Get-UrlText([string]$Url) {
  if ($Url -like "file://*") {
    return Get-Content -LiteralPath ([uri]$Url).LocalPath -Raw
  }
  if ($Url -like "http://*" -or $Url -like "https://*") {
    return (Invoke-WebRequest -Uri $Url -UseBasicParsing).Content
  }
  return Get-Content -LiteralPath $Url -Raw
}

function Get-UrlToFile([string]$Url, [string]$Dest) {
  if ($Url -like "file://*") {
    Copy-Item -LiteralPath ([uri]$Url).LocalPath -Destination $Dest -Force
  } elseif ($Url -like "http://*" -or $Url -like "https://*") {
    Invoke-WebRequest -Uri $Url -OutFile $Dest -UseBasicParsing
  } else {
    Copy-Item -LiteralPath $Url -Destination $Dest -Force
  }
}

function Copy-DirContents([string]$Source, [string]$Dest) {
  New-Item -ItemType Directory -Path $Dest -Force | Out-Null
  Get-ChildItem -LiteralPath $Source -Force | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $Dest -Recurse -Force
  }
}

$exitCode = 0
$tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("render-fit-install-" + [Guid]::NewGuid().ToString("N"))

try {
  New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

  if ($env:RENDER_FIT_HOME) {
    $appDir = $env:RENDER_FIT_HOME
  } else {
    $localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME "AppData\Local" }
    $appDir = Join-Path $localAppData "render-fit"
  }
  $appDir = [System.IO.Path]::GetFullPath($appDir)

  $scriptDir = $null
  if ($PSScriptRoot) {
    $scriptDir = $PSScriptRoot
  } elseif ($MyInvocation.MyCommand.Path) {
    $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
  }
  $isLocal = $false
  if ($scriptDir -and (Test-Path (Join-Path $scriptDir "package.json")) -and (Test-Path (Join-Path $scriptDir "cli/lib/tools.mjs"))) {
    $isLocal = $true
  }

  $nodeExe = $null
  $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
  if ($nodeCommand) {
    $nodeExe = $nodeCommand.Source
  }

  if (-not $nodeExe) {
    $osArch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
    $nodeArch = if ($osArch -eq [System.Runtime.InteropServices.Architecture]::Arm64) { "arm64" } else { "x64" }
    $nodeSha = if ($nodeArch -eq "arm64") {
      "41319cc1ed09ff2ec785fcc23343867d03e9479c5ebed3546a7fa50fb220729a"
    } else {
      "d2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e"
    }
    $archiveName = "node-v$NodeVersion-win-$nodeArch.zip"
    $nodeUrl = "https://nodejs.org/dist/v$NodeVersion/$archiveName"
    $nodeArchive = Join-Path $tempDir $archiveName
    Write-Log "downloading portable Node $NodeVersion (win32-$nodeArch)"
    Get-UrlToFile $nodeUrl $nodeArchive
    $actualSha = (Get-FileHash -LiteralPath $nodeArchive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualSha -ne $nodeSha) {
      throw "Node download sha256 mismatch (expected $nodeSha, got $actualSha)"
    }
    $nodeExtract = Join-Path $tempDir "node-extract"
    Expand-Archive -LiteralPath $nodeArchive -DestinationPath $nodeExtract -Force
    $nodeRoot = Join-Path $nodeExtract "node-v$NodeVersion-win-$nodeArch"
    $toolsDir = Join-Path $appDir "tools"
    $nodeTarget = Join-Path $toolsDir "node"
    New-Item -ItemType Directory -Path $toolsDir -Force | Out-Null
    if (Test-Path -LiteralPath $nodeTarget) {
      Remove-Item -LiteralPath $nodeTarget -Recurse -Force
    }
    Copy-DirContents $nodeRoot $nodeTarget
    $nodeExe = Join-Path $nodeTarget "node.exe"
    if (-not (Test-Path -LiteralPath $nodeExe)) {
      throw "portable Node archive did not contain node.exe"
    }
    $env:Path = "$nodeTarget;$env:Path"
  }

  $appSrc = $null
  if ($isLocal) {
    $appSrc = [System.IO.Path]::GetFullPath($scriptDir)
    Write-Log "installing from local checkout $appSrc"
  } else {
    $manifestUrl = if ($env:RENDER_FIT_MANIFEST_URL) { $env:RENDER_FIT_MANIFEST_URL } else { $ManifestUrlDefault }
    if ($manifestUrl -notmatch "^(https?|file)://") {
      $resolvedManifest = (Resolve-Path -LiteralPath $manifestUrl).Path
      $manifestUrl = ([uri]$resolvedManifest).AbsoluteUri
    }
    $manifestText = Get-UrlText $manifestUrl
    $manifest = $manifestText | ConvertFrom-Json
    if (-not $manifest.tarball) {
      throw "manifest has no tarball"
    }
    $expectedSha = ([string]$manifest.sha256).ToLowerInvariant()
    if (-not $expectedSha) {
      throw "manifest has no sha256"
    }
    $tarballUrl = ([uri]::new([uri]$manifestUrl, [string]$manifest.tarball)).AbsoluteUri
    $tarballFile = Join-Path $tempDir "render-fit.tar.gz"
    Write-Log "downloading render-fit from $tarballUrl"
    Get-UrlToFile $tarballUrl $tarballFile
    $actualTarballSha = (Get-FileHash -LiteralPath $tarballFile -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualTarballSha -ne $expectedSha) {
      throw "render-fit download sha256 mismatch (expected $expectedSha, got $actualTarballSha)"
    }
    $extractDir = Join-Path $tempDir "app-extract"
    New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
    & tar -xzf $tarballFile -C $extractDir
    if ($LASTEXITCODE -ne 0) {
      throw "could not extract render-fit archive"
    }
    if (Test-Path (Join-Path $extractDir "package.json")) {
      $appSrc = $extractDir
    } else {
      $candidate = Get-ChildItem -LiteralPath $extractDir -Directory |
        Where-Object { Test-Path (Join-Path $_.FullName "package.json") } |
        Select-Object -First 1
      if (-not $candidate) {
        throw "downloaded render-fit archive did not contain package.json"
      }
      $appSrc = $candidate.FullName
    }
  }

  New-Item -ItemType Directory -Path $appDir -Force | Out-Null
  if ($appSrc -ne $appDir) {
    foreach ($item in $AppFiles) {
      $src = Join-Path $appSrc $item
      $dst = Join-Path $appDir $item
      if (Test-Path -LiteralPath $src -PathType Container) {
        Copy-DirContents $src $dst
      } elseif (Test-Path -LiteralPath $src -PathType Leaf) {
        New-Item -ItemType Directory -Path (Split-Path -Parent $dst) -Force | Out-Null
        Copy-Item -LiteralPath $src -Destination $dst -Force
      }
    }
  }
  $entry = Join-Path $appDir "bin/render-fit.mjs"
  if (-not (Test-Path -LiteralPath $entry)) {
    throw "app files do not include bin/render-fit.mjs"
  }

  $launcher = Join-Path $appDir "render-fit.cmd"
  $launcherContent = @"
@echo off
setlocal
set "APP_DIR=%~dp0"
set "RENDER_FIT_HOME=%APP_DIR%"
if exist "%APP_DIR%tools\node\node.exe" (
  "%APP_DIR%tools\node\node.exe" "%APP_DIR%bin\render-fit.mjs" %*
) else (
  "$nodeExe" "%APP_DIR%bin\render-fit.mjs" %*
)
exit /b %ERRORLEVEL%
"@
  Set-Content -LiteralPath $launcher -Value $launcherContent -Encoding ASCII

  $nodeDir = Split-Path -Parent $nodeExe
  $env:Path = "$nodeDir;$env:Path"
  $env:RENDER_FIT_HOME = $appDir
  Write-Log "running doctor --install"
  & $nodeExe $entry doctor --install
  if ($LASTEXITCODE -ne 0) {
    $exitCode = $LASTEXITCODE
    throw "doctor --install failed with exit code $LASTEXITCODE"
  }
  Write-Log "installed render-fit in $appDir (launcher: $launcher)"
} catch {
  Write-Host "[render-fit] $($_.Exception.Message)"
  if ($exitCode -eq 0) {
    $exitCode = 1
  }
} finally {
  if (Test-Path -LiteralPath $tempDir) {
    Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

exit $exitCode

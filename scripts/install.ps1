# Y7NT 便携版一键安装脚本（Windows PowerShell 5.1+）
# 严格校验 SHA-256（失败关闭），零二进制补丁。
param(
  [string]$Version = "latest",
  [string]$Mirror = "direct",
  [string]$InstallDir = "",
  [string]$Profile = "",
  [string]$QqDir = "",
  [switch]$SkipSetup
)

$ErrorActionPreference = "Stop"

# 兼容 PowerShell 5.1 TLS 1.2
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
  # 忽略不支持的运行时
}

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
  if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    throw "未设置 LOCALAPPDATA，请通过 -InstallDir 指定安装目录。"
  }
  $InstallDir = Join-Path $env:LOCALAPPDATA "Y7NT"
}

$Repo = "psenY/Y7NT"
$MirrorPresets = @{
  "direct"      = ""
  "gh-proxy"    = "https://gh-proxy.com/"
  "ghfast"      = "https://ghfast.top/"
  "ghproxy-net" = "https://ghproxy.net/"
}
$MirrorOrder = @("direct", "gh-proxy", "ghfast", "ghproxy-net")

function Resolve-MirrorPrefix([string]$RawMirror) {
  $trimmed = ""
  if ($null -ne $RawMirror) {
    $trimmed = $RawMirror.Trim()
  }
  if ($trimmed -eq "") {
    return ""
  }
  $lower = $trimmed.ToLowerInvariant()
  if ($MirrorPresets.ContainsKey($lower)) {
    return $MirrorPresets[$lower]
  }
  if (-not ($trimmed.StartsWith("https://") -or $trimmed.StartsWith("http://127.0.0.1") -or $trimmed.StartsWith("http://localhost"))) {
    throw "不支持或不安全的镜像前缀：$trimmed（仅支持预设名称或 https:// URL）。"
  }
  if (-not $trimmed.EndsWith("/")) {
    return "$trimmed/"
  }
  return $trimmed
}

function Get-MirrorCandidates([string]$Primary) {
  $list = New-Object System.Collections.Generic.List[string]
  $primaryPrefix = Resolve-MirrorPrefix $Primary
  $list.Add($primaryPrefix)
  foreach ($key in $MirrorOrder) {
    $candidate = $MirrorPresets[$key]
    if (-not $list.Contains($candidate)) {
      $list.Add($candidate)
    }
  }
  return $list
}

function Apply-Mirror([string]$Url, [string]$Prefix) {
  if ([string]::IsNullOrEmpty($Prefix)) {
    return $Url
  }
  return "$Prefix$Url"
}

function Invoke-DownloadWithFallback([string]$Url, [string]$OutFile, [string[]]$Candidates) {
  $lastError = $null
  foreach ($prefix in $Candidates) {
    $targetUrl = Apply-Mirror $Url $prefix
    $label = if ([string]::IsNullOrEmpty($prefix)) { "direct" } else { $prefix }
    try {
      Write-Host "[Y7NT] 正在下载 ($label): $targetUrl"
      Invoke-WebRequest -Uri $targetUrl -OutFile $OutFile -UseBasicParsing -TimeoutSec 60
      return $label
    } catch {
      $lastError = $_
      Write-Warning "[Y7NT] 下载失败 ($label): $($_.Exception.Message)"
    }
  }
  throw "所有镜像均下载失败：$Url。最后错误：$($lastError.Exception.Message)"
}

function Get-ReleaseTag([string]$RequestedVersion) {
  if ($RequestedVersion -ne "latest" -and -not [string]::IsNullOrWhiteSpace($RequestedVersion)) {
    if ($RequestedVersion.StartsWith("v")) {
      return $RequestedVersion
    }
    return "v$RequestedVersion"
  }
  $apiUrl = "https://api.github.com/repos/$Repo/releases/latest"
  Write-Host "[Y7NT] 正在查询官方仓库最新版本..."
  $resp = Invoke-RestMethod -Uri $apiUrl -UseBasicParsing -TimeoutSec 30 -Headers @{ "User-Agent" = "Y7NT-Installer" }
  if (-not $resp -or [string]::IsNullOrWhiteSpace($resp.tag_name)) {
    throw "无法从 GitHub API 获取最新 Release 标签。"
  }
  return [string]$resp.tag_name
}

# 检查 Node.js >= 22
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  throw "未检测到 Node.js。请先安装 Node.js >= 22.0.0 后重试。"
}
$nodeVerRaw = (& node -v).Trim().TrimStart("v")
$nodeMajor = 0
if (-not [int]::TryParse(($nodeVerRaw.Split(".")[0]), [ref]$nodeMajor) -or $nodeMajor -lt 22) {
  throw "当前 Node.js 版本为 v$nodeVerRaw，Y7NT 需要 Node.js >= 22.0.0。"
}

$tag = Get-ReleaseTag $Version
$zipName = "y7nt-$tag-portable.zip"
$baseReleaseUrl = "https://github.com/$Repo/releases/download/$tag"
$zipUrl = "$baseReleaseUrl/$zipName"
$checksumsUrl = "$baseReleaseUrl/checksums.txt"

$candidates = Get-MirrorCandidates $Mirror
$tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("y7nt-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

try {
  $zipPath = Join-Path $tempDir $zipName
  $checksumsPath = Join-Path $tempDir "checksums.txt"

  Invoke-DownloadWithFallback -Url $checksumsUrl -OutFile $checksumsPath -Candidates $candidates | Out-Null
  Invoke-DownloadWithFallback -Url $zipUrl -OutFile $zipPath -Candidates $candidates | Out-Null

  # 严格 SHA-256 校验（失败关闭，绝不跳过或回退）
  $expectedHash = ""
  foreach ($line in (Get-Content -Path $checksumsPath -Encoding UTF8)) {
    $trimmed = $line.Trim()
    if ([string]::IsNullOrWhiteSpace($trimmed)) { continue }
    if ($trimmed -match '^([a-fA-F0-9]{64})\s+\*?(.+)$') {
      $filePart = $Matches[2].Trim()
      if ($filePart -eq $zipName) {
        $expectedHash = $Matches[1].ToLowerInvariant()
        break
      }
    }
  }
  if ([string]::IsNullOrWhiteSpace($expectedHash)) {
    throw "checksums.txt 中未找到 $zipName 的有效 SHA-256 摘要，已中止安装（失败关闭）。"
  }

  $actualHash = (Get-FileHash -Path $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -ne $expectedHash) {
    throw "SHA-256 校验失败！预期：$expectedHash，实际：$actualHash。已中止安装（失败关闭）。"
  }
  Write-Host "[Y7NT] SHA-256 校验通过：$actualHash"

  $extractTemp = Join-Path $tempDir "extract"
  Expand-Archive -Path $zipPath -DestinationPath $extractTemp -Force

  $innerDir = Join-Path $extractTemp "y7nt-$tag-portable"
  if (-not (Test-Path $innerDir)) {
    $dirs = Get-ChildItem -Path $extractTemp -Directory
    if ($dirs.Count -eq 1) {
      $innerDir = $dirs[0].FullName
    } else {
      throw "解压后的便携包目录结构异常。"
    }
  }

  if (Test-Path $InstallDir) {
    Remove-Item -Path $InstallDir -Recurse -Force
  }
  $parentDir = Split-Path -Parent $InstallDir
  if ($parentDir -and -not (Test-Path $parentDir)) {
    New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
  }
  Move-Item -Path $innerDir -Destination $InstallDir

  Write-Host "[Y7NT] 已安装 $tag 到：$InstallDir"
  Write-Host "[Y7NT] 可将 $(Join-Path $InstallDir 'bin') 加入用户 PATH 以便全局调用 y7nt。"

  if (-not $SkipSetup) {
    $cliEntry = Join-Path $InstallDir "node_modules\@y7nt\cli\dist\index.cjs"
    $setupArgs = @($cliEntry, "setup")
    if (-not [string]::IsNullOrWhiteSpace($Profile)) {
      $setupArgs += "--profile"
      $setupArgs += $Profile
    }
    if (-not [string]::IsNullOrWhiteSpace($QqDir)) {
      $setupArgs += "--qq-dir"
      $setupArgs += $QqDir
    }
    Write-Host "[Y7NT] 正在运行初始化向导：y7nt setup"
    & node @setupArgs
    if ($LASTEXITCODE -ne 0) {
      Write-Warning "[Y7NT] y7nt setup 返回退出码 $LASTEXITCODE，请查看上述提示并手动执行。"
    }
  }
} finally {
  if (Test-Path $tempDir) {
    Remove-Item -Path $tempDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

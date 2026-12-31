#!/bin/sh
# Y7NT 便携版一键安装脚本（POSIX sh / bash）
# 严格校验 SHA-256（失败关闭），零二进制补丁。
set -eu

REPO="psenY/Y7NT"
VERSION="latest"
MIRROR="direct"
INSTALL_DIR="${HOME}/.local/share/y7nt"
PROFILE=""
QQ_DIR=""
SKIP_SETUP=0

usage() {
  cat <<'EOF'
用法: install.sh [选项]

选项:
  --version <ver>       指定版本（默认 latest，例如 1.1.0 或 v1.1.0）
  --mirror <preset|url> 下载镜像（direct|gh-proxy|ghfast|ghproxy-net 或 https:// 前缀）
  --install-dir <dir>   安装目录（默认 ~/.local/share/y7nt）
  --profile <dir>       传递给 y7nt setup 的配置目录
  --qq-dir <dir>        传递给 y7nt setup 的 QQNT 安装目录
  --skip-setup          仅解压安装，不自动运行 y7nt setup
  -h, --help            显示帮助
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --version=*) VERSION="${1#*=}"; shift ;;
    --mirror) MIRROR="$2"; shift 2 ;;
    --mirror=*) MIRROR="${1#*=}"; shift ;;
    --install-dir) INSTALL_DIR="$2"; shift 2 ;;
    --install-dir=*) INSTALL_DIR="${1#*=}"; shift ;;
    --profile) PROFILE="$2"; shift 2 ;;
    --profile=*) PROFILE="${1#*=}"; shift ;;
    --qq-dir) QQ_DIR="$2"; shift 2 ;;
    --qq-dir=*) QQ_DIR="${1#*=}"; shift ;;
    --skip-setup) SKIP_SETUP=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[Y7NT] 未知参数: $1" >&2; usage >&2; exit 1 ;;
  esac
done

# 检查 Node.js >= 22
if ! command -v node >/dev/null 2>&1; then
  echo "[Y7NT] 错误：未检测到 Node.js，请先安装 Node.js >= 22.0.0。" >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "${NODE_MAJOR}" -lt 22 ]; then
  echo "[Y7NT] 错误：需要 Node.js >= 22.0.0（当前主版本 ${NODE_MAJOR}）。" >&2
  exit 1
fi

# 选择下载工具
DOWNLOADER=""
if command -v curl >/dev/null 2>&1; then
  DOWNLOADER="curl"
elif command -v wget >/dev/null 2>&1; then
  DOWNLOADER="wget"
else
  echo "[Y7NT] 错误：未找到 curl 或 wget。" >&2
  exit 1
fi

# 选择 SHA-256 工具
compute_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print tolower($1)}'
  else
    echo "[Y7NT] 错误：未找到 sha256sum 或 shasum，无法执行严格校验。" >&2
    return 1
  fi
}

resolve_mirror_prefix() {
  case "$1" in
    ""|direct) printf '%s' "" ;;
    gh-proxy) printf '%s' "https://gh-proxy.com/" ;;
    ghfast) printf '%s' "https://ghfast.top/" ;;
    ghproxy-net) printf '%s' "https://ghproxy.net/" ;;
    https://*|http://127.0.0.1*|http://localhost*)
      case "$1" in
        */) printf '%s' "$1" ;;
        *) printf '%s/' "$1" ;;
      esac
      ;;
    *)
      echo "[Y7NT] 错误：不支持或不安全的镜像前缀：$1" >&2
      return 1
      ;;
  esac
}

fetch_url() {
  _url="$1"
  _out="$2"
  if [ "$DOWNLOADER" = "curl" ]; then
    curl -fsSL --connect-timeout 15 --max-time 120 -o "$_out" "$_url"
  else
    wget -qO "$_out" --timeout=120 "$_url"
  fi
}

download_with_fallback() {
  _url="$1"
  _out="$2"
  _primary="$(resolve_mirror_prefix "$MIRROR")"
  for _prefix in "$_primary" "" "https://gh-proxy.com/" "https://ghfast.top/" "https://ghproxy.net/"; do
    _target="${_prefix}${_url}"
    _label="${_prefix:-direct}"
    echo "[Y7NT] 正在下载 (${_label}): ${_target}"
    if fetch_url "$_target" "$_out"; then
      return 0
    fi
    echo "[Y7NT] 下载失败 (${_label})，尝试下一个镜像..." >&2
  done
  echo "[Y7NT] 错误：所有镜像均下载失败：${_url}" >&2
  return 1
}

# 解析目标版本标签
if [ "$VERSION" = "latest" ] || [ -z "$VERSION" ]; then
  API_URL="https://api.github.com/repos/${REPO}/releases/latest"
  echo "[Y7NT] 正在查询官方仓库最新版本..."
  if [ "$DOWNLOADER" = "curl" ]; then
    API_JSON="$(curl -fsSL -H 'User-Agent: Y7NT-Installer' "$API_URL")"
  else
    API_JSON="$(wget -qO- --header='User-Agent: Y7NT-Installer' "$API_URL")"
  fi
  TAG="$(printf '%s' "$API_JSON" | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(d.tag_name || "");')"
  if [ -z "$TAG" ]; then
    echo "[Y7NT] 错误：无法解析最新 Release 标签。" >&2
    exit 1
  fi
else
  case "$VERSION" in
    v*) TAG="$VERSION" ;;
    *) TAG="v${VERSION}" ;;
  esac
fi

ARCHIVE_NAME="y7nt-${TAG}-portable.tar.gz"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
ARCHIVE_URL="${BASE_URL}/${ARCHIVE_NAME}"
CHECKSUMS_URL="${BASE_URL}/checksums.txt"

TEMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/y7nt-install.XXXXXX")"
cleanup() {
  rm -rf "$TEMP_DIR"
}
trap cleanup EXIT INT TERM

ARCHIVE_PATH="${TEMP_DIR}/${ARCHIVE_NAME}"
CHECKSUMS_PATH="${TEMP_DIR}/checksums.txt"

download_with_fallback "$CHECKSUMS_URL" "$CHECKSUMS_PATH"
download_with_fallback "$ARCHIVE_URL" "$ARCHIVE_PATH"

# 严格 SHA-256 校验（失败关闭，绝不跳过或回退）
EXPECTED_HASH="$(awk -v name="$ARCHIVE_NAME" '
  {
    h = tolower($1);
    f = $2;
    sub(/^\*/, "", f);
    if (f == name && h ~ /^[a-f0-9]{64}$/) { print h; exit }
  }
' "$CHECKSUMS_PATH")"

if [ -z "$EXPECTED_HASH" ]; then
  echo "[Y7NT] 错误：checksums.txt 中未找到 ${ARCHIVE_NAME} 的有效 SHA-256 摘要（失败关闭）。" >&2
  exit 1
fi

ACTUAL_HASH="$(compute_sha256 "$ARCHIVE_PATH")"
if [ "$ACTUAL_HASH" != "$EXPECTED_HASH" ]; then
  echo "[Y7NT] 错误：SHA-256 校验失败！预期：${EXPECTED_HASH}，实际：${ACTUAL_HASH}（失败关闭）。" >&2
  exit 1
fi
echo "[Y7NT] SHA-256 校验通过：${ACTUAL_HASH}"

EXTRACT_DIR="${TEMP_DIR}/extract"
mkdir -p "$EXTRACT_DIR"
tar -xzf "$ARCHIVE_PATH" -C "$EXTRACT_DIR"

INNER_DIR="${EXTRACT_DIR}/y7nt-${TAG}-portable"
if [ ! -d "$INNER_DIR" ]; then
  echo "[Y7NT] 错误：解压后的便携包目录结构异常。" >&2
  exit 1
fi

rm -rf "$INSTALL_DIR"
mkdir -p "$(dirname "$INSTALL_DIR")"
mv "$INNER_DIR" "$INSTALL_DIR"
chmod +x "${INSTALL_DIR}/bin/y7nt" 2>/dev/null || true

echo "[Y7NT] 已安装 ${TAG} 到：${INSTALL_DIR}"
echo "[Y7NT] 可将 ${INSTALL_DIR}/bin 加入 PATH 以便全局调用 y7nt。"

if [ "$SKIP_SETUP" -eq 0 ]; then
  CLI_ENTRY="${INSTALL_DIR}/node_modules/@y7nt/cli/dist/index.cjs"
  set -- "$CLI_ENTRY" "setup"
  if [ -n "$PROFILE" ]; then
    set -- "$@" "--profile" "$PROFILE"
  fi
  if [ -n "$QQ_DIR" ]; then
    set -- "$@" "--qq-dir" "$QQ_DIR"
  fi
  echo "[Y7NT] 正在运行初始化向导：y7nt setup"
  node "$@" || echo "[Y7NT] 警告：y7nt setup 返回非零退出码，请检查上述提示。" >&2
fi

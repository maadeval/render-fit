#!/bin/sh
# Thin render-fit installer for macOS/Linux. No sudo: everything goes into the
# user's app directory (~/.local/render-fit by default, or RENDER_FIT_HOME).
set -eu

# Keep in sync with cli/lib/tools.mjs (TOOL_PINS.node).
NODE_VERSION=26.15.1
MANIFEST_URL_DEFAULT="https://raw.githubusercontent.com/maadeval/render-fit/main/latest.json"
APP_FILES="bin cli scripts blender web skill wrappers plugins .claude-plugin install.sh install.ps1 AGENTS.md package.json package-lock.json requirements.txt README.md"

log() {
  printf '[render-fit] %s\n' "$*" >&2
}

fail() {
  log "$*"
  exit 1
}

download_to_file() {
  url="$1"
  dest="$2"
  case "$url" in
    file://*)
      cp "${url#file://}" "$dest"
      ;;
    file:*)
      cp "${url#file:}" "$dest"
      ;;
    http://*|https://*)
      if command -v curl >/dev/null 2>&1; then
        curl -fsSL "$url" -o "$dest"
      elif command -v wget >/dev/null 2>&1; then
        wget -qO "$dest" "$url"
      else
        fail "curl or wget is required to download $url"
      fi
      ;;
    *)
      cp "$url" "$dest"
      ;;
  esac
}

fetch_text() {
  url="$1"
  case "$url" in
    file://*)
      cat "${url#file://}"
      ;;
    file:*)
      cat "${url#file:}"
      ;;
    http://*|https://*)
      if command -v curl >/dev/null 2>&1; then
        curl -fsSL "$url"
      elif command -v wget >/dev/null 2>&1; then
        wget -qO- "$url"
      else
        fail "curl or wget is required to download $url"
      fi
      ;;
    *)
      cat "$url"
      ;;
  esac
}

file_sha256() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$1" | awk '{print $NF}'
  else
    fail "no sha256 tool found (need shasum, sha256sum or openssl)"
  fi
}

if [ -n "${RENDER_FIT_HOME:-}" ]; then
  APP_DIR="$RENDER_FIT_HOME"
else
  APP_DIR="$HOME/.local/render-fit"
fi
case "$APP_DIR" in
  /*) ;;
  *) APP_DIR="$(pwd)/$APP_DIR" ;;
esac

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/render-fit-install.XXXXXX")"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT HUP INT TERM

SCRIPT_DIR=""
if [ -n "${0:-}" ] && [ -f "$0" ]; then
  SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
fi
IS_LOCAL=0
if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/package.json" ] && [ -f "$SCRIPT_DIR/cli/lib/tools.mjs" ]; then
  IS_LOCAL=1
fi

resolve_node_asset() {
  os_name=""
  arch_name=""
  case "$(uname -s)" in
    Darwin) os_name=darwin ;;
    Linux) os_name=linux ;;
    *) fail "unsupported operating system: $(uname -s)" ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) arch_name=arm64 ;;
    x86_64|amd64) arch_name=x64 ;;
    *) fail "unsupported architecture: $(uname -m)" ;;
  esac
  printf '%s-%s' "$os_name" "$arch_name"
}

node_sha256_for() {
  case "$1" in
    darwin-arm64) printf '%s' '61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515' ;;
    darwin-x64) printf '%s' 'e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32' ;;
    linux-arm64) printf '%s' '445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5' ;;
    linux-x64) printf '%s' '1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd' ;;
    *) printf '' ;;
  esac
}

install_portable_node() {
  platform_arch="$(resolve_node_asset)" || exit 1
  archive_name="node-v${NODE_VERSION}-${platform_arch}.tar.gz"
  url="https://nodejs.org/dist/v${NODE_VERSION}/${archive_name}"
  archive="$TMP_DIR/$archive_name"
  expected="$(node_sha256_for "$platform_arch")"
  [ -n "$expected" ] || fail "no pinned Node checksum for $platform_arch"
  log "downloading portable Node ${NODE_VERSION} (${platform_arch})"
  download_to_file "$url" "$archive"
  actual="$(file_sha256 "$archive")"
  [ "$actual" = "$expected" ] || fail "Node download sha256 mismatch (expected $expected, got $actual)"
  mkdir -p "$TMP_DIR/node-extract"
  tar -xzf "$archive" -C "$TMP_DIR/node-extract" || fail "could not extract Node archive"
  src="$TMP_DIR/node-extract/node-v${NODE_VERSION}-${platform_arch}"
  [ -x "$src/bin/node" ] || fail "portable Node archive did not contain bin/node"
  mkdir -p "$APP_DIR/tools"
  staging="$APP_DIR/tools/.node-staging.$$"
  rm -rf "$staging"
  mkdir -p "$staging"
  cp -R "$src/." "$staging/"
  if [ -e "$APP_DIR/tools/node" ]; then
    backup="$APP_DIR/tools/.node-backup.$$"
    rm -rf "$backup"
    mv "$APP_DIR/tools/node" "$backup"
    mv "$staging" "$APP_DIR/tools/node"
    rm -rf "$backup"
  else
    mv "$staging" "$APP_DIR/tools/node"
  fi
  PATH="$APP_DIR/tools/node/bin:$PATH"
  export PATH
  NODE_BIN="$APP_DIR/tools/node/bin/node"
}

NODE_BIN=""
if command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
fi
if [ -z "$NODE_BIN" ]; then
  install_portable_node
fi

APP_SRC=""
if [ "$IS_LOCAL" -eq 1 ]; then
  APP_SRC="$SCRIPT_DIR"
  log "installing from local checkout $APP_SRC"
else
  MANIFEST_URL="${RENDER_FIT_MANIFEST_URL:-$MANIFEST_URL_DEFAULT}"
  case "$MANIFEST_URL" in
    http://*|https://*|file://*) MANIFEST_BASE="$MANIFEST_URL" ;;
    *) MANIFEST_BASE="file://$(CDPATH= cd -- "$(dirname -- "$MANIFEST_URL")" && pwd)/$(basename -- "$MANIFEST_URL")" ;;
  esac
  MANIFEST_JSON="$(fetch_text "$MANIFEST_BASE")" || fail "failed to read manifest $MANIFEST_URL"
  TARBALL_URL="$(printf '%s' "$MANIFEST_JSON" | "$NODE_BIN" -e '
    let input = "";
    process.stdin.on("data", (chunk) => { input += chunk; });
    process.stdin.on("end", () => {
      try {
        const manifest = JSON.parse(input);
        if (!manifest.tarball) throw new Error("manifest has no tarball");
        console.log(new URL(manifest.tarball, process.argv[1]).href);
      } catch (error) {
        console.error(error.message);
        process.exit(1);
      }
    });
  ' "$MANIFEST_BASE")" || fail "failed to parse manifest $MANIFEST_URL"
  EXPECTED_SHA="$(printf '%s' "$MANIFEST_JSON" | "$NODE_BIN" -e '
    let input = "";
    process.stdin.on("data", (chunk) => { input += chunk; });
    process.stdin.on("end", () => {
      try {
        const manifest = JSON.parse(input);
        process.stdout.write(String(manifest.sha256 || "").toLowerCase());
      } catch (error) {
        console.error(error.message);
        process.exit(1);
      }
    });
  ')" || fail "failed to read manifest sha256"
  [ -n "$EXPECTED_SHA" ] || fail "manifest has no sha256"
  TARBALL_FILE="$TMP_DIR/render-fit.tar.gz"
  log "downloading render-fit from $TARBALL_URL"
  download_to_file "$TARBALL_URL" "$TARBALL_FILE"
  ACTUAL_SHA="$(file_sha256 "$TARBALL_FILE")"
  [ "$ACTUAL_SHA" = "$EXPECTED_SHA" ] || fail "render-fit download sha256 mismatch (expected $EXPECTED_SHA, got $ACTUAL_SHA)"
  mkdir -p "$TMP_DIR/app-extract"
  tar -xzf "$TARBALL_FILE" -C "$TMP_DIR/app-extract" || fail "could not extract render-fit archive"
  if [ -f "$TMP_DIR/app-extract/package.json" ]; then
    APP_SRC="$TMP_DIR/app-extract"
  else
    for candidate in "$TMP_DIR/app-extract"/*; do
      if [ -f "$candidate/package.json" ]; then
        APP_SRC="$candidate"
        break
      fi
    done
  fi
  [ -n "$APP_SRC" ] || fail "downloaded render-fit archive did not contain package.json"
fi

mkdir -p "$APP_DIR"
copy_item() {
  rel="$1"
  src="$APP_SRC/$rel"
  dst="$APP_DIR/$rel"
  if [ -d "$src" ]; then
    mkdir -p "$dst"
    cp -R "$src/." "$dst/"
  elif [ -f "$src" ]; then
    mkdir -p "$(dirname -- "$dst")"
    cp "$src" "$dst"
  fi
}
if [ "$APP_SRC" != "$APP_DIR" ]; then
  for item in $APP_FILES; do
    copy_item "$item"
  done
fi
[ -f "$APP_DIR/bin/render-fit.mjs" ] || fail "app files do not include bin/render-fit.mjs"

ESCAPED_APP_DIR="$(printf '%s' "$APP_DIR" | sed "s/'/'\\\\''/g")"
cat > "$APP_DIR/render-fit" <<EOF
#!/bin/sh
APP_DIR='$ESCAPED_APP_DIR'
export RENDER_FIT_HOME="\$APP_DIR"
if [ -x "\$APP_DIR/tools/node/bin/node" ]; then
  NODE_BIN="\$APP_DIR/tools/node/bin/node"
elif [ -x "\$APP_DIR/tools/node/node.exe" ]; then
  NODE_BIN="\$APP_DIR/tools/node/node.exe"
else
  NODE_BIN="\$(command -v node 2>/dev/null || true)"
fi
if [ -z "\$NODE_BIN" ]; then
  echo "[render-fit] Node not found; re-run the installer" >&2
  exit 1
fi
exec "\$NODE_BIN" "\$APP_DIR/bin/render-fit.mjs" "\$@"
EOF
chmod +x "$APP_DIR/render-fit"

NODE_DIR="$(dirname "$NODE_BIN")"
PATH="$NODE_DIR:$PATH"
export PATH
log "running doctor --install"
"$NODE_BIN" "$APP_DIR/bin/render-fit.mjs" doctor --install
log "installed render-fit in $APP_DIR (launcher: $APP_DIR/render-fit)"

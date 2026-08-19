#!/bin/bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/dsh-gpt-compat-install.XXXXXX")"
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

ROOT="$TMP/dsh"
DSH_HOME="$TMP/home"
PACKAGES="$ROOT/node_modules/@deepseek-ai"
mkdir -p "$TMP/bash" "$TMP/fs" "$PACKAGES" "$ROOT/lib" "$TMP/bin"

npm pack @deepseek-ai/dsh-tool-bash@0.1.0-rc.8 --pack-destination "$TMP/bash" >/dev/null 2>&1
npm pack @deepseek-ai/dsh-tool-fs@0.1.0-rc.8 --pack-destination "$TMP/fs" >/dev/null 2>&1
tar -xzf "$TMP/bash"/*.tgz -C "$TMP/bash"
tar -xzf "$TMP/fs"/*.tgz -C "$TMP/fs"
cp -R "$TMP/bash/package" "$PACKAGES/dsh-tool-bash"
cp -R "$TMP/fs/package" "$PACKAGES/dsh-tool-fs"
printf '{"name":"@deepseek-ai/dsh","version":"0.1.0-rc.8"}\n' > "$ROOT/package.json"
printf '#!/usr/bin/env node\n' > "$ROOT/lib/bin.js"
ln -s "$ROOT/lib/bin.js" "$TMP/bin/dsh"

BASH_TARGET="$PACKAGES/dsh-tool-bash/lib/index.js"
FS_TARGET="$PACKAGES/dsh-tool-fs/lib/index.js"
BASH_BEFORE="$(shasum -a 256 "$BASH_TARGET" | awk '{print $1}')"
FS_BEFORE="$(shasum -a 256 "$FS_TARGET" | awk '{print $1}')"

"$REPO_DIR/install.sh" "$DSH_HOME" "$TMP/bin/dsh" >/dev/null
"$DSH_HOME/plugins/dsh-gpt-compat/install.sh" "$DSH_HOME" "$TMP/bin/dsh" >/dev/null
test -f "$DSH_HOME/state/dsh-gpt-compat.json"
test -f "$DSH_HOME/plugins/dsh-gpt-compat/install.json"
grep -q 'const isSameLevel = standingPolicy' "$BASH_TARGET"
grep -q 'args.sandbox_permissions === standingPolicy.mode) return standingPolicy' "$FS_TARGET"

env -u DSH_HOME -u DSH_BIN node "$DSH_HOME/plugins/dsh-gpt-compat/uninstall.mjs" >/dev/null
test ! -e "$DSH_HOME/plugins/dsh-gpt-compat"
test "$BASH_BEFORE" = "$(shasum -a 256 "$BASH_TARGET" | awk '{print $1}')"
test "$FS_BEFORE" = "$(shasum -a 256 "$FS_TARGET" | awk '{print $1}')"

echo "install lifecycle: OK"

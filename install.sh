#!/bin/bash
# 将 dsh-gpt-compat 安装到任意 DSH_HOME，并立即应用补丁。
# 本脚本绝不启动、停止或重启 DSH。
set -euo pipefail

DSH_HOME="${1:-${DSH_HOME:-$HOME/.dsh}}"
DSH_BIN="${2:-${DSH_BIN:-$(command -v dsh || true)}}"
SRC_DIR="$(cd "$(dirname "$0")" && pwd -P)"

if [ -z "$DSH_BIN" ] || [ ! -e "$DSH_BIN" ]; then
  echo "错误：找不到 dsh。请传入 DSH 可执行文件路径：./install.sh <DSH_HOME> <DSH_BIN>" >&2
  exit 2
fi

DSH_BIN="$(cd "$(dirname "$DSH_BIN")" && pwd -P)/$(basename "$DSH_BIN")"
mkdir -p "$DSH_HOME"
DSH_HOME="$(cd "$DSH_HOME" && pwd -P)"
DEST_DIR="$DSH_HOME/plugins/dsh-gpt-compat"
mkdir -p "$DEST_DIR"
DEST_DIR="$(cd "$DEST_DIR" && pwd -P)"

if [ "$SRC_DIR" != "$DEST_DIR" ]; then
  cp "$SRC_DIR/package.json" "$SRC_DIR/cli.mjs" "$SRC_DIR/install.sh" \
    "$SRC_DIR/install.ps1" "$SRC_DIR/uninstall.mjs" "$SRC_DIR/README.md" \
    "$SRC_DIR/LICENSE" "$DEST_DIR/"
fi
chmod +x "$DEST_DIR/cli.mjs" "$DEST_DIR/install.sh" "$DEST_DIR/uninstall.mjs"

echo "==> 安装目录：$DEST_DIR"
RESULT="$(node "$DEST_DIR/cli.mjs" apply --home "$DSH_HOME" --bin "$DSH_BIN" --json)"
printf '%s\n' "$RESULT"
ROOT="$(printf '%s' "$RESULT" | node -e 'const fs=require("node:fs"); const x=JSON.parse(fs.readFileSync(0,"utf8")); if(!x.root) process.exit(1); process.stdout.write(x.root)')"
DSH_GPT_COMPAT_HOME="$DSH_HOME" DSH_GPT_COMPAT_BIN="$DSH_BIN" \
  DSH_GPT_COMPAT_ROOT="$ROOT" DSH_GPT_COMPAT_DEST="$DEST_DIR" \
  node -e 'const fs=require("node:fs"); const path=require("node:path"); const value={version:1,dshHome:process.env.DSH_GPT_COMPAT_HOME,dshBin:process.env.DSH_GPT_COMPAT_BIN,root:process.env.DSH_GPT_COMPAT_ROOT}; fs.writeFileSync(path.join(process.env.DSH_GPT_COMPAT_DEST,"install.json"),JSON.stringify(value,null,2)+"\n")'
echo "==> 已记录目标 DSH：$ROOT"
echo "==> 补丁已处理。本脚本没有重启 DSH。请在方便时自行重启以加载修改。"

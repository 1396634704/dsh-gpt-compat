#!/usr/bin/env node

import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const sourceDir = dirname(fileURLToPath(import.meta.url));
const recordPath = join(sourceDir, "install.json");
let record;
if (existsSync(recordPath)) {
  try {
    record = JSON.parse(readFileSync(recordPath, "utf8"));
  } catch (error) {
    throw new Error(`安装记录损坏，拒绝卸载：${error.message}`);
  }
  if (record?.version !== 1 || typeof record.root !== "string" || typeof record.dshHome !== "string") {
    throw new Error("安装记录格式无效，拒绝卸载");
  }
}

const explicitHome = process.argv[2];
const explicitBin = process.argv[3] || process.env.DSH_BIN;
const dshHome = resolve(explicitHome || record?.dshHome || process.env.DSH_HOME || join(homedir(), ".dsh"));
if (record && resolve(record.dshHome) !== dshHome && !explicitBin) {
  throw new Error("DSH_HOME 与安装记录不一致；请显式传入原 DSH_BIN 后重试");
}

const args = [join(sourceDir, "cli.mjs"), "restore", "--home", dshHome];
if (explicitBin) args.push("--bin", explicitBin);
else if (record?.root) args.push("--root", record.root);
else if (record?.dshBin) args.push("--bin", record.dshBin);

const result = spawnSync(process.execPath, args, { stdio: "inherit" });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

const installedDir = resolve(join(dshHome, "plugins", "dsh-gpt-compat"));
const runningFromInstalledDir = existsSync(installedDir)
  && realpathSync(sourceDir) === realpathSync(installedDir);
if (runningFromInstalledDir) {
  rmSync(installedDir, { recursive: true, force: true });
  console.log(`已删除安装目录：${installedDir}`);
} else {
  console.log("当前从源码目录运行，仅恢复补丁，不删除源码仓库。");
}
console.log("本脚本没有重启 DSH。请在方便时自行重启以加载恢复后的文件。");

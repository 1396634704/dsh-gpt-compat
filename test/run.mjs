#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const checkOnly = process.argv.includes("--check");

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

for (const file of ["cli.mjs", "uninstall.mjs", "test/integration.mjs", "test/semantics.mjs", "test/run.mjs"]) {
  run(process.execPath, ["--check", file]);
}

if (process.platform === "win32") {
  const parse = [
    "$ErrorActionPreference='Stop'",
    "[void][ScriptBlock]::Create((Get-Content -Raw 'install.ps1'))",
    "[void][ScriptBlock]::Create((Get-Content -Raw 'test/install-lifecycle.ps1'))",
  ].join("; ");
  run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", parse]);
  if (!checkOnly) {
    run(process.execPath, ["test/integration.mjs"]);
    run(process.execPath, ["test/semantics.mjs"]);
    run("powershell.exe", [
      "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "test", "install-lifecycle.ps1"),
    ]);
  }
} else {
  run("bash", ["-n", "install.sh"]);
  run("bash", ["-n", "test/install-lifecycle.sh"]);
  if (!checkOnly) {
    run(process.execPath, ["test/integration.mjs"]);
    run(process.execPath, ["test/semantics.mjs"]);
    run("bash", ["test/install-lifecycle.sh"]);
  }
}

console.log(checkOnly ? "cross-platform checks: OK" : "cross-platform tests: OK");

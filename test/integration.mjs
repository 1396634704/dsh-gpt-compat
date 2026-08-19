#!/usr/bin/env node

import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, "..", "cli.mjs");
const versions = ["0.1.0-rc.6", "0.1.0-rc.7", "0.1.0-rc.8"];

function sha(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    ...options,
  });
  if (result.error) throw result.error;
  return result;
}

function runNpm(args) {
  if (process.env.npm_execpath) return run(process.execPath, [process.env.npm_execpath, ...args]);
  if (process.platform === "win32") {
    throw new Error("Windows integration must run through npm test so npm_execpath is available");
  }
  return run("npm", args);
}

function requireStatus(result, expected, label) {
  if (result.status !== expected) {
    throw new Error(`${label}: expected exit ${expected}, got ${result.status}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  }
}

function parseJsonOutput(result, label) {
  try {
    return JSON.parse(result.stdout.trim());
  } catch {
    throw new Error(`${label}: invalid JSON output: ${result.stdout}\n${result.stderr}`);
  }
}

function packAndExtract(spec, destination) {
  const packDir = join(destination, "pack");
  const extractDir = join(destination, "extract");
  mkdirSync(packDir, { recursive: true });
  mkdirSync(extractDir, { recursive: true });
  const packed = runNpm(["pack", spec, "--pack-destination", packDir]);
  requireStatus(packed, 0, `npm pack ${spec}`);
  const filename = packed.stdout.trim().split(/\r?\n/u).filter(Boolean).at(-1);
  if (!filename) throw new Error(`npm pack ${spec}: missing filename`);
  const extracted = run("tar", ["-xzf", join(packDir, filename), "-C", extractDir]);
  requireStatus(extracted, 0, `extract ${spec}`);
  return join(extractDir, "package");
}

function prepareFixture(base, version) {
  const root = join(base, "root");
  const home = join(base, "home");
  const packages = join(root, "node_modules", "@deepseek-ai");
  const bashPackage = packAndExtract(`@deepseek-ai/dsh-tool-bash@${version}`, join(base, "bash"));
  const fsPackage = packAndExtract(`@deepseek-ai/dsh-tool-fs@${version}`, join(base, "fs"));
  mkdirSync(join(packages, "dsh-tool-bash"), { recursive: true });
  mkdirSync(join(packages, "dsh-tool-fs"), { recursive: true });
  cpSync(bashPackage, join(packages, "dsh-tool-bash"), { recursive: true });
  cpSync(fsPackage, join(packages, "dsh-tool-fs"), { recursive: true });
  writeFileSync(join(root, "package.json"), `${JSON.stringify({ name: "@deepseek-ai/dsh", version }, null, 2)}\n`);
  return {
    root,
    home,
    bash: join(packages, "dsh-tool-bash", "lib", "index.js"),
    fs: join(packages, "dsh-tool-fs", "lib", "index.js"),
  };
}

function runCliJson(args, expected, label) {
  const result = run(process.execPath, [cli, ...args, "--json"]);
  requireStatus(result, expected, label);
  if (result.stdout.trim()) return parseJsonOutput(result, label);
  try {
    const line = result.stderr.trim().split(/\r?\n/u).filter(Boolean).at(-1);
    return JSON.parse(line);
  } catch {
    throw new Error(`${label}: invalid JSON error: ${result.stderr}`);
  }
}

function cliRun(fixture, command, expected, home = fixture.home) {
  return runCliJson([
    command,
    "--root",
    fixture.root,
    "--home",
    home,
  ], expected, `${command} ${fixture.root}`);
}

function testVersion(workspace, version) {
  const fixture = prepareFixture(join(workspace, version), version);
  const original = { bash: sha(fixture.bash), fs: sha(fixture.fs) };

  const applied = cliRun(fixture, "apply", 0);
  if (applied.status !== "applied" || applied.changed.length !== 2 || applied.restartRequired !== true) {
    throw new Error(`${version}: unexpected apply result ${JSON.stringify(applied)}`);
  }
  const patched = { bash: sha(fixture.bash), fs: sha(fixture.fs) };
  if (patched.bash === original.bash || patched.fs === original.fs) throw new Error(`${version}: files were not patched`);

  const checked = cliRun(fixture, "check", 0);
  if (checked.status !== "applied") throw new Error(`${version}: check did not report applied`);

  const second = cliRun(fixture, "apply", 0);
  if (second.status !== "already-applied" || sha(fixture.bash) !== patched.bash || sha(fixture.fs) !== patched.fs) {
    throw new Error(`${version}: idempotency failed`);
  }

  const restored = cliRun(fixture, "restore", 0);
  if (restored.status !== "restored" || sha(fixture.bash) !== original.bash || sha(fixture.fs) !== original.fs) {
    throw new Error(`${version}: restore did not reproduce upstream files`);
  }

  const afterRestore = cliRun(fixture, "check", 1);
  if (afterRestore.status !== "not-applied") throw new Error(`${version}: restored check is wrong`);

  // 精确破坏第二个 fs 目标；bash 虽已完成内存规划，也必须保持零写入。
  const driftHome = join(workspace, version, "drift-home");
  const fsText = readFileSync(fixture.fs, "utf8");
  writeFileSync(fixture.fs, fsText.replace(
    "\t\tvalidateEscalationArgs(args.sandbox_permissions, args.justification);",
    "\t\tvalidateEscalationArgs(args.sandbox_permissions, args.justification /* source drift */);",
  ));
  const driftBefore = { bash: sha(fixture.bash), fs: sha(fixture.fs) };
  const drift = cliRun(fixture, "apply", 3, driftHome);
  if (drift.status !== "error" || sha(fixture.bash) !== driftBefore.bash || sha(fixture.fs) !== driftBefore.fs) {
    throw new Error(`${version}: drift handling changed files`);
  }
  if (existsSync(join(driftHome, "backups", "dsh-gpt-compat"))) {
    throw new Error(`${version}: drift created backups before full validation`);
  }

  return {
    version,
    apply: true,
    idempotent: true,
    restoreExact: true,
    driftFailClosed: true,
  };
}

function testRestoreGuard(workspace) {
  const fixture = prepareFixture(join(workspace, "restore-guard"), "0.1.0-rc.8");
  cliRun(fixture, "apply", 0);
  writeFileSync(fixture.bash, `${readFileSync(fixture.bash, "utf8")}\n// external modification\n`);
  const modifiedSha = sha(fixture.bash);
  const refused = cliRun(fixture, "restore", 4);
  if (refused.status !== "error" || sha(fixture.bash) !== modifiedSha) {
    throw new Error("restore guard overwrote a modified target");
  }
  return { modifiedTargetRefused: true };
}

function testPartialPatch(workspace) {
  const fixture = prepareFixture(join(workspace, "partial-patch"), "0.1.0-rc.8");
  cliRun(fixture, "apply", 0);
  const text = readFileSync(fixture.bash, "utf8");
  writeFileSync(fixture.bash, text.replace(
    "\tconst escalationView = sameLevel ? { ...args, sandbox_permissions: void 0, justification: void 0 } : args;\n",
    "",
  ));
  const checked = cliRun(fixture, "check", 3);
  if (checked.status !== "source-drift" || checked.targets.bash !== "source-drift") {
    throw new Error("partial patch was incorrectly accepted");
  }
  return { partialPatchRejected: true };
}

function testSplitApplications(workspace) {
  const fixture = prepareFixture(join(workspace, "split-applications"), "0.1.0-rc.8");
  const originalBash = readFileSync(fixture.bash, "utf8");
  const originalFs = readFileSync(fixture.fs, "utf8");
  cliRun(fixture, "apply", 0);
  writeFileSync(fixture.fs, originalFs);
  const second = cliRun(fixture, "apply", 0);
  if (second.changed.length !== 1 || second.changed[0] !== "fs") throw new Error("split setup failed");
  const restored = cliRun(fixture, "restore", 0);
  if (restored.restored.length !== 2
    || readFileSync(fixture.bash, "utf8") !== originalBash
    || readFileSync(fixture.fs, "utf8") !== originalFs) {
    throw new Error("split applications were not restored together");
  }
  return { splitTargetsRestoredTogether: true };
}

function testLegacyRestoredState(workspace) {
  const fixture = prepareFixture(join(workspace, "legacy-state"), "0.1.0-rc.8");
  cliRun(fixture, "apply", 0);
  cliRun(fixture, "restore", 0);
  const path = join(fixture.home, "state", "dsh-gpt-compat.json");
  const state = JSON.parse(readFileSync(path, "utf8"));
  for (const record of Object.values(state.applications[0].targets)) delete record.restoredAt;
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
  const result = cliRun(fixture, "restore", 0);
  if (result.status !== "no-managed-backup") throw new Error("legacy restored application was selected again");
  return { legacyApplicationRestoredAtHonored: true };
}

function testRootAlias(workspace) {
  if (process.platform === "win32") return { skipped: "symlink requires elevated Windows policy" };
  const fixture = prepareFixture(join(workspace, "root-alias"), "0.1.0-rc.8");
  const alias = join(workspace, "root-alias-link");
  symlinkSync(fixture.root, alias);
  const applied = runCliJson([
    "apply", "--root", alias, "--home", fixture.home,
  ], 0, "alias apply");
  const restored = runCliJson([
    "restore", "--root", fixture.root, "--home", fixture.home,
  ], 0, "real root restore");
  if (applied.root !== restored.root || restored.status !== "restored") throw new Error("root alias identity mismatch");
  return { rootAliasCanonicalized: true };
}

function testWindowsLocalShim(workspace) {
  const source = prepareFixture(join(workspace, "windows-source"), "0.1.0-rc.8");
  const project = join(workspace, "windows-project");
  const root = join(project, "node_modules", "@deepseek-ai", "dsh");
  const binDir = join(project, "node_modules", ".bin");
  mkdirSync(dirname(root), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  cpSync(source.root, root, { recursive: true });
  const shim = join(binDir, "dsh.cmd");
  writeFileSync(shim, "@echo off\r\n");
  const result = runCliJson([
    "check", "--bin", shim, "--home", join(workspace, "windows-home"),
  ], 1, "Windows local shim");
  if (result.root !== realpath(root) || result.status !== "not-applied") {
    throw new Error(`Windows local shim resolved ${result.root}`);
  }
  return { windowsLocalShimResolved: true };
}

function realpath(path) {
  return resolve(realpathSync(path));
}

function testApplyStateFailure(workspace) {
  const fixture = prepareFixture(join(workspace, "state-failure"), "0.1.0-rc.8");
  const before = { bash: sha(fixture.bash), fs: sha(fixture.fs) };
  mkdirSync(fixture.home, { recursive: true });
  writeFileSync(join(fixture.home, "state"), "blocks state directory");
  const result = cliRun(fixture, "apply", 2);
  if (result.status !== "error" || sha(fixture.bash) !== before.bash || sha(fixture.fs) !== before.fs) {
    throw new Error("state I/O failure did not roll back targets");
  }
  return { stateFailureExit2AndRollback: true };
}

const workspace = mkdtempSync(join(tmpdir(), "dsh-gpt-compat-test-"));
try {
  const results = versions.map((version) => testVersion(workspace, version));
  const extended = {
    restoreGuard: testRestoreGuard(workspace),
    partialPatch: testPartialPatch(workspace),
    splitApplications: testSplitApplications(workspace),
    legacyState: testLegacyRestoredState(workspace),
    rootAlias: testRootAlias(workspace),
    windowsShim: testWindowsLocalShim(workspace),
    stateFailure: testApplyStateFailure(workspace),
  };
  console.log(JSON.stringify({ ok: true, results, extended }, null, 2));
} finally {
  rmSync(workspace, { recursive: true, force: true });
}

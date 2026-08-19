#!/usr/bin/env node

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";

const PACKAGE_NAME = "dsh-gpt-compat";
const STATE_VERSION = 1;

class CompatError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = "CompatError";
    this.exitCode = exitCode;
  }
}

const TARGETS = {
  bash: {
    relativePath: join("node_modules", "@deepseek-ai", "dsh-tool-bash", "lib", "index.js"),
    applied: [
      "function validateBashArgs(args, sameLevel = false) {",
      "\tconst escalationView = sameLevel ? { ...args, sandbox_permissions: void 0, justification: void 0 } : args;\n" +
        "\tvalidateEscalationArgs(escalationView.sandbox_permissions, escalationView.justification);",
      "\t\t\tconst isSameLevel = standingPolicy !== void 0 && args.sandbox_permissions !== void 0 && args.sandbox_permissions === standingPolicy.mode;\n" +
        "\t\t\tvalidateBashArgs(args, isSameLevel);\n" +
        "\t\t\tconst approvedMode = isSameLevel ? void 0 : args.sandbox_permissions !== void 0 && args.justification !== void 0 ? await approveBashEscalation(args.sandbox_permissions, args.justification, exec, standingPolicy) : void 0;",
    ],
    fragments: [
      {
        id: "bash.validate.signature",
        from: "function validateBashArgs(args) {",
        to: "function validateBashArgs(args, sameLevel = false) {",
      },
      {
        id: "bash.validate.body",
        from: "\tvalidateEscalationArgs(args.sandbox_permissions, args.justification);",
        to: "\t// GPT/Codex 可能重复请求当前权限；同级请求不改变权限。\n" +
          "\tconst escalationView = sameLevel ? { ...args, sandbox_permissions: void 0, justification: void 0 } : args;\n" +
          "\tvalidateEscalationArgs(escalationView.sandbox_permissions, escalationView.justification);",
      },
      {
        id: "bash.execute.sameMode",
        from: "\t\t\tvalidateBashArgs(args);\n" +
          "\t\t\tconst standingPolicy = resolveSandboxPolicy(exec);\n" +
          "\t\t\tconst approvedMode = args.sandbox_permissions !== void 0 && args.justification !== void 0 ? await approveBashEscalation(args.sandbox_permissions, args.justification, exec, standingPolicy) : void 0;",
        to: "\t\t\tconst standingPolicy = resolveSandboxPolicy(exec);\n" +
          "\t\t\t// 模型重复请求当前模式时，直接保留 standing policy。\n" +
          "\t\t\tconst isSameLevel = standingPolicy !== void 0 && args.sandbox_permissions !== void 0 && args.sandbox_permissions === standingPolicy.mode;\n" +
          "\t\t\tvalidateBashArgs(args, isSameLevel);\n" +
          "\t\t\tconst approvedMode = isSameLevel ? void 0 : args.sandbox_permissions !== void 0 && args.justification !== void 0 ? await approveBashEscalation(args.sandbox_permissions, args.justification, exec, standingPolicy) : void 0;",
      },
    ],
  },
  fs: {
    relativePath: join("node_modules", "@deepseek-ai", "dsh-tool-fs", "lib", "index.js"),
    applied: [
      "\t\tif (args.sandbox_permissions !== void 0 && standingPolicy !== void 0 && args.sandbox_permissions === standingPolicy.mode) return standingPolicy;\n" +
        "\t\tvalidateEscalationArgs(args.sandbox_permissions, args.justification);",
    ],
    fragments: [
      {
        id: "fs.resolvePolicy.sameMode",
        from: "\t\tvalidateEscalationArgs(args.sandbox_permissions, args.justification);\n" +
          "\t\tconst standingPolicy = this.policy?.resolve({ ...exec.agent ? { session: exec.agent.session } : {} });",
        to: "\t\tconst standingPolicy = this.policy?.resolve({ ...exec.agent ? { session: exec.agent.session } : {} });\n" +
          "\t\t// Preserve the standing policy when the model redundantly requests that exact mode.\n" +
          "\t\tif (args.sandbox_permissions !== void 0 && standingPolicy !== void 0 && args.sandbox_permissions === standingPolicy.mode) return standingPolicy;\n" +
          "\t\tvalidateEscalationArgs(args.sandbox_permissions, args.justification);",
      },
    ],
  },
};

function parseArgs(argv) {
  const args = [...argv];
  let command = "apply";
  if (args[0] && !args[0].startsWith("--")) command = args.shift();
  const options = {
    command,
    root: undefined,
    bin: undefined,
    home: process.env.DSH_HOME || join(homedir(), ".dsh"),
    json: false,
  };
  while (args.length > 0) {
    const key = args.shift();
    if (key === "--json") {
      options.json = true;
      continue;
    }
    if (key === "--help" || key === "-h") {
      options.command = "help";
      continue;
    }
    const value = args.shift();
    if (!value) throw new CompatError(`${key} requires a value`, 2);
    if (key === "--root") options.root = resolve(value);
    else if (key === "--bin") options.bin = resolve(value);
    else if (key === "--home") options.home = resolve(value);
    else throw new CompatError(`unknown option: ${key}`, 2);
  }
  return options;
}

function findExecutable(name) {
  const names = process.platform === "win32" ? [`${name}.cmd`, `${name}.exe`, name] : [name];
  for (const directory of String(process.env.PATH || "").split(delimiter)) {
    if (!directory) continue;
    for (const candidateName of names) {
      const candidate = join(directory, candidateName);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function packageNameAt(root) {
  const manifest = join(root, "package.json");
  if (!existsSync(manifest)) return undefined;
  try {
    return JSON.parse(readFileSync(manifest, "utf8")).name;
  } catch {
    return undefined;
  }
}

function canonicalPath(path) {
  const absolute = resolve(path);
  const resolved = typeof realpathSync.native === "function"
    ? realpathSync.native(absolute)
    : realpathSync(absolute);
  return resolve(resolved);
}

function pathIdentity(path) {
  const canonical = canonicalPath(path);
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

function samePath(left, right) {
  try {
    return pathIdentity(left) === pathIdentity(right);
  } catch {
    const a = resolve(left);
    const b = resolve(right);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  }
}

function walkForDshRoot(start) {
  let current = resolve(start);
  for (;;) {
    if (packageNameAt(current) === "@deepseek-ai/dsh") return canonicalPath(current);
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function resolveDshRoot(options) {
  if (options.root) {
    const root = canonicalPath(options.root);
    if (packageNameAt(root) !== "@deepseek-ai/dsh") {
      throw new CompatError(`--root is not an @deepseek-ai/dsh package: ${options.root}`, 2);
    }
    return root;
  }

  const bin = options.bin || process.env.DSH_BIN || findExecutable("dsh");
  if (!bin) throw new CompatError("cannot find dsh; pass --bin or --root", 2);

  let real = bin;
  try {
    real = realpathSync(bin);
  } catch {
    // Windows npm shims are regular files, not symlinks.
  }
  const walked = walkForDshRoot(dirname(real));
  if (walked) return walked;

  const binDir = dirname(bin);
  const candidates = [
    join(dirname(binDir), "lib", "node_modules", "@deepseek-ai", "dsh"),
    join(binDir, "node_modules", "@deepseek-ai", "dsh"),
    join(dirname(binDir), "node_modules", "@deepseek-ai", "dsh"),
    join(dirname(binDir), "@deepseek-ai", "dsh"),
  ];
  for (const candidate of candidates) {
    if (packageNameAt(candidate) === "@deepseek-ai/dsh") return canonicalPath(candidate);
  }
  throw new CompatError(`cannot resolve DSH package root from ${bin}; pass --root`, 2);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function countOccurrences(text, needle) {
  let count = 0;
  let index = 0;
  while ((index = text.indexOf(needle, index)) !== -1) {
    count += 1;
    index += needle.length;
  }
  return count;
}

function isApplied(text, target) {
  return target.applied.every((fragment) => countOccurrences(text, fragment) === 1);
}

function planTarget(text, target) {
  let output = text;
  for (const fragment of target.fragments) {
    const matches = countOccurrences(output, fragment.from);
    if (matches !== 1) {
      throw new CompatError(
        `source mismatch at ${fragment.id}: expected exactly 1 match, found ${matches}`,
        3,
      );
    }
    output = output.replace(fragment.from, fragment.to);
  }
  return output;
}

function statePath(home) {
  return join(home, "state", `${PACKAGE_NAME}.json`);
}

function loadState(home) {
  const path = statePath(home);
  if (!existsSync(path)) return { version: STATE_VERSION, applications: [] };
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new CompatError(`cannot read state ${path}: ${error.message}`, 2);
  }
  if (value?.version !== STATE_VERSION || !Array.isArray(value.applications)) {
    throw new CompatError(`unsupported state format: ${path}`, 2);
  }
  return value;
}

function writeAtomic(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const mode = existsSync(path) ? statSync(path).mode & 0o7777 : 0o600;
  const temporary = join(dirname(path), `.${basename(path)}.${PACKAGE_NAME}-${process.pid}-${Date.now()}.tmp`);
  try {
    writeFileSync(temporary, content, { mode });
    chmodSync(temporary, mode);
    // rename 是最后一步；提交目标后不再执行可能抛错的操作。
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function saveState(home, state) {
  writeAtomic(statePath(home), `${JSON.stringify(state, null, 2)}\n`);
}

function timestamp() {
  return new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 17);
}

function readDshVersion(root) {
  try {
    return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version || "unknown";
  } catch {
    return "unknown";
  }
}

function targetRecords(root) {
  const records = {};
  for (const [key, definition] of Object.entries(TARGETS)) {
    const path = join(root, definition.relativePath);
    if (!existsSync(path)) throw new CompatError(`target missing: ${path}`, 2);
    records[key] = {
      key,
      path,
      definition,
      text: readFileSync(path, "utf8"),
    };
  }
  return records;
}

function rollbackTexts(entries) {
  const failures = [];
  for (const entry of [...entries].reverse()) {
    try {
      writeAtomic(entry.path, entry.text);
    } catch (error) {
      failures.push(`${entry.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return failures;
}

function applyPatch(root, home) {
  const records = targetRecords(root);
  const plans = {};
  const statuses = {};

  // 所有目标先完整预检；任何 drift 都发生在备份和写入之前。
  for (const [key, record] of Object.entries(records)) {
    if (isApplied(record.text, record.definition)) {
      statuses[key] = "applied";
      plans[key] = record.text;
      continue;
    }
    plans[key] = planTarget(record.text, record.definition);
    statuses[key] = "upstream";
  }

  const changedKeys = Object.keys(statuses).filter((key) => statuses[key] === "upstream");
  if (changedKeys.length === 0) {
    return {
      status: "already-applied",
      root,
      version: readDshVersion(root),
      changed: [],
      restartRequired: false,
    };
  }

  const state = loadState(home);
  const stamp = timestamp();
  const backupDir = join(home, "backups", PACKAGE_NAME, stamp);
  mkdirSync(backupDir, { recursive: true });
  const application = {
    id: stamp,
    appliedAt: new Date().toISOString(),
    root,
    dshVersion: readDshVersion(root),
    targets: {},
  };

  for (const key of changedKeys) {
    const record = records[key];
    const backup = join(backupDir, `${key}-${basename(record.path)}`);
    copyFileSync(record.path, backup);
    application.targets[key] = {
      path: record.path,
      backup,
      beforeSha256: sha256(record.text),
      afterSha256: sha256(plans[key]),
    };
  }

  const written = [];
  try {
    for (const key of changedKeys) {
      writeAtomic(records[key].path, plans[key]);
      written.push(records[key]);
    }
    // 新一轮对同一目标的管理记录取代旧轮次；不同目标可分别保留活动记录。
    for (const previous of state.applications) {
      if (previous.restoredAt || !samePath(previous.root, root)) continue;
      for (const key of changedKeys) {
        const target = previous.targets?.[key];
        if (target && !target.restoredAt && !target.supersededAt) target.supersededAt = application.appliedAt;
      }
    }
    state.applications.push(application);
    saveState(home, state);
  } catch (error) {
    const rollbackFailures = rollbackTexts(written);
    if (rollbackFailures.length === 0) {
      rmSync(backupDir, { recursive: true, force: true });
      throw new CompatError(`apply failed and was rolled back: ${error.message}`, 2);
    }
    throw new CompatError(
      `apply failed; rollback was incomplete, backups preserved at ${backupDir}: ${rollbackFailures.join("; ")}`,
      2,
    );
  }

  return {
    status: "applied",
    root,
    version: application.dshVersion,
    changed: changedKeys,
    backupDir,
    restartRequired: true,
  };
}

function checkPatch(root) {
  const records = targetRecords(root);
  const targets = {};
  let exitCode = 0;
  for (const [key, record] of Object.entries(records)) {
    if (isApplied(record.text, record.definition)) {
      targets[key] = "applied";
      continue;
    }
    try {
      planTarget(record.text, record.definition);
      targets[key] = "not-applied";
      exitCode = Math.max(exitCode, 1);
    } catch {
      targets[key] = "source-drift";
      exitCode = 3;
    }
  }
  return {
    result: {
      status: exitCode === 0 ? "applied" : exitCode === 1 ? "not-applied" : "source-drift",
      root,
      version: readDshVersion(root),
      targets,
    },
    exitCode,
  };
}

function restorePatch(root, home) {
  const state = loadState(home);
  const selected = new Map();
  for (const application of [...state.applications].reverse()) {
    if (application.restoredAt || !samePath(application.root, root)) continue;
    for (const [key, record] of Object.entries(application.targets || {})) {
      if (selected.has(key) || record.restoredAt || record.supersededAt) continue;
      selected.set(key, { application, record });
    }
  }
  if (selected.size === 0) {
    return {
      status: "no-managed-backup",
      root,
      restored: [],
      restartRequired: false,
    };
  }

  // 所有活动目标先做 hash/backup 校验，任何一项不一致都零写入退出。
  const entries = [];
  for (const [key, owned] of selected) {
    const { record } = owned;
    if (!existsSync(record.path) || !existsSync(record.backup)) {
      throw new CompatError(`managed restore file missing for ${key}`, 4);
    }
    const current = readFileSync(record.path, "utf8");
    if (sha256(current) !== record.afterSha256) {
      throw new CompatError(`refusing to restore modified target: ${record.path}`, 4);
    }
    const original = readFileSync(record.backup, "utf8");
    if (sha256(original) !== record.beforeSha256) {
      throw new CompatError(`backup checksum mismatch: ${record.backup}`, 4);
    }
    entries.push({ key, ...owned, path: record.path, current, original });
  }

  const restored = [];
  try {
    for (const entry of entries) {
      writeAtomic(entry.path, entry.original);
      restored.push(entry);
    }
    const restoredAt = new Date().toISOString();
    for (const entry of restored) entry.record.restoredAt = restoredAt;
    for (const application of state.applications) {
      const records = Object.values(application.targets || {});
      if (records.length > 0 && records.every((record) => record.restoredAt || record.supersededAt)) {
        application.restoredAt = restoredAt;
      }
    }
    saveState(home, state);
  } catch (error) {
    const rollbackFailures = rollbackTexts(restored.map((entry) => ({ path: entry.path, text: entry.current })));
    const detail = rollbackFailures.length === 0
      ? "restore failed and was rolled back"
      : `restore failed; rollback was incomplete: ${rollbackFailures.join("; ")}`;
    throw new CompatError(`${detail}: ${error.message}`, 2);
  }

  return {
    status: "restored",
    root,
    restored: restored.map((entry) => entry.key),
    restartRequired: restored.length > 0,
  };
}

function printHelp() {
  console.log(`dsh-gpt-compat

Usage:
  node cli.mjs apply   [--bin /path/to/dsh | --root /path/to/package] [--home ~/.dsh]
  node cli.mjs check   [--bin /path/to/dsh | --root /path/to/package]
  node cli.mjs restore [--bin /path/to/dsh | --root /path/to/package] [--home ~/.dsh]

Commands never restart DSH. Restart it yourself when convenient.`);
}

function printResult(result, json) {
  if (json) {
    console.log(JSON.stringify(result));
    return;
  }
  console.log(`[${PACKAGE_NAME}] ${result.status}`);
  if (result.version) console.log(`DSH: ${result.version}`);
  if (result.root) console.log(`root: ${result.root}`);
  if (result.targets) {
    for (const [key, value] of Object.entries(result.targets)) console.log(`${key}: ${value}`);
  }
  if (result.changed?.length) console.log(`patched: ${result.changed.join(", ")}`);
  if (result.restored?.length) console.log(`restored: ${result.restored.join(", ")}`);
  if (result.backupDir) console.log(`backup: ${result.backupDir}`);
  if (result.restartRequired) console.log("Restart DSH yourself when convenient; this package never restarts it.");
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.command === "help") {
    printHelp();
    return;
  }
  if (!["apply", "check", "status", "restore"].includes(options.command)) {
    throw new CompatError(`unknown command: ${options.command}`, 2);
  }
  const root = resolveDshRoot(options);
  if (options.command === "check" || options.command === "status") {
    const checked = checkPatch(root);
    printResult(checked.result, options.json);
    process.exitCode = checked.exitCode;
    return;
  }
  const result = options.command === "restore"
    ? restorePatch(root, options.home)
    : applyPatch(root, options.home);
  printResult(result, options.json);
}

try {
  main();
} catch (error) {
  const exitCode = error instanceof CompatError ? error.exitCode : 2;
  const message = error instanceof Error ? error.message : String(error);
  if (process.argv.includes("--json")) console.error(JSON.stringify({ status: "error", error: message, exitCode }));
  else console.error(`[${PACKAGE_NAME}] ERROR: ${message}`);
  process.exitCode = exitCode;
}

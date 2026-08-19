#!/usr/bin/env node

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const version = "0.1.0-rc.8";
const here = dirname(fileURLToPath(import.meta.url));
const workspace = mkdtempSync(join(tmpdir(), "dsh-gpt-compat-semantics-"));

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} failed (${result.status})\n${result.stdout}\n${result.stderr}`);
  }
  return result;
}

function runNpm(args) {
  if (process.env.npm_execpath) return run(process.execPath, [process.env.npm_execpath, ...args]);
  if (process.platform === "win32") {
    throw new Error("Windows semantics test must run through npm test so npm_execpath is available");
  }
  return run("npm", args);
}

function findRoot(prefix) {
  const candidates = [
    join(prefix, "lib", "node_modules", "@deepseek-ai", "dsh"),
    join(prefix, "node_modules", "@deepseek-ai", "dsh"),
  ];
  const root = candidates.find((candidate) => existsSync(join(candidate, "package.json")));
  if (!root) throw new Error(`cannot find temporary DSH under ${prefix}`);
  return root;
}

function execution(cwd) {
  return {
    callId: "semantic-call",
    signal: new AbortController().signal,
    agent: { session: { header: { cwd } } },
  };
}

function processResult() {
  return {
    exitCode: 0,
    signal: null,
    timedOut: false,
    aborted: false,
    timeoutMs: 1000,
    stdout: { text: "ok\n", truncated: false },
    stderr: { text: "", truncated: false },
  };
}

async function testBash(root) {
  const definitions = [];
  const policies = [];
  let standingMode = "danger-full-access";
  let approvals = 0;
  let runs = 0;
  const sandboxPolicy = {
    resolve: () => ({ mode: standingMode, workspaceRoot: workspace }),
  };
  const approval = {
    request: async () => {
      approvals += 1;
      return "allowed-once";
    },
  };
  const ctx = {
    tools: { register: (definition) => definitions.push(definition) },
    systemPrompt: { section: () => {} },
    shellEnv: { collect: () => ({}) },
    shell: {
      sandboxMode: "read-only",
      resolve: (request) => request,
      run: async (request) => {
        runs += 1;
        policies.push(request.sandboxPolicy?.mode);
        return processResult();
      },
    },
    get: (name) => name === "sandboxPolicy" ? sandboxPolicy : name === "approval" ? approval : undefined,
  };
  const modulePath = join(root, "node_modules", "@deepseek-ai", "dsh-tool-bash", "lib", "index.js");
  const { apply } = await import(`${pathToFileURL(modulePath).href}?semantic=1`);
  apply(ctx, { enableRunInBackground: false });
  const tool = definitions.find((definition) => definition.name === "bash");
  if (!tool) throw new Error("bash tool was not registered");
  const base = { command: "printf ok", description: "Run semantic compatibility check" };

  await tool.execute({ ...base, sandbox_permissions: "danger-full-access" }, execution(workspace));
  if (approvals !== 0 || policies.at(-1) !== "danger-full-access") {
    throw new Error("bash same-mode request triggered approval or changed policy");
  }

  standingMode = "read-only";
  await tool.execute({
    ...base,
    sandbox_permissions: "workspace-write",
    justification: "The fixture needs a wider temporary workspace.",
  }, execution(workspace));
  if (approvals !== 1 || policies.at(-1) !== "workspace-write") {
    throw new Error("bash genuine escalation did not use exactly one approval");
  }

  let rejected = false;
  try {
    await tool.execute({ ...base, sandbox_permissions: "workspace-write" }, execution(workspace));
  } catch (error) {
    rejected = String(error).includes("requires a justification");
  }
  if (!rejected || approvals !== 1 || runs !== 2) {
    throw new Error("bash malformed escalation was not rejected before execution");
  }
  return { sameModeApprovals: 0, genuineApprovals: 1, malformedRejected: true };
}

async function testFs(root) {
  const definitions = [];
  const policies = [];
  let standingMode = "danger-full-access";
  let approvals = 0;
  let writes = 0;
  const sandboxPolicy = {
    resolve: () => ({ mode: standingMode, workspaceRoot: workspace }),
  };
  const approval = {
    request: async () => {
      approvals += 1;
      return "allowed-once";
    },
  };
  const ctx = {
    tools: { register: (definition) => definitions.push(definition) },
    systemPrompt: { section: () => {} },
    fs: {
      sandboxMode: "read-only",
      resolve: async (path) => ({ displayPath: path }),
      writeText: async (_target, content, _intent, _signal, policy) => {
        writes += 1;
        policies.push(policy?.mode);
        return { version: `v${writes}`, operation: "create", before: null, after: content };
      },
    },
    get: (name) => name === "sandboxPolicy" ? sandboxPolicy : name === "approval" ? approval : undefined,
    inject: () => () => {},
    waterfall: async (...args) => args.at(-1)(),
    emit: () => {},
  };
  const modulePath = join(root, "node_modules", "@deepseek-ai", "dsh-tool-fs", "lib", "index.js");
  const { apply } = await import(`${pathToFileURL(modulePath).href}?semantic=1`);
  apply(ctx, {
    readLimit: 2000,
    readMaxLineLength: 10000,
    readMaxBytes: 1048576,
    readStreamMinSize: 131072,
  });
  const tool = definitions.find((definition) => definition.name === "write");
  if (!tool) throw new Error("write tool was not registered");
  const base = { file_path: join(workspace, "semantic.txt"), content: "ok\n" };

  await tool.execute({ ...base, sandbox_permissions: "danger-full-access" }, execution(workspace));
  if (approvals !== 0 || policies.at(-1) !== "danger-full-access") {
    throw new Error("fs same-mode request triggered approval or changed policy");
  }

  standingMode = "read-only";
  await tool.execute({
    ...base,
    sandbox_permissions: "workspace-write",
    justification: "The fixture needs a wider temporary workspace.",
  }, execution(workspace));
  if (approvals !== 1 || policies.at(-1) !== "workspace-write") {
    throw new Error("fs genuine escalation did not use exactly one approval");
  }

  let rejected = false;
  try {
    await tool.execute({ ...base, sandbox_permissions: "workspace-write" }, execution(workspace));
  } catch (error) {
    rejected = String(error).includes("requires a justification");
  }
  if (!rejected || approvals !== 1 || writes !== 2) {
    throw new Error("fs malformed escalation was not rejected before execution");
  }
  return { sameModeApprovals: 0, genuineApprovals: 1, malformedRejected: true };
}

try {
  runNpm([
    "install", "--global", "--prefix", workspace, "--ignore-scripts", "--no-audit", "--no-fund",
    `@deepseek-ai/dsh@${version}`,
  ]);
  const root = findRoot(workspace);
  const cli = resolve(here, "..", "cli.mjs");
  run(process.execPath, [cli, "apply", "--root", root, "--home", join(workspace, "home"), "--json"]);
  const bash = await testBash(root);
  const fs = await testFs(root);
  console.log(JSON.stringify({ ok: true, version, bash, fs }, null, 2));
} finally {
  rmSync(workspace, { recursive: true, force: true });
}

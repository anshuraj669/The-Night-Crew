import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { ToolExecutionContext } from "@future-agi/omega-core";
import { buildPrompt, fixIssue, fixTopIssues } from "../src/fix.js";
import { git } from "../src/git.js";
import { fetchIssues, type SonarIssue } from "../src/sonar.js";
import { run } from "../src/process.js";
import { runTirion, tirionArgs, type TirionRunner } from "../src/tirion.js";
import { fixTool } from "../src/tools/fix-tool.js";
import { prepareWorkspace, PROJECT_ROOT } from "../src/workspace.js";

const realEnv = { ...process.env };
let dir: string;
let logDir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "night-crew-"));
  logDir = path.join(dir, "logs");
  process.env.DRY_RUN = "1";
  process.env.TARGET_REPO = path.join(dir, "repo");
});

afterEach(async () => {
  process.env = { ...realEnv };
  await rm(dir, { recursive: true, force: true });
});

function request() {
  return { repo: dir, prompt: "fix it", outFile: path.join(logDir, "out.md") };
}

function exits(...codes: (number | null)[]): TirionRunner {
  return async () => ({ exitCode: codes.shift() ?? null, output: "" });
}

/** A runner that edits the repo, then exits with `exitCode`. */
function edits(exitCode: number, edit: (repo: string) => Promise<unknown>): TirionRunner {
  return async ({ repo }) => {
    await edit(repo);
    return { exitCode, output: "" };
  };
}

async function sampleIssue(): Promise<SonarIssue> {
  const issue = (await fetchIssues()).find(({ key }) => key === "AZsample-0001");
  assert.ok(issue);
  return issue;
}

const BRANCH = "night-crew/AZsample-0001";

async function assertReset(repo: string): Promise<void> {
  assert.equal(await git(repo, "rev-parse", BRANCH), await git(repo, "rev-parse", "main"));
  assert.equal(await git(repo, "symbolic-ref", "--short", "HEAD"), "main");
  assert.equal(await git(repo, "status", "--porcelain"), "");
}

test("run captures all output and does not wait for leftover background processes", async () => {
  const started = Date.now();
  const script = "sleep 20 & head -c 15000 /dev/zero | tr '\\0' x; exit 3";
  const result = await run("sh", ["-c", script], { cwd: dir, timeoutMs: 10_000 });
  assert.deepEqual([result.exitCode, result.output.length], [3, 15_000]);
  assert.ok(Date.now() - started < 8_000);
});

test("run stops the whole process group on timeout and hides credentials", async () => {
  process.env.SONAR_TOKEN = "test-token";
  const script = "(sleep 1; touch late) & echo \"token=$SONAR_TOKEN.\"; wait";
  const result = await run("sh", ["-c", script], { cwd: dir, timeoutMs: 200 });
  assert.equal(result.exitCode, null);
  assert.match(result.output, /token=\.\n[^]*timed out after 200 ms/);
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  assert.equal(existsSync(path.join(dir, "late")), false);
});

test("passes the task to tirion as separate arguments", () => {
  assert.deepEqual(tirionArgs({ repo: "/r", prompt: "a 'b' $C", outFile: "/o.md" }), [
    "--cd", "/r", "--prompt", "a 'b' $C", "--access", "workspace", "--timeout", "600", "-o", "/o.md"
  ]);
});

test("maps exit codes to a status", async () => {
  for (const [code, status] of [[0, "fixed"], [1, "failed"], [2, "error"], [143, "error"], [null, "error"]] as const) {
    const result = await runTirion(request(), { runner: exits(code) });
    assert.equal(result.status, status, `exit ${code}`);
    assert.equal(result.attempts, 1);
  }
});

test("retries exit 75 up to twice, waiting longer each time", async () => {
  const waits: number[] = [];
  const sleep = async (ms: number) => waits.push(ms);
  const recovered = await runTirion(request(), { runner: exits(75, 0), sleep });
  assert.deepEqual([recovered.status, recovered.attempts], ["fixed", 2]);

  waits.length = 0;
  const dropped = await runTirion(request(), { runner: exits(75, 75, 75, 0), sleep });
  assert.deepEqual([dropped.status, dropped.attempts], ["error", 3]);
  assert.equal(waits.length, 2);
  assert.ok(waits[0]! < waits[1]!);
});

test("reports a tirion that cannot start", async () => {
  process.env.PATH = dir;
  const result = await runTirion(request());
  assert.equal(result.status, "error");
  assert.match(result.output, /ENOENT/);
});

test("the demo repo contains each sample issue at its line", async () => {
  const expected: Record<string, string> = {
    "AZsample-0001": "WHERE email = '${email}'",
    "AZsample-0002": "rejectUnauthorized: false",
    "AZsample-0003": "while (attempts < options.maxAttempts)",
    "AZsample-0004": "if (parcel.express)",
    "AZsample-0005": "cart.currency === cart.currency",
    "AZsample-0006": "function checkoutTotal",
    "AZsample-0007": "formatDate",
    "AZsample-0008": "TODO"
  };
  const issues = await fetchIssues();
  assert.equal(issues.length, Object.keys(expected).length);
  for (const { key, component, line } of issues) {
    const source = await readFile(path.join(PROJECT_ROOT, "fixtures", component.replace(":", "/")), "utf8");
    assert.ok(source.split("\n")[line! - 1]?.includes(expected[key]!), `${key} at ${component}:${line}`);
  }
});

test("the prompt names the rule, message and location", async () => {
  const issue = await sampleIssue();
  const prompt = buildPrompt(issue);
  assert.ok(prompt.includes(issue.rule) && prompt.includes(issue.message));
  assert.match(prompt, /^Location: src\/db\/users\.ts:41$/m);
});

test("prepareWorkspace replaces its own demo copy but no other directory", async () => {
  const repo = await prepareWorkspace();
  await writeFile(path.join(repo, "stray.txt"), "");
  await prepareWorkspace();
  assert.equal(existsSync(path.join(repo, "stray.txt")), false);
  assert.equal(await git(repo, "rev-list", "--count", "HEAD"), "1");

  const other = path.join(dir, "other");
  await mkdir(other);
  await writeFile(path.join(other, "mine.txt"), "");
  await assert.rejects(prepareWorkspace(other), /not the top of a git repository/);
  await git(other, "init", "--quiet");
  await prepareWorkspace(other);
  assert.ok(existsSync(path.join(other, "mine.txt")));
});

test("resets the branch when tirion fails", async () => {
  const repo = await prepareWorkspace();
  const runner = edits(1, async () => {
    await writeFile(path.join(repo, "src/index.ts"), "broken");
    await writeFile(path.join(repo, "stray.txt"), "");
  });
  const result = await fixIssue(await sampleIssue(), { repo, logDir, runner });
  assert.equal(result.status, "failed");
  assert.equal(result.testOutput, "");
  await assertReset(repo);
});

test("resets the branch when the target's tests fail, even if tirion committed", async () => {
  const repo = await prepareWorkspace();
  const runner = edits(0, async () => {
    await writeFile(path.join(repo, "src/db/users.ts"), "export {};\n");
    await git(repo, "commit", "--quiet", "--all", "--message", "mine");
  });
  const result = await fixIssue(await sampleIssue(), { repo, logDir, runner });
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /npm test exited 1/);
  assert.notEqual(result.testOutput, "");
  await assertReset(repo);
});

test("exit 0 without a change is a failure", async () => {
  const repo = await prepareWorkspace();
  const result = await fixIssue(await sampleIssue(), { repo, logDir, runner: exits(0) });
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /changed nothing/);
  await assertReset(repo);
});

test("a runner that throws is an error and leaves the repo clean", async () => {
  const repo = await prepareWorkspace();
  const runner = edits(0, async () => {
    await writeFile(path.join(repo, "stray.txt"), "");
    throw new Error("boom");
  });
  const result = await fixIssue(await sampleIssue(), { repo, logDir, runner });
  assert.deepEqual([result.status, result.reason], ["error", "boom"]);
  await assertReset(repo);
});

test("refuses to touch uncommitted work or an unmerged fix", async () => {
  const repo = await prepareWorkspace();
  const issue = await sampleIssue();
  const runner: TirionRunner = async () => assert.fail("tirion must not run");

  const mine = path.join(repo, "mine.txt");
  await writeFile(mine, "");
  const dirty = await fixIssue(issue, { repo, logDir, runner });
  assert.match(dirty.reason ?? "", /uncommitted changes/);
  assert.ok(existsSync(mine));
  await rm(mine);

  await git(repo, "switch", "--quiet", "--create", BRANCH);
  await git(repo, "commit", "--quiet", "--allow-empty", "--message", "earlier fix");
  const fix = await git(repo, "rev-parse", "HEAD");
  await git(repo, "switch", "--quiet", "main");
  const taken = await fixIssue(issue, { repo, logDir, runner });
  assert.match(taken.reason ?? "", /not merged/);
  assert.equal(await git(repo, "rev-parse", BRANCH), fix);
});

test("DRY_RUN=1 fixes the sample issues offline", async () => {
  const results = await fixTopIssues(8, { logDir });
  assert.deepEqual(
    results.map(({ key, status, attempts }) => [key.slice(-1), status, attempts]),
    [
      ["1", "fixed", 1],
      ["2", "fixed", 2],
      ["3", "fixed", 1],
      ["4", "failed", 1],
      ["5", "fixed", 1],
      ["6", "failed", 1],
      ["7", "fixed", 1],
      ["8", "fixed", 1]
    ]
  );

  const repo = process.env.TARGET_REPO!;
  assert.equal(await git(repo, "rev-list", "--count", "main"), "1");
  assert.equal(await git(repo, "status", "--porcelain"), "");
  for (const { key, status, tirionLog } of results) {
    assert.equal(await git(repo, "rev-list", "--count", `main..night-crew/${key}`), status === "fixed" ? "1" : "0");
    assert.ok(existsSync(tirionLog));
  }
  assert.equal(await git(repo, "diff", "--name-only", "main", BRANCH), "src/db/users.ts");
});

test("fix tool stops before the next issue once cancelled", async () => {
  const context = { signal: AbortSignal.abort() } as ToolExecutionContext;
  assert.deepEqual(await fixTool.execute({ topN: 2 }, context), { fixed: 0, results: [] });
});

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { ToolExecutionContext } from "@future-agi/omega-core";
import { fixAndVerify, runCrew, type CrewDeps } from "../src/crew.js";
import { branchName } from "../src/fix.js";
import { git } from "../src/git.js";
import { run } from "../src/process.js";
import { runScan } from "../src/scan.js";
import { getIssueStatus, getQualityGate, isStillReported, type QualityGate, type SonarIssue } from "../src/sonar.js";
import type { TirionRunner } from "../src/tirion.js";
import { crewTool } from "../src/tools/crew-tool.js";
import { verifyFix, type SonarChecks } from "../src/verify.js";
import { prepareWorkspace } from "../src/workspace.js";

const realFetch = globalThis.fetch;
const realEnv = { ...process.env };
const ISSUE: SonarIssue = {
  key: "K1",
  rule: "typescript:S1",
  severity: "MAJOR",
  type: "BUG",
  component: "demo:src/index.ts",
  line: 1,
  message: "Fix me."
};
const BRANCH = branchName(ISSUE.key);
const PASSED: QualityGate = { status: "OK", failedConditions: [] };

let dir: string;
let logDir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "night-crew-"));
  logDir = path.join(dir, "logs");
  process.env.DRY_RUN = "1";
  process.env.TARGET_REPO = path.join(dir, "repo");
  process.env.SONAR_PROJECT = "my-project";
  process.env.SONAR_TOKEN = "test-token";
  delete process.env.SONAR_HOST_URL;
  delete process.env.SONAR_ORG;
  globalThis.fetch = async () => {
    throw new Error("unexpected network call");
  };
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  process.env = { ...realEnv };
  await rm(dir, { recursive: true, force: true });
});

/** Answers every request with `reply` and records the URLs. */
function mockSonar(reply: (url: URL) => unknown): URL[] {
  const requests: URL[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push(url);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-token");
    return Response.json(reply(url));
  };
  return requests;
}

function checks(overrides: Partial<SonarChecks> = {}): SonarChecks {
  return {
    getIssueStatus: async () => "resolved",
    getQualityGate: async () => PASSED,
    isStillReported: async () => false,
    ...overrides
  };
}

test("maps SonarQube issue statuses", async () => {
  const statuses = {
    OPEN: "open",
    CONFIRMED: "open",
    REOPENED: "open",
    SOMETHING_NEW: "open",
    RESOLVED: "resolved",
    CLOSED: "resolved"
  };
  for (const [status, expected] of Object.entries(statuses)) {
    const requests = mockSonar(() => ({ issues: [{ ...ISSUE, status }] }));
    assert.equal(await getIssueStatus("K1", BRANCH), expected, status);
    assert.equal(requests[0]?.href, "https://sonarqube.us/api/issues/search?issues=K1&branch=night-crew%2FK1");
  }
  mockSonar(() => ({ issues: [] }));
  assert.equal(await getIssueStatus("K1", BRANCH), "not-found");
});

test("maps quality gates and keeps only failed conditions", async () => {
  process.env.SONAR_HOST_URL = "https://sonar.example";
  const conditions = [
    { status: "OK", metricKey: "new_bugs", comparator: "GT", errorThreshold: "0", actualValue: "0" },
    { status: "ERROR", metricKey: "new_coverage", comparator: "LT", errorThreshold: "80", actualValue: "40" }
  ];
  const requests = mockSonar(() => ({ projectStatus: { status: "ERROR", conditions } }));
  assert.deepEqual(await getQualityGate(BRANCH), {
    status: "ERROR",
    failedConditions: [{ metric: "new_coverage", comparator: "LT", threshold: "80", actual: "40" }]
  });
  assert.equal(
    requests[0]?.href,
    "https://sonar.example/api/qualitygates/project_status?projectKey=my-project&branch=night-crew%2FK1"
  );

  for (const status of ["OK", "NONE"]) {
    mockSonar(() => ({ projectStatus: { status } }));
    assert.deepEqual(await getQualityGate(BRANCH), { status, failedConditions: [] });
  }
  mockSonar(() => ({}));
  await assert.rejects(getQualityGate(BRANCH), /unexpected quality gate status/);
});

test("the new lookups report HTTP errors", async () => {
  globalThis.fetch = async () => new Response("no", { status: 403 });
  await assert.rejects(getIssueStatus("K1", BRANCH), /HTTP 403/);
  await assert.rejects(getQualityGate(BRANCH), /HTTP 403/);
});

test("an issue counts as still reported unless the branch has fewer than main", async () => {
  for (const [onBranch, onMain, expected] of [[1, 1, true], [2, 1, true], [1, 2, false], [0, 1, false], [0, 0, false]]) {
    mockSonar((url) => ({ issues: [], paging: { total: url.searchParams.has("branch") ? onBranch : onMain } }));
    assert.equal(await isStillReported(ISSUE, BRANCH), expected, `${onBranch} on branch, ${onMain} on main`);
  }
});

test("verifies only when the issue is not open and the gate did not fail", async () => {
  const failed: QualityGate = {
    status: "ERROR",
    failedConditions: [{ metric: "new_coverage", comparator: "LT", threshold: "80", actual: "40" }]
  };
  const verify = (overrides: Partial<SonarChecks>) =>
    verifyFix(ISSUE, BRANCH, { repo: dir, scan: async () => {}, sonar: checks(overrides) });

  assert.equal((await verify({})).verified, true);
  assert.equal((await verify({ getIssueStatus: async () => "not-found" })).verified, true);

  const noGate = await verify({ getQualityGate: async () => ({ status: "NONE", failedConditions: [] }) });
  assert.equal(noGate.verified, true);
  assert.match(noGate.reason, /no quality gate result/);

  const open = await verify({ getIssueStatus: async () => "open" });
  assert.equal(open.verified, false);
  assert.match(open.reason, /still reports typescript:S1 .*Fix me\./);

  const gateFailed = await verify({ getQualityGate: async () => failed });
  assert.equal(gateFailed.verified, false);
  assert.match(gateFailed.reason, /new_coverage is 40, must be at least 80/);

  const rekeyed = await verify({ getIssueStatus: async () => "not-found", isStillReported: async () => true });
  assert.deepEqual([rekeyed.verified, rekeyed.issueStatus], [false, "open"]);
});

/** A target repo with a fix branch, and a scanner that writes `report`. */
async function scanSetup(report = "projectKey=x\nceTaskId=T1\n", exitCode = 0) {
  const repo = await prepareWorkspace();
  await git(repo, "branch", BRANCH);
  const calls: { command: string; args: readonly string[]; branch: string; token?: string }[] = [];
  const exec: typeof run = async (command, args, options) => {
    const branch = await git(repo, "symbolic-ref", "--short", "HEAD");
    calls.push({ command, args, branch, token: options.env?.SONAR_TOKEN });
    await mkdir(path.join(repo, ".scannerwork"));
    await writeFile(path.join(repo, ".scannerwork/report-task.txt"), report);
    return { exitCode, output: "scanner output" };
  };
  return { repo, calls, exec, sleep: async () => {} };
}

async function assertUntouched(repo: string): Promise<void> {
  assert.equal(await git(repo, "symbolic-ref", "--short", "HEAD"), "main");
  assert.equal(await git(repo, "status", "--porcelain"), "");
  assert.equal(existsSync(path.join(repo, ".scannerwork")), false);
}

test("runScan scans the branch and waits for the analysis", async () => {
  const { repo, calls, ...deps } = await scanSetup();
  const taskStatuses = ["PENDING", "IN_PROGRESS", "SUCCESS"];
  const requests = mockSonar((url) =>
    url.pathname === "/api/ce/task"
      ? { task: { status: taskStatuses.shift() } }
      : { branches: [{ name: BRANCH, type: "LONG" }] }
  );
  await runScan(repo, BRANCH, deps);

  assert.deepEqual(calls, [
    {
      command: "npx",
      args: [
        "--yes",
        "@sonar/scan@5",
        "-Dsonar.host.url=https://sonarqube.us",
        "-Dsonar.organization=anshuraj669",
        "-Dsonar.projectKey=my-project",
        `-Dsonar.branch.name=${BRANCH}`
      ],
      branch: BRANCH,
      token: "test-token"
    }
  ]);
  assert.equal(requests.filter((url) => url.searchParams.get("id") === "T1").length, 3);
  await assertUntouched(repo);
});

test("runScan reports scanner failures and leaves the repo as it was", async () => {
  const { repo, exec } = await scanSetup("", 2);
  await assert.rejects(runScan(repo, BRANCH, { exec }), /scanner exited 2: scanner output/);
  await assertUntouched(repo);
});

test("runScan rejects failed, stuck and short-lived analyses", async () => {
  const { repo, exec, sleep } = await scanSetup();
  const reply = (status: string, type: string) => (url: URL) =>
    url.pathname === "/api/ce/task"
      ? { task: { status, errorMessage: "bad report" } }
      : { branches: [{ name: BRANCH, type }] };

  mockSonar(reply("FAILED", "LONG"));
  await assert.rejects(runScan(repo, BRANCH, { exec, sleep }), /FAILED: bad report/);
  mockSonar(reply("PENDING", "LONG"));
  await assert.rejects(runScan(repo, BRANCH, { exec, sleep, taskTimeoutMs: 0 }), /still PENDING/);
  mockSonar(reply("SUCCESS", "SHORT"));
  await assert.rejects(runScan(repo, BRANCH, { exec, sleep }), /long-lived branches pattern/);
});

test("run passes on a hidden variable only when told to", async () => {
  const options = { cwd: dir, timeoutMs: 5_000 };
  const args = ["-c", 'printf %s "$SONAR_TOKEN"'];
  assert.equal((await run("sh", args, options)).output, "");
  assert.equal((await run("sh", args, { ...options, env: { SONAR_TOKEN: "given" } })).output, "given");
});

/** Deps whose Tirion adds a file per run, exiting with `codes`, and whose issue has `statuses`. */
async function crewSetup(codes: number[], statuses: ("open" | "resolved")[]) {
  const repo = await prepareWorkspace();
  const prompts: string[] = [];
  const runner: TirionRunner = async ({ prompt }) => {
    prompts.push(prompt);
    await writeFile(path.join(repo, `fix-${prompts.length}.txt`), "");
    return { exitCode: codes.shift() ?? null, output: "tirion output" };
  };
  let scans = 0;
  const deps: CrewDeps = {
    repo,
    logDir,
    runner,
    sleep: async () => {},
    scan: async () => {
      scans += 1;
    },
    sonar: checks({ getIssueStatus: async () => statuses[scans - 1] ?? assert.fail("unexpected scan") })
  };
  return { deps, prompts, commits: () => git(repo, "rev-list", "--count", `main..${BRANCH}`) };
}

test("a verified fix is not retried", async () => {
  const { deps, commits } = await crewSetup([0], ["resolved"]);
  const result = await fixAndVerify(ISSUE, deps);
  assert.deepEqual([result.status, result.attempts, await commits()], ["verified", 1, "1"]);
});

test("an unverified fix is retried on top of the first, with the reason in the prompt", async () => {
  const { deps, prompts, commits } = await crewSetup([0, 75, 0], ["open", "resolved"]);
  const result = await fixAndVerify(ISSUE, deps);
  assert.deepEqual([result.status, result.attempts, await commits()], ["verified", 3, "2"]);
  assert.equal(result.reasons.length, 2);
  assert.doesNotMatch(prompts[0]!, /not accepted/);
  assert.ok(prompts[1]!.includes(`not accepted: ${result.reasons[0]}`));
});

test("a fix that fails verification twice is flagged", async () => {
  const { deps, prompts, commits } = await crewSetup([0, 0], ["open", "open"]);
  const result = await fixAndVerify(ISSUE, deps);
  assert.deepEqual([result.status, prompts.length, await commits()], ["flagged", 2, "2"]);
});

test("a failed retry is flagged and keeps the first fix", async () => {
  const { deps, commits } = await crewSetup([0, 1], ["open"]);
  const result = await fixAndVerify(ISSUE, deps);
  assert.deepEqual([result.status, result.attempts, await commits()], ["flagged", 2, "1"]);
  assert.match(result.reasons[1] ?? "", /^retry: Tirion exited 1/);
});

test("failed fixes are not scanned, and scan errors do not cost another fix", async () => {
  const failed = await crewSetup([1], []);
  assert.equal((await fixAndVerify(ISSUE, failed.deps)).status, "failed");

  const broken = await crewSetup([0], []);
  const scan = async () => {
    throw new Error("scanner exited 2");
  };
  const result = await fixAndVerify(ISSUE, { ...broken.deps, scan });
  assert.deepEqual([result.status, broken.prompts.length], ["error", 1]);
  assert.deepEqual(result.reasons, ["verification: scanner exited 2"]);
});

test("DRY_RUN=1 runs the whole crew offline", async () => {
  const results = await runCrew(8, { logDir });
  assert.deepEqual(
    results.map(({ key, status, attempts }) => [key.slice(-1), status, attempts]),
    [
      ["1", "verified", 1],
      ["2", "verified", 2],
      ["3", "verified", 2],
      ["4", "failed", 1],
      ["5", "flagged", 2],
      ["6", "failed", 1],
      ["7", "verified", 1],
      ["8", "verified", 1]
    ]
  );
  assert.match(results[7]?.reasons[0] ?? "", /no quality gate result/);
  await assertUntouched(process.env.TARGET_REPO!);
});

test("crew tool stops before the next issue once cancelled", async () => {
  const context = { signal: AbortSignal.abort() } as ToolExecutionContext;
  assert.deepEqual(await crewTool.execute({ topN: 2 }, context), { verified: 0, flagged: 0, results: [] });
});

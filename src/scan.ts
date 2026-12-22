import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { currentBranch, git } from "./git.js";
import { run } from "./process.js";
import { getAnalysisTask, getBranchType, sonarHostUrl, sonarOrg, sonarProject, sonarToken } from "./sonar.js";

/** Analyses `branch` of `repo` and returns once SonarQube has the results; throws if it cannot. */
export type Scanner = (repo: string, branch: string) => Promise<void>;

export type ScanDeps = {
  exec?: typeof run;
  sleep?: (ms: number) => Promise<unknown>;
  /** How long to wait for SonarQube to process the uploaded report. */
  taskTimeoutMs?: number;
};

const SCANNER_PACKAGE = "@sonar/scan@5";
const SCAN_TIMEOUT_MS = 10 * 60_000;
const TASK_TIMEOUT_MS = 5 * 60_000;
const POLL_INTERVAL_MS = 2_000;
const WORK_DIR = ".scannerwork";

export function scannerArgs(branch: string): string[] {
  return [
    "--yes",
    SCANNER_PACKAGE,
    `-Dsonar.host.url=${sonarHostUrl()}`,
    `-Dsonar.organization=${sonarOrg()}`,
    `-Dsonar.projectKey=${sonarProject()}`,
    `-Dsonar.branch.name=${branch}`
  ];
}

export async function runScan(repo: string, branch: string, deps: ScanDeps = {}): Promise<void> {
  const { exec = run, sleep = delay, taskTimeoutMs = TASK_TIMEOUT_MS } = deps;
  const taskId = await uploadAnalysis(repo, branch, exec);
  await waitForTask(taskId, sleep, taskTimeoutMs);

  // A short-lived branch only lists issues it introduced, so an unfixed one would look fixed.
  const type = await getBranchType(branch);
  if (type !== "LONG") {
    throw new Error(
      `SonarQube treats ${branch} as ${type ?? "an unknown"} branch, which cannot show whether an existing issue is fixed; ` +
        "add night-crew/.* to the project's long-lived branches pattern and delete this branch in SonarQube"
    );
  }
}

/** Scans with `branch` checked out, then returns the repo to the branch it was on. */
async function uploadAnalysis(repo: string, branch: string, exec: typeof run): Promise<string> {
  const workDir = path.join(repo, WORK_DIR);
  const startedOn = await currentBranch(repo);
  await git(repo, "switch", "--quiet", branch);
  try {
    // A report left by an earlier scan must not be mistaken for this one's.
    await rm(workDir, { recursive: true, force: true });
    const { exitCode, output } = await exec("npx", scannerArgs(branch), {
      cwd: repo,
      timeoutMs: SCAN_TIMEOUT_MS,
      env: { SONAR_TOKEN: sonarToken() }
    });
    if (exitCode !== 0) {
      throw new Error(`SonarQube scanner exited ${exitCode ?? "abnormally"}: ${output.trim().slice(-500)}`);
    }
    const report = await readFile(path.join(workDir, "report-task.txt"), "utf8");
    const taskId = /^ceTaskId=(.+)$/m.exec(report)?.[1]?.trim();
    if (!taskId) {
      throw new Error("the scanner's report-task.txt has no ceTaskId");
    }
    return taskId;
  } finally {
    // Left behind, it would count as uncommitted changes.
    await rm(workDir, { recursive: true, force: true });
    await git(repo, "switch", "--quiet", startedOn);
  }
}

async function waitForTask(id: string, sleep: (ms: number) => Promise<unknown>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { status, errorMessage } = await getAnalysisTask(id);
    if (status === "SUCCESS") {
      return;
    }
    if (status !== "PENDING" && status !== "IN_PROGRESS") {
      throw new Error(`SonarQube analysis ${status}: ${errorMessage ?? "no details"}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(`SonarQube analysis was still ${status} after ${timeoutMs / 1000}s`);
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

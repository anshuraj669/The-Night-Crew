import path from "node:path";
import { git, tryGit } from "./git.js";
import { run } from "./process.js";
import { fetchIssues, type SonarIssue } from "./sonar.js";
import { createFakeRunner, runTirion, type TirionDeps } from "./tirion.js";
import { rankIssues } from "./triage.js";
import { prepareWorkspace, PROJECT_ROOT } from "./workspace.js";

export type FixResult = {
  key: string;
  status: "fixed" | "failed" | "error";
  /** Tirion runs made, counting retries. */
  attempts: number;
  /** Path of Tirion's final message. The file is missing if Tirion never wrote one. */
  tirionLog: string;
  /** Output of the target repo's tests; empty when they did not run. */
  testOutput: string;
  /** Why the issue was not fixed. */
  reason?: string;
};

export type FixDeps = TirionDeps & {
  repo: string;
  logDir?: string;
};

const BRANCH_PREFIX = "night-crew/";
const TEST_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_LOG_DIR = path.join(PROJECT_ROOT, "reports/tirion");

/** Fixes the topN riskiest open issues one after another, each on its own branch. */
export async function fixTopIssues(
  topN: number,
  deps: Partial<FixDeps> & { signal?: AbortSignal } = {}
): Promise<FixResult[]> {
  const issues = rankIssues(await fetchIssues(), topN);
  const repo = deps.repo ?? (await prepareWorkspace());
  const offline: TirionDeps =
    process.env.DRY_RUN === "1" ? { runner: await createFakeRunner(), sleep: async () => {} } : {};

  const results: FixResult[] = [];
  for (const issue of issues) {
    if (deps.signal?.aborted) {
      break;
    }
    results.push(await fixIssue(issue, { ...offline, ...deps, repo }));
  }
  return results;
}

/**
 * Tries to fix one issue on branch night-crew/<key>. The fix is committed there if the target's
 * tests pass; otherwise the branch is reset. The repo is left on the branch it started on.
 */
export async function fixIssue(issue: SonarIssue, deps: FixDeps): Promise<FixResult> {
  const result: FixResult = {
    key: issue.key,
    status: "error",
    attempts: 0,
    tirionLog: path.join(deps.logDir ?? DEFAULT_LOG_DIR, `${path.basename(issue.key)}.md`),
    testOutput: ""
  };
  try {
    const branch = await startBranch(deps.repo, issue.key);
    try {
      await attemptFix(issue, deps, branch, result);
    } finally {
      await leaveBranch(deps.repo, branch, result.status === "fixed" ? "HEAD" : branch.baseCommit);
    }
  } catch (error) {
    result.status = "error";
    result.reason = error instanceof Error ? error.message : String(error);
  }
  return result;
}

export function buildPrompt(issue: SonarIssue): string {
  const file = issue.component.slice(issue.component.lastIndexOf(":") + 1);
  return [
    "Fix one SonarQube issue in this repository.",
    "",
    `Issue: ${issue.key}`,
    `Rule: ${issue.rule}`,
    `Location: ${issue.line === undefined ? file : `${file}:${issue.line}`}`,
    `Message: ${issue.message}`,
    "",
    "Make the minimal change, keep tests passing, do not touch unrelated code.",
    "Fix the cause: do not suppress the rule or weaken the tests. Do not commit or switch branches."
  ].join("\n");
}

async function attemptFix(issue: SonarIssue, deps: FixDeps, branch: Branch, result: FixResult): Promise<void> {
  const { repo } = deps;
  const tirion = await runTirion({ repo, prompt: buildPrompt(issue), outFile: result.tirionLog }, deps);
  result.attempts = tirion.attempts;
  if (tirion.status !== "fixed") {
    result.status = tirion.status;
    result.reason = `Tirion exited ${tirion.exitCode ?? "abnormally"}: ${lastLine(tirion.output)}`;
    return;
  }

  if ((await currentBranch(repo)) !== branch.name) {
    throw new Error(`Tirion left ${branch.name}`);
  }
  // Folds in anything Tirion committed itself, so that a fix is always one commit.
  await git(repo, "reset", "--quiet", "--soft", branch.baseCommit);
  // Staged before the tests run, so that files they write are not committed.
  await git(repo, "add", "--all");
  if ((await git(repo, "diff", "--cached", "--name-only")) === "") {
    result.status = "failed";
    result.reason = "Tirion exited 0 but changed nothing";
    return;
  }

  const tests = await run("npm", ["test"], { cwd: repo, timeoutMs: TEST_TIMEOUT_MS });
  result.testOutput = tests.output;
  if (tests.exitCode !== 0) {
    result.status = "failed";
    result.reason = `npm test exited ${tests.exitCode ?? "abnormally"}`;
    return;
  }
  await git(repo, "commit", "--quiet", "--message", `Fix ${issue.rule} (${issue.key})`, "--message", issue.message);
  result.status = "fixed";
}

type Branch = { name: string; baseBranch: string; baseCommit: string };

async function startBranch(repo: string, key: string): Promise<Branch> {
  if (!/^[\w-]+$/.test(key)) {
    throw new Error(`unexpected issue key "${key}"`);
  }
  // Resetting a failed fix would destroy uncommitted work.
  if ((await git(repo, "status", "--porcelain")) !== "") {
    throw new Error(`${repo} has uncommitted changes`);
  }
  const name = `${BRANCH_PREFIX}${key}`;
  const baseBranch = await currentBranch(repo);
  if (baseBranch.startsWith(BRANCH_PREFIX)) {
    throw new Error(`${repo} is still on ${baseBranch}; switch to its main branch first`);
  }
  const baseCommit = await git(repo, "rev-parse", "HEAD");

  const existing = await tryGit(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${name}`);
  if (existing.exitCode === 0 && (await git(repo, "rev-list", "--count", `HEAD..refs/heads/${name}`)) !== "0") {
    throw new Error(`${name} already has a fix that is not merged`);
  }
  await git(repo, "switch", "--quiet", "--force-create", name);
  return { name, baseBranch, baseCommit };
}

/** Points the branch at `commit`, drops everything uncommitted and returns to the base branch. */
async function leaveBranch(repo: string, branch: Branch, commit: string): Promise<void> {
  await git(repo, "switch", "--quiet", "--discard-changes", "--force-create", branch.name, commit);
  await git(repo, "clean", "--quiet", "-d", "--force");
  await git(repo, "switch", "--quiet", branch.baseBranch);
}

function currentBranch(repo: string): Promise<string> {
  return git(repo, "symbolic-ref", "--short", "HEAD");
}

function lastLine(output: string): string {
  return output.trim().split("\n").at(-1) ?? "";
}

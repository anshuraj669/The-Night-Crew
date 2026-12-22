import { branchName, fixIssue, type FixDeps } from "./fix.js";
import { fetchIssues, type SonarIssue } from "./sonar.js";
import { defaultTirionDeps } from "./tirion.js";
import { rankIssues } from "./triage.js";
import { createFakeSonar, verifyFix, type VerifyDeps } from "./verify.js";
import { prepareWorkspace } from "./workspace.js";

export type CrewResult = {
  key: string;
  /**
   * verified: SonarQube confirmed the fix. flagged: a fix is on the branch but still not verified
   * after a retry. failed: no fix was made. error: something broke, so the outcome is unknown.
   */
  status: "verified" | "flagged" | "failed" | "error";
  branch: string;
  /** Tirion runs made, counting every retry. */
  attempts: number;
  /** What each step found, in order. */
  reasons: string[];
  /** Path of the last Tirion run's final message. */
  tirionLog: string;
};

export type CrewDeps = FixDeps & VerifyDeps;

/** Triages, then fixes and verifies the topN riskiest open issues one after another. */
export async function runCrew(
  topN: number,
  deps: Partial<CrewDeps> & { signal?: AbortSignal } = {}
): Promise<CrewResult[]> {
  const issues = rankIssues(await fetchIssues(), topN);
  const repo = deps.repo ?? (await prepareWorkspace());
  const fakeSonar = process.env.DRY_RUN === "1" ? await createFakeSonar() : {};
  const crewDeps: CrewDeps = { ...(await defaultTirionDeps()), ...fakeSonar, ...deps, repo };

  const results: CrewResult[] = [];
  for (const issue of issues) {
    if (deps.signal?.aborted) {
      break;
    }
    results.push(await fixAndVerify(issue, crewDeps));
  }
  return results;
}

/** Fixes one issue and verifies it, with one more fix attempt if SonarQube is not satisfied. */
export async function fixAndVerify(issue: SonarIssue, deps: CrewDeps): Promise<CrewResult> {
  const branch = branchName(issue.key);
  const first = await fixIssue(issue, deps);
  const result: CrewResult = {
    key: issue.key,
    status: "error",
    branch,
    attempts: first.attempts,
    reasons: [],
    tirionLog: first.tirionLog
  };
  if (first.status !== "fixed") {
    result.status = first.status;
    result.reasons.push(first.reason ?? "fix failed");
    return result;
  }

  try {
    const check = await verifyFix(issue, branch, deps);
    result.reasons.push(check.reason);
    if (check.verified) {
      result.status = "verified";
      return result;
    }

    const retry = await fixIssue(issue, deps, check.reason);
    result.attempts += retry.attempts;
    result.tirionLog = retry.tirionLog;
    if (retry.status !== "fixed") {
      // The first fix is still on the branch for a person to look at.
      result.status = "flagged";
      result.reasons.push(`retry: ${retry.reason ?? "fix failed"}`);
      return result;
    }

    const recheck = await verifyFix(issue, branch, deps);
    result.reasons.push(`retry: ${recheck.reason}`);
    result.status = recheck.verified ? "verified" : "flagged";
  } catch (error) {
    result.status = "error";
    result.reasons.push(`verification: ${error instanceof Error ? error.message : String(error)}`);
  }
  return result;
}

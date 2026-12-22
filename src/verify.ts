import { readFile } from "node:fs/promises";
import path from "node:path";
import { branchName } from "./fix.js";
import { runScan, type Scanner } from "./scan.js";
import {
  getIssueStatus,
  getQualityGate,
  isStillReported,
  type FailedCondition,
  type IssueStatus,
  type QualityGate,
  type SonarIssue
} from "./sonar.js";
import { PROJECT_ROOT } from "./workspace.js";

export type SonarChecks = {
  getIssueStatus: typeof getIssueStatus;
  getQualityGate: typeof getQualityGate;
  isStillReported: typeof isStillReported;
};

export type VerifyDeps = {
  repo: string;
  scan?: Scanner;
  sonar?: SonarChecks;
};

export type VerifyResult = {
  key: string;
  verified: boolean;
  issueStatus: IssueStatus;
  gate: QualityGate;
  reason: string;
};

const LIVE_CHECKS: SonarChecks = { getIssueStatus, getQualityGate, isStillReported };

/**
 * Scans the issue's fix branch and checks that the issue is gone and the quality gate passes.
 * Throws when SonarQube gives no answer, which says nothing about the fix.
 */
export async function verifyFix(issue: SonarIssue, branch: string, deps: VerifyDeps): Promise<VerifyResult> {
  const { repo, scan = runScan, sonar = LIVE_CHECKS } = deps;
  await scan(repo, branch);

  let issueStatus = await sonar.getIssueStatus(issue.key, branch);
  if (issueStatus === "not-found" && (await sonar.isStillReported(issue, branch))) {
    issueStatus = "open";
  }
  const gate = await sonar.getQualityGate(branch);
  return {
    key: issue.key,
    verified: issueStatus !== "open" && gate.status !== "ERROR",
    issueStatus,
    gate,
    reason: `${describeIssue(issue, issueStatus)}; ${describeGate(gate)}`
  };
}

function describeIssue(issue: SonarIssue, status: IssueStatus): string {
  if (status === "open") {
    return `SonarQube still reports ${issue.rule} in ${issue.component}: ${issue.message}`;
  }
  return status === "resolved" ? "issue is resolved" : "issue is no longer reported";
}

function describeGate({ status, failedConditions }: QualityGate): string {
  if (status === "OK") {
    return "quality gate passed";
  }
  if (status === "NONE") {
    return "no quality gate result (treated as passed)";
  }
  return `quality gate failed: ${failedConditions.map(describeCondition).join(", ") || "no details"}`;
}

function describeCondition({ metric, comparator, threshold, actual }: FailedCondition): string {
  const limit = comparator === "LT" ? "at least" : comparator === "GT" ? "at most" : comparator;
  return `${metric} is ${actual}, must be ${limit} ${threshold}`;
}

type FakeAnswer = { issueStatus: IssueStatus; gate: QualityGate };

/**
 * An offline stand-in for the scanner and SonarQube. fixtures/sonar-verify.json lists what each
 * issue's branch shows after its first scan, its second, and so on.
 */
export async function createFakeSonar(): Promise<{ scan: Scanner; sonar: SonarChecks }> {
  const source = await readFile(path.join(PROJECT_ROOT, "fixtures/sonar-verify.json"), "utf8");
  const answers = new Map(
    Object.entries(JSON.parse(source) as Record<string, FakeAnswer[]>).map(([key, list]) => [branchName(key), list])
  );
  const scans = new Map<string, number>();

  const answer = (branch: string): FakeAnswer => {
    const scanCount = scans.get(branch) ?? 0;
    const found = answers.get(branch)?.[scanCount - 1];
    if (!found) {
      throw new Error(`no fake SonarQube answer for ${branch}, scan ${scanCount}`);
    }
    return found;
  };
  return {
    scan: async (_repo, branch) => {
      scans.set(branch, (scans.get(branch) ?? 0) + 1);
    },
    sonar: {
      getIssueStatus: async (_key, branch) => answer(branch).issueStatus,
      getQualityGate: async (branch) => answer(branch).gate,
      isStillReported: async () => false
    }
  };
}

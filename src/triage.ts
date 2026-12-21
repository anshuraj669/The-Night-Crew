import type { SonarIssue } from "./sonar.js";

export type RankedIssue = SonarIssue & { score: number };

const TYPE_WEIGHT: Readonly<Record<string, number>> = {
  VULNERABILITY: 3,
  BUG: 2,
  CODE_SMELL: 1
};

const SEVERITY_WEIGHT: Readonly<Record<string, number>> = {
  BLOCKER: 5,
  CRITICAL: 4,
  MAJOR: 3,
  MINOR: 2,
  INFO: 1
};

/** Type outweighs severity: any vulnerability ranks above any bug. Unknown values count as 0. */
function scoreIssue(issue: SonarIssue): number {
  return (TYPE_WEIGHT[issue.type] ?? 0) * 10 + (SEVERITY_WEIGHT[issue.severity] ?? 0);
}

/** The topN riskiest issues, highest score first, ties ordered by key. Does not modify the input. */
export function rankIssues(issues: readonly SonarIssue[], topN: number): RankedIssue[] {
  if (!Number.isInteger(topN) || topN < 0) {
    throw new RangeError(`topN must be a non-negative integer, got ${topN}`);
  }
  return issues
    .map((issue) => ({ ...issue, score: scoreIssue(issue) }))
    .sort((a, b) => b.score - a.score || compareKeys(a.key, b.key))
    .slice(0, topN);
}

// Not localeCompare: its order depends on the machine's locale.
function compareKeys(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

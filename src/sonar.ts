import { readFile } from "node:fs/promises";

export type SonarIssue = {
  key: string;
  rule: string;
  severity: string;
  type: string;
  component: string;
  /** Absent for issues raised on a whole file or project. */
  line?: number;
  message: string;
  status?: string;
  impacts?: { softwareQuality: string; severity: string }[];
};

export type IssueStatus = "open" | "resolved" | "not-found";

export type FailedCondition = { metric: string; comparator: string; threshold: string; actual: string };

export type QualityGate = {
  /** NONE when the project or branch has no gate result. */
  status: "OK" | "ERROR" | "NONE";
  failedConditions: FailedCondition[];
};

export type AnalysisTask = { status: string; errorMessage?: string };

type SearchResponse = {
  issues: SonarIssue[];
  paging?: { total: number };
};

const DEFAULT_HOST_URL = "https://sonarqube.us";
const SEARCH_PATH = "/api/issues/search";
const FIXTURE_URL = new URL("../fixtures/sample-issues.json", import.meta.url);
const PAGE_SIZE = 500;
// The API refuses to page past its first 10,000 results.
const MAX_PAGES = 20;
const REQUEST_TIMEOUT_MS = 30_000;

/** Open issues for SONAR_PROJECT, or the bundled fixture when DRY_RUN=1. */
export async function fetchIssues(): Promise<SonarIssue[]> {
  if (process.env.DRY_RUN === "1") {
    return parseResponse(JSON.parse(await readFile(FIXTURE_URL, "utf8"))).issues;
  }

  const project = sonarProject();
  const issues: SonarIssue[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const body = await searchIssues({
      componentKeys: project,
      resolved: "false",
      ps: String(PAGE_SIZE),
      p: String(page)
    });
    issues.push(...body.issues);
    if (body.issues.length === 0 || issues.length >= (body.paging?.total ?? 0)) {
      break;
    }
  }
  return issues;
}

/** Looks one issue up by key on a branch. */
export async function getIssueStatus(issueKey: string, branch: string): Promise<IssueStatus> {
  const { issues } = await searchIssues({ issues: issueKey, branch });
  const issue = issues.find(({ key }) => key === issueKey);
  if (!issue) {
    return "not-found";
  }
  // Anything unfamiliar counts as open, so that it is never taken for a fix.
  return issue.status === "RESOLVED" || issue.status === "CLOSED" ? "resolved" : "open";
}

/**
 * Whether the branch has as many open issues of this rule in this file as the main branch does.
 * Finds an issue that SonarQube gave a new key when it copied it to the branch.
 */
export async function isStillReported(issue: SonarIssue, branch: string): Promise<boolean> {
  const query = { componentKeys: issue.component, rules: issue.rule, resolved: "false" };
  const onBranch = countIssues(await searchIssues({ ...query, branch }));
  return onBranch > 0 && onBranch >= countIssues(await searchIssues(query));
}

export async function getQualityGate(branch: string): Promise<QualityGate> {
  const path = "/api/qualitygates/project_status";
  const body = (await getJson(path, { projectKey: sonarProject(), branch })) as {
    projectStatus?: {
      status?: string;
      conditions?: {
        status: string;
        metricKey: string;
        comparator?: string;
        errorThreshold?: string;
        actualValue?: string;
      }[];
    };
  } | null;
  const status = body?.projectStatus?.status;
  if (status !== "OK" && status !== "ERROR" && status !== "NONE") {
    throw new TypeError(`SonarQube returned an unexpected quality gate status: ${status}`);
  }
  const conditions = body?.projectStatus?.conditions ?? [];
  return {
    status,
    failedConditions: conditions
      .filter((condition) => condition.status === "ERROR")
      .map((condition) => ({
        metric: condition.metricKey,
        comparator: condition.comparator ?? "",
        threshold: condition.errorThreshold ?? "",
        actual: condition.actualValue ?? ""
      }))
  };
}

/** The state of a background analysis task, e.g. PENDING, IN_PROGRESS, SUCCESS or FAILED. */
export async function getAnalysisTask(id: string): Promise<AnalysisTask> {
  const body = (await getJson("/api/ce/task", { id })) as { task?: Partial<AnalysisTask> } | null;
  if (!body?.task?.status) {
    throw new TypeError("SonarQube returned no analysis task");
  }
  return { status: body.task.status, errorMessage: body.task.errorMessage };
}

/** LONG or SHORT, or undefined when SonarQube does not know the branch. */
export async function getBranchType(branch: string): Promise<string | undefined> {
  const body = (await getJson("/api/project_branches/list", { project: sonarProject() })) as {
    branches?: { name: string; type?: string }[];
  } | null;
  return body?.branches?.find(({ name }) => name === branch)?.type;
}

export function sonarHostUrl(): string {
  return process.env.SONAR_HOST_URL || DEFAULT_HOST_URL;
}

export function sonarOrg(): string {
  return process.env.SONAR_ORG || "anshuraj669";
}

export function sonarProject(): string {
  return requireEnv("SONAR_PROJECT");
}

export function sonarToken(): string {
  return requireEnv("SONAR_TOKEN");
}

async function searchIssues(params: Record<string, string>): Promise<SearchResponse> {
  return parseResponse(await getJson(SEARCH_PATH, params));
}

function countIssues(body: SearchResponse): number {
  return body.paging?.total ?? body.issues.length;
}

async function getJson(path: string, params: Record<string, string>): Promise<unknown> {
  const url = new URL(path, sonarHostUrl());
  url.search = new URLSearchParams(params).toString();

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${sonarToken()}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (!response.ok) {
    throw new Error(`SonarQube ${path} failed: HTTP ${response.status}`);
  }
  return response.json();
}

function parseResponse(body: unknown): SearchResponse {
  const candidate = body as Partial<SearchResponse> | null;
  if (!Array.isArray(candidate?.issues)) {
    throw new TypeError("SonarQube issue search returned no issues array");
  }
  return { issues: candidate.issues, paging: candidate.paging };
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set (set DRY_RUN=1 to use the sample issues)`);
  }
  return value;
}

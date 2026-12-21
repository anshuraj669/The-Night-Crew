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
  impacts?: { softwareQuality: string; severity: string }[];
};

type SearchResponse = {
  issues: SonarIssue[];
  paging?: { total: number };
};

const SEARCH_URL = "https://sonarqube.us/api/issues/search";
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

  const project = requireEnv("SONAR_PROJECT");
  const token = requireEnv("SONAR_TOKEN");
  const issues: SonarIssue[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const body = await fetchPage(project, token, page);
    issues.push(...body.issues);
    if (body.issues.length === 0 || issues.length >= (body.paging?.total ?? 0)) {
      break;
    }
  }
  return issues;
}

async function fetchPage(project: string, token: string, page: number): Promise<SearchResponse> {
  const url = new URL(SEARCH_URL);
  url.search = new URLSearchParams({
    componentKeys: project,
    resolved: "false",
    ps: String(PAGE_SIZE),
    p: String(page)
  }).toString();

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (!response.ok) {
    throw new Error(`SonarQube issue search failed: HTTP ${response.status}`);
  }
  return parseResponse(await response.json());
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

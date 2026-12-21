import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { ToolExecutionContext } from "@future-agi/omega-core";
import { fetchIssues, type SonarIssue } from "../src/sonar.js";
import { triageTool } from "../src/tools/triage-tool.js";
import { rankIssues } from "../src/triage.js";

const realFetch = globalThis.fetch;
const realEnv = { ...process.env };

beforeEach(() => {
  process.env.DRY_RUN = "1";
  globalThis.fetch = async () => {
    throw new Error("unexpected network call");
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  process.env = { ...realEnv };
});

function issue(key: string, type: string, severity: string): SonarIssue {
  return { key, type, severity, rule: "typescript:S1", component: "demo:src/a.ts", message: "m" };
}

function keys(issues: readonly { key: string }[]): string[] {
  return issues.map(({ key }) => key);
}

function useLiveEnv(): void {
  process.env.DRY_RUN = "0";
  process.env.SONAR_PROJECT = "my org:repo";
  process.env.SONAR_TOKEN = "test-token";
}

test("ranks by type before severity", () => {
  const ranked = rankIssues(
    [issue("a", "CODE_SMELL", "BLOCKER"), issue("b", "BUG", "BLOCKER"), issue("c", "VULNERABILITY", "INFO")],
    3
  );
  assert.deepEqual(keys(ranked), ["c", "b", "a"]);
});

test("ranks every severity in order within a type", () => {
  const severities = ["INFO", "MAJOR", "BLOCKER", "MINOR", "CRITICAL"];
  const ranked = rankIssues(severities.map((severity) => issue(severity, "BUG", severity)), 5);
  assert.deepEqual(keys(ranked), ["BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"]);
});

test("breaks ties by key whatever the input order, without modifying the input", () => {
  const input = [issue("b", "BUG", "MAJOR"), issue("c", "BUG", "MAJOR"), issue("a", "BUG", "MAJOR")];
  assert.deepEqual(keys(rankIssues(input, 3)), ["a", "b", "c"]);
  assert.deepEqual(keys(rankIssues([...input].reverse(), 3)), ["a", "b", "c"]);
  assert.deepEqual(keys(input), ["b", "c", "a"]);
});

test("ranks unknown types and severities last", () => {
  const ranked = rankIssues([issue("a", "NEW_TYPE", "NEW"), issue("b", "CODE_SMELL", "INFO")], 2);
  assert.deepEqual(keys(ranked), ["b", "a"]);
});

test("limits to topN and rejects an invalid topN", () => {
  const input = [issue("a", "BUG", "MAJOR"), issue("b", "BUG", "MINOR")];
  assert.deepEqual(keys(rankIssues(input, 1)), ["a"]);
  assert.equal(rankIssues(input, 0).length, 0);
  assert.equal(rankIssues(input, 10).length, 2);
  for (const topN of [-1, 1.5, Number.NaN]) {
    assert.throws(() => rankIssues(input, topN), RangeError);
  }
});

test("DRY_RUN=1 ranks the fixture offline", async () => {
  const issues = await fetchIssues();
  assert.deepEqual(new Set(issues.map(({ type }) => type)), new Set(["BUG", "VULNERABILITY", "CODE_SMELL"]));
  assert.deepEqual(
    keys(rankIssues(issues, issues.length)),
    [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `AZsample-000${n}`)
  );
});

test("live mode sends the token and collects every page", async () => {
  useLiveEnv();
  const requests: URL[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push(url);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-token");
    const page = url.searchParams.get("p");
    return Response.json({ paging: { total: 2 }, issues: [issue(`page-${page}`, "BUG", "MAJOR")] });
  };

  assert.deepEqual(keys(await fetchIssues()), ["page-1", "page-2"]);
  assert.equal(requests.length, 2);
  assert.equal(`${requests[0]?.origin}${requests[0]?.pathname}`, "https://sonarqube.us/api/issues/search");
  assert.equal(requests[0]?.searchParams.get("componentKeys"), "my org:repo");
  assert.equal(requests[0]?.searchParams.get("resolved"), "false");
});

test("live mode reports missing settings, HTTP errors and malformed bodies", async () => {
  useLiveEnv();
  globalThis.fetch = async () => new Response("no", { status: 401 });
  await assert.rejects(fetchIssues(), /HTTP 401/);
  globalThis.fetch = async () => Response.json({ errors: [] });
  await assert.rejects(fetchIssues(), /no issues array/);
  delete process.env.SONAR_TOKEN;
  await assert.rejects(fetchIssues(), /SONAR_TOKEN is not set/);
});

test("triage tool returns the top issues", async () => {
  const context = {} as ToolExecutionContext;
  const result = await triageTool.execute({ topN: 2 }, context);
  assert.equal(result.totalOpen, 8);
  assert.deepEqual(keys(result.issues), ["AZsample-0001", "AZsample-0002"]);
  assert.equal((await triageTool.execute({}, context)).issues.length, 5);
});

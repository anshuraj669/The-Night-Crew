import { jsonObjectSchema, tool } from "@future-agi/omega-core";
import { fetchIssues } from "../sonar.js";
import { rankIssues } from "../triage.js";

export const DEFAULT_TOP_N = 5;

export const triageTool = tool({
  name: "triage_issues",
  description: "Fetch the target repo's open SonarQube issues and return the riskiest ones, highest risk first.",
  inputSchema: jsonObjectSchema(
    {
      topN: {
        type: "integer",
        minimum: 1,
        description: `How many issues to return (default ${DEFAULT_TOP_N}).`
      }
    },
    { required: [] }
  ),
  annotations: {
    title: "Triage Issues",
    readOnly: true,
    destructive: false,
    idempotent: true,
    risk: "low"
  },
  async execute(input: { topN?: number }) {
    const issues = await fetchIssues();
    const ranked = rankIssues(issues, input.topN ?? DEFAULT_TOP_N);
    return {
      totalOpen: issues.length,
      issues: ranked.map((issue) => ({
        key: issue.key,
        rule: issue.rule,
        type: issue.type,
        severity: issue.severity,
        score: issue.score,
        component: issue.component,
        line: issue.line ?? null,
        message: issue.message,
        impacts: issue.impacts ?? []
      }))
    };
  }
});

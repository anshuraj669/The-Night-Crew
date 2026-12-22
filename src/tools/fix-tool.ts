import { jsonObjectSchema, tool } from "@future-agi/omega-core";
import { fixTopIssues } from "../fix.js";

// Each issue can take ten minutes, so the default is lower than triage's.
export const DEFAULT_FIX_COUNT = 3;

export const fixTool = tool({
  name: "fix_issues",
  description:
    "Fix the riskiest open SonarQube issues in the target repo with Tirion, each on its own night-crew/<key> branch. Fixes that pass the repo's tests are committed; others are reset.",
  inputSchema: jsonObjectSchema(
    {
      topN: {
        type: "integer",
        minimum: 1,
        description: `How many issues to fix (default ${DEFAULT_FIX_COUNT}).`
      }
    },
    { required: [] }
  ),
  annotations: {
    title: "Fix Issues",
    readOnly: false,
    destructive: false,
    idempotent: false,
    risk: "medium"
  },
  async execute(input: { topN?: number }, context) {
    const results = await fixTopIssues(input.topN ?? DEFAULT_FIX_COUNT, { signal: context.signal });
    return {
      fixed: results.filter(({ status }) => status === "fixed").length,
      results: results.map((result) => ({ ...result, reason: result.reason ?? null }))
    };
  }
});

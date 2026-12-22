import { jsonObjectSchema, tool } from "@future-agi/omega-core";
import { runCrew } from "../crew.js";
import { DEFAULT_FIX_COUNT } from "./fix-tool.js";

export const crewTool = tool({
  name: "run_crew",
  description:
    "Fix the riskiest open SonarQube issues in the target repo, each on its own night-crew/<key> branch, and verify each fix with a SonarQube scan. An unverified fix is retried once, then flagged for a person.",
  inputSchema: jsonObjectSchema(
    {
      topN: {
        type: "integer",
        minimum: 1,
        description: `How many issues to handle (default ${DEFAULT_FIX_COUNT}).`
      }
    },
    { required: [] }
  ),
  annotations: {
    title: "Run Crew",
    readOnly: false,
    destructive: false,
    idempotent: false,
    risk: "medium"
  },
  async execute(input: { topN?: number }, context) {
    const results = await runCrew(input.topN ?? DEFAULT_FIX_COUNT, { signal: context.signal });
    return {
      verified: results.filter(({ status }) => status === "verified").length,
      flagged: results.filter(({ status }) => status === "flagged").length,
      results
    };
  }
});

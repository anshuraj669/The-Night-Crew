import path from "node:path";
import { fixTopIssues } from "./fix.js";
import { DEFAULT_FIX_COUNT } from "./tools/fix-tool.js";

const results = await fixTopIssues(Number(process.argv[2] ?? DEFAULT_FIX_COUNT));

console.table(
  results.map(({ key, status, attempts, tirionLog, reason }) => ({
    key,
    status,
    attempts,
    log: path.relative(process.cwd(), tirionLog),
    reason: reason ?? ""
  }))
);
if (results.some(({ status }) => status === "error")) {
  process.exitCode = 1;
}

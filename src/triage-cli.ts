import { fetchIssues } from "./sonar.js";
import { DEFAULT_TOP_N } from "./tools/triage-tool.js";
import { rankIssues } from "./triage.js";

const topN = Number(process.argv[2] ?? DEFAULT_TOP_N);
const issues = await fetchIssues();
const ranked = rankIssues(issues, topN);

console.log(`Top ${ranked.length} of ${issues.length} open issues`);
for (const [index, issue] of ranked.entries()) {
  const location = issue.line === undefined ? issue.component : `${issue.component}:${issue.line}`;
  console.log(`${index + 1}. [${issue.score}] ${issue.type} ${issue.severity} ${issue.key} ${issue.rule}`);
  console.log(`   ${location} - ${issue.message}`);
}

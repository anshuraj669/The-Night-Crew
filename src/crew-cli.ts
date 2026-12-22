import { runCrew } from "./crew.js";
import { DEFAULT_FIX_COUNT } from "./tools/fix-tool.js";

const results = await runCrew(Number(process.argv[2] ?? DEFAULT_FIX_COUNT));

console.table(results.map(({ key, status, attempts, branch }) => ({ key, status, attempts, branch })));
// Below the table, because reasons are too long for a column.
for (const { key, reasons } of results) {
  console.log(`${key}:`);
  for (const reason of reasons) {
    console.log(`  - ${reason}`);
  }
}
if (results.some(({ status }) => status === "error")) {
  process.exitCode = 1;
}

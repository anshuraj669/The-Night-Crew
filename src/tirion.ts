import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { run, type RunResult } from "./process.js";
import { PROJECT_ROOT } from "./workspace.js";

export type TirionRequest = {
  repo: string;
  prompt: string;
  /** Absolute path for Tirion's final message. */
  outFile: string;
  timeoutSec?: number;
};

/** Makes one attempt and reports its exit code. */
export type TirionRunner = (request: TirionRequest) => Promise<RunResult>;

export type TirionDeps = {
  runner?: TirionRunner;
  sleep?: (ms: number) => Promise<unknown>;
};

export type TirionResult = RunResult & {
  status: "fixed" | "failed" | "error";
  attempts: number;
};

const DEFAULT_TIMEOUT_SEC = 600;
// Tirion enforces --timeout itself; this only catches one that hangs.
const KILL_GRACE_SEC = 30;
const PROVIDER_DROPPED = 75;
const RETRY_DELAYS_MS = [2_000, 5_000];

export function tirionArgs(request: TirionRequest): string[] {
  return [
    "--cd",
    request.repo,
    "--prompt",
    request.prompt,
    "--access",
    "workspace",
    "--timeout",
    String(request.timeoutSec ?? DEFAULT_TIMEOUT_SEC),
    "-o",
    request.outFile
  ];
}

export const spawnTirion: TirionRunner = (request) =>
  run("tirion", tirionArgs(request), {
    cwd: request.repo,
    timeoutMs: ((request.timeoutSec ?? DEFAULT_TIMEOUT_SEC) + KILL_GRACE_SEC) * 1000
  });

/** Runs Tirion on one task, retrying when the model provider dropped. */
export async function runTirion(request: TirionRequest, deps: TirionDeps = {}): Promise<TirionResult> {
  const { runner = spawnTirion, sleep = delay } = deps;
  await mkdir(path.dirname(request.outFile), { recursive: true });

  let result = await runner(request);
  let attempts = 1;
  for (const ms of RETRY_DELAYS_MS) {
    if (result.exitCode !== PROVIDER_DROPPED) {
      break;
    }
    await sleep(ms);
    result = await runner(request);
    attempts += 1;
  }
  return { ...result, status: statusOf(result.exitCode), attempts };
}

function statusOf(exitCode: number | null): TirionResult["status"] {
  if (exitCode === 0) {
    return "fixed";
  }
  return exitCode === 1 ? "failed" : "error";
}

/** The fake runner without waits when DRY_RUN=1, otherwise the real one. */
export async function defaultTirionDeps(): Promise<TirionDeps> {
  return process.env.DRY_RUN === "1" ? { runner: await createFakeRunner(), sleep: async () => {} } : {};
}

type Edit = { file: string; find: string; replace: string };

/**
 * An offline stand-in for Tirion. fixtures/tirion-results.json lists each issue's exit codes, one
 * per attempt; on each 0 it makes that issue's next edit from fixtures/tirion-edits.json.
 */
export async function createFakeRunner(): Promise<TirionRunner> {
  const results = await readFixture<Record<string, number[]>>("tirion-results.json");
  const edits = await readFixture<Record<string, Edit[]>>("tirion-edits.json");
  const attempts = new Map<string, number>();

  return async ({ repo, prompt, outFile }) => {
    const key = /^Issue: (\S+)$/m.exec(prompt)?.[1] ?? "";
    const attempt = attempts.get(key) ?? 0;
    attempts.set(key, attempt + 1);

    const exitCode = results[key]?.[attempt];
    if (exitCode === undefined) {
      return { exitCode: null, output: `no fake result for "${key}", attempt ${attempt + 1}` };
    }
    const editIndex = results[key]?.slice(0, attempt).filter((code) => code === 0).length ?? 0;
    const edit = edits[key]?.[editIndex];
    if (exitCode === 0 && edit) {
      const file = path.join(repo, edit.file);
      const source = await readFile(file, "utf8");
      await writeFile(file, source.replace(edit.find, () => edit.replace));
    }
    const output = `Fake Tirion run for ${key}: exit ${exitCode}\n`;
    await writeFile(outFile, output);
    return { exitCode, output };
  };
}

async function readFixture<T>(name: string): Promise<T> {
  return JSON.parse(await readFile(path.join(PROJECT_ROOT, "fixtures", name), "utf8")) as T;
}

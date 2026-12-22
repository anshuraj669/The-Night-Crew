import { spawn, type ChildProcess } from "node:child_process";

export type RunResult = {
  /** null when the program could not start or was killed by a signal. */
  exitCode: number | null;
  /** stdout and stderr interleaved, last part only when long. */
  output: string;
};

export type RunOptions = {
  cwd: string;
  timeoutMs: number;
  /** Added to the inherited environment; the only way to pass on a hidden variable. */
  env?: Readonly<Record<string, string>>;
};

const MAX_OUTPUT_CHARS = 20_000;
// Tirion leaves a trace uploader running that can hold its output pipes open after it exits.
const PIPE_GRACE_MS = 1_000;

const HIDDEN_ENV = [
  // Target repo code and the fixing agent have no use for Night Crew's credentials.
  "SONAR_TOKEN",
  "SLACK_WEBHOOK_URL",
  // Set inside git hooks; they would point git at the wrong repository.
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  // Set inside `node --test`; it changes how a nested `node --test` reports.
  "NODE_TEST_CONTEXT"
];

/** Runs a program without a shell. Never rejects: failures to start are reported in the result. */
export function run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
  const env = { ...process.env };
  for (const name of HIDDEN_ENV) {
    delete env[name];
  }
  Object.assign(env, options.env);

  return new Promise((resolve) => {
    let output = "";
    const append = (chunk: string): void => {
      output = (output + chunk).slice(-MAX_OUTPUT_CHARS);
    };
    const child = spawn(command, args, {
      cwd: options.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group, so that a timeout also stops what it started (npm's test runner).
      detached: true
    });
    const killTimer = setTimeout(() => {
      append(`\n${command} timed out after ${options.timeoutMs} ms`);
      killGroup(child);
    }, options.timeoutMs);

    // Ctrl+C no longer reaches a separate group by itself: stop it, then stop as usual.
    const interrupt = (signal: NodeJS.Signals): void => {
      killGroup(child);
      release();
      process.kill(process.pid, signal);
    };
    const release = (): void => {
      clearTimeout(killTimer);
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
    };
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);

    child.stdout.setEncoding("utf8").on("data", append);
    child.stderr.setEncoding("utf8").on("data", append);
    child.on("error", (error) => {
      release();
      append(error.message);
      resolve({ exitCode: null, output });
    });
    child.on("exit", (exitCode) => {
      release();
      const finish = (): void => {
        clearTimeout(pipeTimer);
        child.stdout.destroy();
        child.stderr.destroy();
        resolve({ exitCode, output });
      };
      const pipeTimer = setTimeout(finish, PIPE_GRACE_MS);
      child.once("close", finish);
    });
  });
}

function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) {
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // It has already exited.
  }
}

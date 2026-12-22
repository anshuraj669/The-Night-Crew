import path from "node:path";
import { run, type RunResult } from "./process.js";

const GIT_TIMEOUT_MS = 60_000;

// Commits are the crew's own, so they do not use the person's name or signing key.
const IDENTITY = [
  "-c",
  "user.name=Night Crew",
  "-c",
  "user.email=night-crew@localhost",
  "-c",
  "commit.gpgsign=false"
];

/** Runs git in `repo` and returns its result, whatever the exit code. */
export function tryGit(repo: string, ...args: string[]): Promise<RunResult> {
  return run("git", [...IDENTITY, ...args], {
    cwd: repo,
    timeoutMs: GIT_TIMEOUT_MS,
    // If `repo` has no .git of its own, fail instead of acting on a repository around it.
    env: { GIT_CEILING_DIRECTORIES: path.dirname(repo) }
  });
}

/** The checked-out branch's name; throws when HEAD is detached. */
export function currentBranch(repo: string): Promise<string> {
  return git(repo, "symbolic-ref", "--short", "HEAD");
}

/** Runs git in `repo`, returns its trimmed output and throws when it fails. */
export async function git(repo: string, ...args: string[]): Promise<string> {
  const { exitCode, output } = await tryGit(repo, ...args);
  if (exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${output.trim()}`);
  }
  return output.trim();
}

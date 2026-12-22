import { existsSync } from "node:fs";
import { cp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "./git.js";

export const PROJECT_ROOT = fileURLToPath(new URL("..", import.meta.url));

const DEMO_SOURCE = path.join(PROJECT_ROOT, "fixtures/demo-repo");
// Marks a repo as a demo copy, so that only those are ever deleted.
const DEMO_MARKER = ".git/night-crew-demo";

/** TARGET_REPO, relative to the project root; ./demo-repo by default. */
export function targetRepo(): string {
  return path.resolve(PROJECT_ROOT, process.env.TARGET_REPO || "demo-repo");
}

/**
 * Returns the repo to fix. A missing one is created from fixtures/demo-repo, and an earlier demo
 * copy is replaced by a fresh one. Any other existing directory is returned untouched.
 */
export async function prepareWorkspace(repo = targetRepo()): Promise<string> {
  if (existsSync(repo)) {
    if (!existsSync(path.join(repo, DEMO_MARKER))) {
      if (!existsSync(path.join(repo, ".git"))) {
        throw new Error(`${repo} exists but is not the top of a git repository`);
      }
      return realpath(repo);
    }
    await rm(repo, { recursive: true });
  }

  await mkdir(path.dirname(repo), { recursive: true });
  await cp(DEMO_SOURCE, repo, {
    recursive: true,
    filter: (source) => path.basename(source) !== "node_modules"
  });
  // Lets the demo's tests run offline, wherever the copy is.
  await symlink(path.join(PROJECT_ROOT, "node_modules"), path.join(repo, "node_modules"));
  await git(repo, "init", "--quiet", "--initial-branch=main");
  await writeFile(path.join(repo, DEMO_MARKER), "");
  await git(repo, "add", "--all");
  await git(repo, "commit", "--quiet", "--message", "Initial commit");
  return realpath(repo);
}

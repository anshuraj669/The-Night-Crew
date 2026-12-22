export type JobStatus = "pending" | "done" | "failed";

export type PollOptions = {
  maxAttempts: number;
  delayMs: number;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Checks a job until it finishes, giving up after maxAttempts checks. */
export async function waitForJob(
  check: () => Promise<JobStatus>,
  options: PollOptions
): Promise<JobStatus> {
  let attempts = 0;
  let status: JobStatus = "pending";
  while (attempts < options.maxAttempts) {
    status = await check();
    if (status !== "pending") {
      return status;
    }
    await sleep(options.delayMs);
  }
  return status;
}

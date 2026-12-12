import { runWorkerJob } from "./workers.ts";

/** Detached runner entry: node dispatcher/worker-run.ts <jobId>. Started by `feed work start`. */
const id = process.argv[2];
if (!id) {
  console.error("usage: worker-run.ts <jobId>");
  process.exit(2);
}
runWorkerJob(id)
  .then((job) => {
    console.log(`[worker ${job.id}] ${job.status}${job.error ? `: ${job.error}` : ""}`);
    process.exit(0);
  })
  .catch((e: unknown) => {
    console.error(`[worker ${id}] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });

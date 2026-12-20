import { Worker } from 'node:worker_threads';
import { EngineError } from './types.js';
import { executeJob, type EngineJob, type JobResult } from './jobs.js';

export interface EngineRunner {
  run<J extends EngineJob>(job: J, timeoutMs: number): Promise<JobResult<J>>;
}

/** Same thread. For tests. */
export const inlineRunner: EngineRunner = {
  async run(job) {
    return executeJob(job) as never;
  },
};

/**
 * A fresh worker thread per job, killed at the deadline. Protects the API from rules that
 * never finish (e.g. a catastrophic regex) and keeps the event loop free during big runs.
 */
export const workerRunner: EngineRunner = {
  run(job, timeoutMs) {
    const ext = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
    const worker = new Worker(new URL(`./engine.worker${ext}`, import.meta.url));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        void worker.terminate();
        reject(new EngineError(`Took longer than ${Math.round(timeoutMs / 1000)} s and was stopped. Check for slow patterns.`));
      }, timeoutMs);
      worker.once('message', (msg: { ok: true; result: never } | { ok: false; error: string }) => {
        clearTimeout(timer);
        void worker.terminate();
        if (msg.ok) resolve(msg.result);
        else reject(new EngineError(msg.error));
      });
      worker.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      worker.postMessage(job);
    });
  },
};

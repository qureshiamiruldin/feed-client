import { parentPort } from 'node:worker_threads';
import { executeJob, type EngineJob } from './jobs.js';

parentPort?.once('message', (job: EngineJob) => {
  try {
    parentPort!.postMessage({ ok: true, result: executeJob(job) });
  } catch (error) {
    parentPort!.postMessage({ ok: false, error: (error as Error).message });
  }
});

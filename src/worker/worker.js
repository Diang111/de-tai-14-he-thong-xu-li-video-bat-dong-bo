import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { MediaRepository } from '../db/repository.js';
import { FileStorage } from '../storage/fileStorage.js';
import { createQueueBroker } from '../queue/index.js';
import { processVideoJob } from './processors.js';

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  return path.resolve(fileURLToPath(metaUrl)).toLowerCase() === path.resolve(process.argv[1]).toLowerCase();
}

export async function startWorker(overrides = {}) {
  const config = loadConfig(overrides);
  const db = overrides.db || openDatabase(config.dbPath);
  const ownsDb = !overrides.db;
  const repo = new MediaRepository(db);
  const storage = new FileStorage(config.storageDir);
  await storage.init();

  const broker = overrides.broker || createQueueBroker(config);
  const ownsBroker = !overrides.broker;
  await broker.connect();

  const consumer = await broker.consume(async (message) => {
    const { jobId } = message || {};
    if (!jobId) {
      throw new Error('Queue message missing jobId');
    }

    const job = repo.getJobById(jobId);
    if (!job) {
      throw new Error(`Job ${jobId} not found in database`);
    }

    const video = repo.getVideoById(job.videoId);
    if (!video) {
      repo.markJobFailed(jobId, `Video ${job.videoId} not found`);
      throw new Error(`Video ${job.videoId} not found`);
    }

    console.log(`[Media Worker] Processing job=${job.id} type=${job.taskType} video=${video.id}`);
    repo.markJobProcessing(job.id, `Worker picked up ${job.taskType} job`);

    try {
      const result = await processVideoJob({
        job,
        video,
        repo,
        storage,
        stepDelayMs: config.workerStepDelayMs,
      });

      repo.markJobCompleted(job.id, result);
      console.log(`[Media Worker] Completed job=${job.id} (${result.summary})`);
    } catch (err) {
      console.error(`[Media Worker] Job ${job.id} failed:`, err.message);
      repo.markJobFailed(job.id, err.message);
      throw err;
    }
  });

  console.log(`[Media Worker] Ready and consuming queue "${config.queueName}" (driver=${broker.driver})`);

  const shutdown = async () => {
    await consumer.cancel();
    if (ownsBroker) {
      await broker.close();
    }
    if (ownsDb) {
      db.close();
    }
  };

  return { config, db, repo, storage, broker, shutdown };
}

if (isMainModule(import.meta.url)) {
  const worker = await startWorker();
  process.on('SIGINT', async () => {
    await worker.shutdown();
    process.exit(0);
  });
  process.on('SIGTERM', async () => {
    await worker.shutdown();
    process.exit(0);
  });
}

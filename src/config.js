import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const TASK_TYPES = Object.freeze({
  THUMBNAIL: 'thumbnail',
  METADATA: 'metadata',
  TRANSCODE: 'transcode',
});

export const VALID_TASK_TYPES = Object.values(TASK_TYPES);

export const JOB_STATUS = Object.freeze({
  PENDING: 'PENDING',
  QUEUED: 'QUEUED',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
});

export const VIDEO_STATUS = Object.freeze({
  REGISTERED: 'REGISTERED',
  QUEUED: 'QUEUED',
  PROCESSING: 'PROCESSING',
  PROCESSED: 'PROCESSED',
  FAILED: 'FAILED',
});

export function loadConfig(overrides = {}) {
  const dataDir = overrides.dataDir || process.env.DATA_DIR || path.join(ROOT_DIR, 'data');
  const storageDir = overrides.storageDir || process.env.STORAGE_DIR || path.join(dataDir, 'storage');
  const dbPath = overrides.dbPath || process.env.DB_PATH || path.join(dataDir, 'media.db');

  return {
    rootDir: ROOT_DIR,
    port: Number(overrides.port ?? process.env.PORT ?? 3000),
    host: overrides.host ?? process.env.HOST ?? '0.0.0.0',
    dataDir,
    storageDir,
    dbPath,
    queueDriver: overrides.queueDriver ?? process.env.QUEUE_DRIVER ?? 'rabbitmq',
    rabbitmqUrl: overrides.rabbitmqUrl ?? process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672',
    queueName: overrides.queueName ?? process.env.RABBITMQ_QUEUE ?? 'video.jobs',
    dlqName: overrides.dlqName ?? process.env.RABBITMQ_DLQ ?? 'video.jobs.dlq',
    workerConcurrency: Number(overrides.workerConcurrency ?? process.env.WORKER_CONCURRENCY ?? 1),
    workerStepDelayMs: Number(overrides.workerStepDelayMs ?? process.env.WORKER_STEP_DELAY_MS ?? 450),
    maxUploadBytes: Number(overrides.maxUploadBytes ?? process.env.MAX_UPLOAD_BYTES ?? 200 * 1024 * 1024),
  };
}

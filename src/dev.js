import { loadConfig } from './config.js';
import { LocalQueueBroker } from './queue/localBroker.js';
import { RabbitMqBroker } from './queue/rabbitBroker.js';
import { startApiServer } from './api/server.js';
import { startWorker } from './worker/worker.js';

async function resolveBroker(config) {
  if (config.queueDriver === 'local') {
    const local = new LocalQueueBroker({
      queueName: config.queueName,
      concurrency: config.workerConcurrency,
    });
    await local.connect();
    return local;
  }

  const rabbit = new RabbitMqBroker({
    url: config.rabbitmqUrl,
    queueName: config.queueName,
    dlqName: config.dlqName,
    prefetch: config.workerConcurrency,
  });

  try {
    await rabbit.connect({ maxRetries: 2, retryDelayMs: 500 });
    return rabbit;
  } catch (err) {
    console.warn(
      `[Dev Runner] RabbitMQ not reachable at ${config.rabbitmqUrl} (${err.message}).`,
    );
    console.warn(
      '[Dev Runner] Falling back to LocalQueueBroker for single-process local preview. Run `docker compose up` for full RabbitMQ mode.',
    );
    const local = new LocalQueueBroker({
      queueName: config.queueName,
      concurrency: config.workerConcurrency,
    });
    await local.connect();
    return local;
  }
}

const config = loadConfig();
const broker = await resolveBroker(config);

const api = await startApiServer({ ...config, broker });
const worker = await startWorker({ ...config, db: api.db, broker });

console.log(`[Dev Runner] Open http://localhost:${api.port} in your browser`);

const shutdown = async () => {
  await worker.shutdown();
  await api.shutdown();
  await broker.close();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

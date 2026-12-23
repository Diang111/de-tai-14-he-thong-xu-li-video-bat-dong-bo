import { LocalQueueBroker } from './localBroker.js';
import { RabbitMqBroker } from './rabbitBroker.js';

export function createQueueBroker(config) {
  if (config.queueDriver === 'local') {
    return new LocalQueueBroker({
      queueName: config.queueName,
      concurrency: config.workerConcurrency,
    });
  }

  return new RabbitMqBroker({
    url: config.rabbitmqUrl,
    queueName: config.queueName,
    dlqName: config.dlqName,
    prefetch: config.workerConcurrency,
  });
}

export { LocalQueueBroker, RabbitMqBroker };

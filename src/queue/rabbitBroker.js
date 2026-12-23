import amqp from 'amqplib';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class RabbitMqBroker {
  constructor({ url, queueName, dlqName, prefetch = 1 }) {
    this.url = url;
    this.queueName = queueName;
    this.dlqName = dlqName;
    this.prefetch = prefetch;
    this.connection = null;
    this.channel = null;
    this.driver = 'rabbitmq';
  }

  async connect({ maxRetries = 10, retryDelayMs = 1500 } = {}) {
    if (this.channel) return;

    let lastError;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        this.connection = await amqp.connect(this.url);
        this.connection.on('error', (err) => {
          console.error('[RabbitMQ] Connection error:', err.message);
        });
        this.connection.on('close', () => {
          this.channel = null;
          this.connection = null;
        });

        this.channel = await this.connection.createConfirmChannel();
        await this.channel.assertQueue(this.dlqName, { durable: true });
        await this.channel.assertQueue(this.queueName, {
          durable: true,
          arguments: {
            'x-dead-letter-exchange': '',
            'x-dead-letter-routing-key': this.dlqName,
          },
        });
        await this.channel.prefetch(this.prefetch);
        return;
      } catch (err) {
        lastError = err;
        if (attempt < maxRetries) {
          console.warn(
            `[RabbitMQ] Attempt ${attempt}/${maxRetries} failed (${err.message}). Retrying in ${retryDelayMs}ms...`,
          );
          await sleep(retryDelayMs);
        }
      }
    }

    throw lastError;
  }

  async publish(message) {
    if (!this.channel) {
      await this.connect({ maxRetries: 3, retryDelayMs: 500 });
    }
    const body = Buffer.from(JSON.stringify(message));
    await new Promise((resolve, reject) => {
      this.channel.sendToQueue(
        this.queueName,
        body,
        {
          persistent: true,
          contentType: 'application/json',
          messageId: message.jobId,
          timestamp: Date.now(),
        },
        (err) => {
          if (err) reject(err);
          else resolve();
        },
      );
    });
  }

  async consume(handler) {
    if (!this.channel) {
      await this.connect();
    }

    const { consumerTag } = await this.channel.consume(
      this.queueName,
      async (msg) => {
        if (!msg) return;
        let payload;
        try {
          payload = JSON.parse(msg.content.toString('utf8'));
        } catch (err) {
          console.error('[RabbitMQ] Invalid JSON message, sending to DLQ:', err.message);
          this.channel.nack(msg, false, false);
          return;
        }

        try {
          await handler(payload);
          this.channel.ack(msg);
        } catch (err) {
          console.error('[RabbitMQ] Handler failed, routing message to DLQ:', err.message);
          this.channel.nack(msg, false, false);
        }
      },
      { noAck: false },
    );

    return {
      cancel: async () => {
        if (this.channel) {
          await this.channel.cancel(consumerTag).catch(() => {});
        }
      },
    };
  }

  async health() {
    return {
      driver: this.driver,
      connected: Boolean(this.channel),
      queue: this.queueName,
      dlq: this.dlqName,
    };
  }

  async close() {
    if (this.channel) {
      await this.channel.close().catch(() => {});
      this.channel = null;
    }
    if (this.connection) {
      await this.connection.close().catch(() => {});
      this.connection = null;
    }
  }
}

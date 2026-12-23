export class LocalQueueBroker {
  constructor({ queueName = 'video.jobs', concurrency = 1 } = {}) {
    this.queueName = queueName;
    this.concurrency = Math.max(1, concurrency);
    this.queue = [];
    this.dlq = [];
    this.handler = null;
    this.activeCount = 0;
    this.closed = false;
    this.driver = 'local';
  }

  async connect() {
    this.closed = false;
  }

  async publish(message) {
    if (this.closed) {
      throw new Error('LocalQueueBroker is closed');
    }
    this.queue.push(structuredClone(message));
    queueMicrotask(() => this.#drain());
  }

  async consume(handler) {
    this.handler = handler;
    queueMicrotask(() => this.#drain());
    return {
      cancel: async () => {
        this.handler = null;
      },
    };
  }

  async #drain() {
    if (!this.handler || this.closed) return;

    while (this.activeCount < this.concurrency && this.queue.length > 0) {
      const msg = this.queue.shift();
      this.activeCount += 1;

      Promise.resolve()
        .then(() => this.handler(msg))
        .catch((err) => {
          this.dlq.push({ message: msg, error: err.message, failedAt: new Date().toISOString() });
        })
        .finally(() => {
          this.activeCount -= 1;
          if (this.queue.length > 0 && !this.closed) {
            queueMicrotask(() => this.#drain());
          }
        });
    }
  }

  async health() {
    return {
      driver: this.driver,
      connected: !this.closed,
      queue: this.queueName,
      pending: this.queue.length,
      active: this.activeCount,
      dlqCount: this.dlq.length,
    };
  }

  async close() {
    this.closed = true;
    this.handler = null;
  }
}

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { MediaRepository } from '../db/repository.js';
import { FileStorage } from '../storage/fileStorage.js';
import { createQueueBroker } from '../queue/index.js';
import { createApiApp } from './app.js';

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  return path.resolve(fileURLToPath(metaUrl)).toLowerCase() === path.resolve(process.argv[1]).toLowerCase();
}

export async function startApiServer(overrides = {}) {
  const config = loadConfig(overrides);
  const db = openDatabase(config.dbPath);
  const repo = new MediaRepository(db);
  const storage = new FileStorage(config.storageDir);
  await storage.init();

  const broker = overrides.broker || createQueueBroker(config);
  await broker.connect();

  const app = createApiApp({ config, repo, storage, broker });

  const server = await new Promise((resolve) => {
    const s = app.listen(config.port, config.host, () => {
      resolve(s);
    });
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : config.port;
  console.log(`[Media API] Listening on http://localhost:${actualPort} (queue=${broker.driver})`);

  const shutdown = async () => {
    await new Promise((resolve) => server.close(resolve));
    if (!overrides.broker) {
      await broker.close();
    }
    db.close();
  };

  return { app, server, port: actualPort, config, db, repo, storage, broker, shutdown };
}

// Run directly when executed as `node src/api/server.js`
if (isMainModule(import.meta.url)) {
  const instance = await startApiServer();
  process.on('SIGINT', async () => {
    await instance.shutdown();
    process.exit(0);
  });
  process.on('SIGTERM', async () => {
    await instance.shutdown();
    process.exit(0);
  });
}

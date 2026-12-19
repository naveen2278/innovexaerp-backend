import { connectDB, disconnectDB } from './config/db.js';
import { ENV } from './config/env.js';
import { createApp } from './app.js';
import { runSeed } from './scripts/seed.js';
import { startScheduler } from './jobs/scheduler.js';

function listenWithRetry(app, port, host, retriesLeft = 3) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => {
      console.log(`[databank-erp] API server listening on port ${port} (${host})`);
      resolve(server);
    });

    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE' && retriesLeft > 0) {
        console.warn(`[databank-erp] Port ${port} busy during restart, retrying...`);
        setTimeout(() => {
          listenWithRetry(app, port, host, retriesLeft - 1).then(resolve, reject);
        }, 400);
        return;
      }
      reject(err);
    });
  });
}

async function start() {
  await connectDB();
  await runSeed({ skipIfSeeded: true });
  startScheduler();

  const app = createApp();
  const server = await listenWithRetry(app, ENV.port, ENV.host);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDB().catch(() => {});
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch(async (err) => {
  if (err?.code === 'EADDRINUSE') {
    console.error(
      `[databank-erp] Port ${ENV.port} on ${ENV.host} is already in use. Stop the existing server before starting a new one.`
    );
  } else {
    console.error('[databank-erp] Fatal startup error:', err);
  }
  await disconnectDB().catch(() => {});
  process.exit(1);
});

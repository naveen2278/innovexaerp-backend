import { execSync, spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENV } from '../config/env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

function isPortOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

function killListenersOnPort(port) {
  if (process.platform === 'win32') {
    try {
      const out = execSync(`netstat -ano | findstr :${port}`, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const pids = new Set();
      for (const line of out.split(/\r?\n/)) {
        if (!/LISTENING/i.test(line)) continue;
        const parts = line.trim().split(/\s+/);
        const pid = parts[parts.length - 1];
        if (pid && /^\d+$/.test(pid) && Number(pid) !== process.pid && Number(pid) > 0) {
          pids.add(pid);
        }
      }
      for (const pid of pids) {
        try {
          execSync(`taskkill /F /PID ${pid}`, { stdio: 'ignore' });
          console.log(`[dev] Stopped previous process PID ${pid} on port ${port}`);
        } catch {
          // ignore if process already exited
        }
      }
    } catch {
      // ignore if netstat found nothing
    }
    return;
  }

  try {
    const out = execSync(`lsof -ti tcp:${port}`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const pid of out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      if (Number(pid) !== process.pid) {
        try {
          process.kill(Number(pid), 'SIGKILL');
          console.log(`[dev] Stopped previous process PID ${pid} on port ${port}`);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
}

async function freeBusyPort(port, host) {
  if (!(await isPortOpen(port, host))) return;
  killListenersOnPort(port);
  for (let i = 0; i < 15; i += 1) {
    if (!(await isPortOpen(port, host))) return;
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function main() {
  await freeBusyPort(ENV.port, '127.0.0.1');

  const child = spawn(process.execPath, ['--watch', 'src/server.js'], {
    cwd: rootDir,
    stdio: 'inherit',
  });

  const forwardSignal = (sig) => {
    try {
      child.kill(sig);
    } catch {
      // ignore
    }
  };
  process.on('SIGINT', () => forwardSignal('SIGINT'));
  process.on('SIGTERM', () => forwardSignal('SIGTERM'));

  child.on('exit', (code) => {
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error('[dev] Failed to start backend dev watcher:', err);
  process.exit(1);
});

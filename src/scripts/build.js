import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(srcDir, '..');
const distDir = path.join(rootDir, 'dist');

function collectJsFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      files.push(full);
    }
  }
  return files;
}

async function main() {
  const srcFiles = collectJsFiles(srcDir);
  for (const file of srcFiles) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  }

  // Rebuild erp-backend/dist from src/
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });
  fs.cpSync(srcDir, distDir, { recursive: true });

  const distFiles = collectJsFiles(distDir);
  for (const file of distFiles) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  }

  // Verify built dist modules resolve cleanly without connecting to DB
  await import(pathToFileURL(path.join(distDir, 'config', 'env.js')).href);
  await import(pathToFileURL(path.join(distDir, 'models', 'index.js')).href);
  await import(pathToFileURL(path.join(distDir, 'app.js')).href);

  console.log(`[build] Verified ${distFiles.length} modules and generated erp-backend/dist/.`);
}

main().catch((err) => {
  console.error('[build] Backend verification failed:', err);
  process.exit(1);
});

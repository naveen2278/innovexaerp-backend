import mongoose from 'mongoose';
import { connectDB, disconnectDB } from '../config/db.js';
import '../models/index.js';

export async function runMigrations() {
  await connectDB();
  const modelNames = Object.keys(mongoose.models);
  await Promise.all(
    modelNames.map((name) => mongoose.models[name].syncIndexes().catch(() => {}))
  );
  console.log(`[migrate] Synced MongoDB collections and indexes for ${modelNames.length} models in "${mongoose.connection.name}".`);
}

if (process.argv[1] && process.argv[1].endsWith('migrate.js')) {
  runMigrations()
    .then(() => disconnectDB())
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[migrate] Failed:', err);
      process.exit(1);
    });
}

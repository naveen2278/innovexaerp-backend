import mongoose from 'mongoose';
import { ENV } from './env.js';

let supportsTransactions = false;

export async function connectDB(uri = ENV.mongoUri) {
  if (!uri) {
    throw new Error(
      'MONGODB_URI is not set. Add MONGODB_URI (your MongoDB Atlas connection string) in Render -> Environment Variables.'
    );
  }
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }
  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10000,
  });

  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    supportsTransactions = Boolean(hello?.setName || hello?.msg === 'isdbgrid');
  } catch {
    supportsTransactions = false;
  }

  console.log(
    `[mongodb] Connected successfully to database "${mongoose.connection.name}" (${mongoose.connection.host})`
  );
  return mongoose.connection;
}

export async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

export function canUseTransactions() {
  return supportsTransactions;
}

export async function withTransaction(fn) {
  if (!supportsTransactions) {
    return fn(null);
  }
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

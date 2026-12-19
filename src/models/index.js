import mongoose from 'mongoose';

mongoose.plugin((schema) => {
  schema.set('toJSON', { virtuals: true });
  schema.set('toObject', { virtuals: true });
});

export * from './auth.models.js';
export * from './org.models.js';
export * from './databank.models.js';
export * from './token.models.js';
export * from './activity.models.js';
export * from './client.models.js';
export * from './fields.models.js';
export * from './system.models.js';

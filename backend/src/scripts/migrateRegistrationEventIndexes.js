import 'dotenv/config';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';

if (process.argv[2] !== '--confirm') {
  throw new Error('Review backend/README.md, then rerun with --confirm to apply the registration index migration.');
}
if (!process.env.MONGODB_URI?.trim() || !process.env.MONGODB_DB_NAME?.trim()) {
  throw new Error('Set MONGODB_URI and the intended MONGODB_DB_NAME before applying this migration.');
}
if (process.env.NODE_ENV === 'production'
  && (process.env.MONGODB_MIGRATION_APPROVED !== 'true'
    || process.env.MONGODB_MIGRATION_BACKUP_CONFIRMED !== 'true')) {
  throw new Error('Production migration requires explicit deployment approval and a confirmed database backup.');
}

process.env.MONGODB_EVENT_INDEX_MIGRATION = 'apply';
try {
  await connectDB();
  console.log(`Registration event indexes are verified in database "${mongoose.connection.name}".`);
} finally {
  await mongoose.disconnect();
}

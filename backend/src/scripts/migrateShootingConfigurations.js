import 'dotenv/config';
import mongoose from 'mongoose';
import { connectMigrationDB } from '../config/db.js';
import { migrateShootingConfigurations } from '../utils/shootingConfigurationMigration.js';
import { parseMigrationFlags, validateCliConfirmedExecutionDisabled } from '../utils/shootingMigrationCli.js';

try {
  const mode = parseMigrationFlags(process.argv.slice(2));
  if (mode === 'execute') {
    validateCliConfirmedExecutionDisabled();
  }
  if (!process.env.MONGODB_URI?.trim() || !process.env.MONGODB_DB_NAME?.trim()) {
    throw new Error('Set MONGODB_URI and the intended MONGODB_DB_NAME before running the shooting migration.');
  }
  if (mode === 'execute' && process.env.NODE_ENV === 'production'
    && (process.env.MONGODB_MIGRATION_APPROVED !== 'true'
      || process.env.MONGODB_MIGRATION_BACKUP_CONFIRMED !== 'true')) {
    throw new Error('Production migration requires explicit deployment approval and a confirmed database backup.');
  }
  await connectMigrationDB();
  const result = await migrateShootingConfigurations({ dryRun: mode === 'dry-run' });
  console.log(`${mode === 'dry-run' ? 'Shooting configuration migration preview' : 'Shooting configuration migration completed'} in "${mongoose.connection.name}":`);
  console.log(JSON.stringify({
    mode,
    dryRun: mode === 'dry-run',
    totalRecordsInspected: result.totalInspected,
    eligibleRecords: result.eligibleRecords,
    wouldChangeConfigurations: result.wouldChangeConfigurations,
    alreadyCorrectConfigurations: result.alreadyCorrectConfigurations,
    wouldChangeRegistrations: result.wouldChangeRegistrations,
    alreadyCorrectRegistrations: result.alreadyCorrectRegistrations,
    unsupportedRecords: result.review.filter(({ reason }) => /unsupported/i.test(reason)).length,
    invalidMalformedRecords: result.review.filter(({ reason }) => /malformed|invalid|blank|whitespace/i.test(reason)).length,
    ambiguousConflictingRecords: result.review.filter(({ reason }) => /ambiguous|conflicting|conflicts/i.test(reason)).length,
    staleRecords: result.staleRecords,
    manualReviewRecords: result.review.length,
    configurationsMatched: result.matched,
    configurationsUpdated: result.modified,
    registrationsMatched: result.registrationsMatched,
    registrationsUpdated: result.registrationsModified,
    mappedConfigurationSpecializations: result.mappedConfigurationSpecializations,
    manualReviewCount: result.review.length,
    manualReview: result.review,
  }, null, 2));
} finally {
  await mongoose.disconnect();
}

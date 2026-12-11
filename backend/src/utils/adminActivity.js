import AuditLog from '../models/AuditLog.js';
import Notification from '../models/Notification.js';

// ---------------------------------------------------------------------------
// Audit logging
// ---------------------------------------------------------------------------
// Records privileged administrative actions. Never receives passwords, bank
// details, or tokens: callers pass only the metadata needed for the audit trail,
// and this helper defensively strips any sensitive-looking keys before writing.
const SENSITIVE_KEYS = new Set([
  'password', 'newPassword', 'currentPassword', 'token', 'csrfToken',
  'secret', 'secretCiphertext', 'recoveryCodes', 'recoveryCodeHashes',
  'bankDetails', 'accountNumber', 'ifscCode', 'providerPaymentId',
]);

const sanitizeMetadata = (metadata = {}) => Object.fromEntries(
  Object.entries(metadata)
    .filter(([key]) => !SENSITIVE_KEYS.has(key))
    .map(([key, value]) => [key, value])
);

/**
 * Record an administrative/privileged action. Best-effort: a logging failure
 * must never break the primary operation, but it is surfaced to the console so
 * it is not silently lost.
 */
export const recordAudit = async ({ actor, actorType = 'user', action, resourceType, resource, metadata = {} }) => {
  try {
    await AuditLog.create({
      ...(actorType === 'user' ? { actor } : {}),
      actorType,
      action,
      resourceType,
      resource,
      metadata: sanitizeMetadata(metadata),
    });
    return true;
  } catch (error) {
    console.error('Audit log write failed:', { name: error?.name || 'Error', action });
    return false;
  }
};

// ---------------------------------------------------------------------------
// Persistent notifications
// ---------------------------------------------------------------------------
// Creates a notification for a stable user reference. `dedupeKey` maps to the
// model's unique idempotency key so retried operations / repeated requests do
// not produce duplicate notifications.
export const notifyUser = async ({ recipient, type, message, resourceModel, resource, dedupeKey }) => {
  if (!recipient) return null;
  const payload = {
    recipient,
    type,
    message,
    ...(resourceModel && resource ? { resourceModel, resource } : {}),
  };
  try {
    // With a dedupeKey the unique partial index guarantees idempotency: a retried
    // operation either finds the existing notification or the duplicate insert is
    // swallowed (11000) without creating a second record.
    if (dedupeKey) {
      return await Notification.findOneAndUpdate(
        { recipient, dedupeKey },
        { $setOnInsert: { ...payload, dedupeKey } },
        { upsert: true, new: true }
      );
    }
    return await Notification.create(payload);
  } catch (error) {
    if (error.code === 11000) return null; // duplicate notification already exists
    console.error('Notification write failed:', { name: error?.name || 'Error', type });
    return null;
  }
};

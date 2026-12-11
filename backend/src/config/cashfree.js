// ---------------------------------------------------------------------------
// Cashfree configuration
// ---------------------------------------------------------------------------
// All Cashfree credentials live ONLY in the backend environment. Nothing here is
// ever sent to the frontend or bundled by Vite. Sandbox and production use
// distinct credentials and distinct base URLs selected by CASHFREE_ENV, so
// development can never accidentally charge a live card.
//
// Required environment variables (see backend/.env.example):
//   CASHFREE_ENV=                 sandbox | production
//   CASHFREE_SANDBOX_APP_ID=
//   CASHFREE_SANDBOX_SECRET_KEY=
//   CASHFREE_PRODUCTION_APP_ID=
//   CASHFREE_PRODUCTION_SECRET_KEY=
//   CASHFREE_API_VERSION=         2023-08-01 (override only if Cashfree changes it)

const SANDBOX_BASE_URL = 'https://sandbox.cashfree.com/pg';
const PRODUCTION_BASE_URL = 'https://api.cashfree.com/pg';
const DEFAULT_API_VERSION = '2023-08-01';

// The two supported environments. Anything else is treated as unconfigured so a
// typo can never silently fall back to live credentials.
export const CASHFREE_ENVIRONMENTS = ['sandbox', 'production'];

export const getCashfreeEnvironment = () => {
  const value = String(process.env.CASHFREE_ENV || '').trim().toLowerCase();
  return CASHFREE_ENVIRONMENTS.includes(value) ? value : null;
};

const credentialsFor = (environment) => (environment === 'production'
  ? {
    appId: process.env.CASHFREE_PRODUCTION_APP_ID,
    secretKey: process.env.CASHFREE_PRODUCTION_SECRET_KEY,
  }
  : {
    appId: process.env.CASHFREE_SANDBOX_APP_ID,
    secretKey: process.env.CASHFREE_SANDBOX_SECRET_KEY,
  });

/**
 * Resolve the Cashfree client configuration. Returns null when Cashfree is not
 * fully configured for the selected environment, so callers can respond with a
 * clear "payment provider not configured" instead of crashing.
 */
export const getCashfreeConfig = () => {
  const environment = getCashfreeEnvironment();
  if (!environment) return null;
  const { appId, secretKey } = credentialsFor(environment);
  if (!appId || !secretKey) return null;
  return {
    environment,
    appId: String(appId).trim(),
    secretKey: String(secretKey).trim(),
    baseUrl: environment === 'production' ? PRODUCTION_BASE_URL : SANDBOX_BASE_URL,
    apiVersion: String(process.env.CASHFREE_API_VERSION || DEFAULT_API_VERSION).trim(),
  };
};

export const isCashfreeConfigured = () => Boolean(getCashfreeConfig());

// Never return the secret key to any caller outside the Cashfree client.
export const getPublicProviderInfo = () => {
  const config = getCashfreeConfig();
  return {
    provider: 'cashfree',
    configured: Boolean(config),
    environment: config?.environment || null,
  };
};

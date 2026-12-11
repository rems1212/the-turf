import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

export const hashValue = (value) => createHash('sha256').update(value).digest('hex');
export const hashChallengeCode = (code) => {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new Error('JWT_SECRET must be configured with at least 32 bytes.');
  }
  return createHmac('sha256', secret).update(String(code)).digest('hex');
};
export const createOpaqueToken = () => randomBytes(32).toString('base64url');
export const createEmailCode = () => String(randomBytes(4).readUInt32BE(0) % 1000000).padStart(6, '0');
export const safeEqual = (left, right) => {
  const leftBuffer = Buffer.from(String(left || ''));
  const rightBuffer = Buffer.from(String(right || ''));
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
};

const base32Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const createTotpSecret = () => {
  const bytes = randomBytes(20);
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  let encoded = '';
  for (let offset = 0; offset < bits.length; offset += 5) {
    encoded += base32Alphabet[parseInt(bits.slice(offset, offset + 5).padEnd(5, '0'), 2)];
  }
  return encoded;
};

const decodeBase32 = (value) => {
  const normalized = value.toUpperCase().replace(/=+$/, '');
  let bits = '';
  for (const character of normalized) {
    const index = base32Alphabet.indexOf(character);
    if (index < 0) throw new Error('Invalid MFA secret');
    bits += index.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let offset = 0; offset + 8 <= bits.length; offset += 8) {
    bytes.push(parseInt(bits.slice(offset, offset + 8), 2));
  }
  return Buffer.from(bytes);
};

export const verifyTotp = (secret, code, now = Date.now()) => {
  if (!/^\d{6}$/.test(String(code || ''))) return false;
  const counter = Math.floor(now / 30000);
  for (let drift = -1; drift <= 1; drift += 1) {
    const counterBuffer = Buffer.alloc(8);
    counterBuffer.writeBigUInt64BE(BigInt(counter + drift));
    const digest = createHmac('sha1', decodeBase32(secret)).update(counterBuffer).digest();
    const offset = digest[digest.length - 1] & 0x0f;
    const value = (digest.readUInt32BE(offset) & 0x7fffffff) % 1000000;
    if (safeEqual(String(value).padStart(6, '0'), code)) return true;
  }
  return false;
};

const getMfaEncryptionKey = () => {
  const key = process.env.MFA_ENCRYPTION_KEY;
  if (!key || Buffer.byteLength(key) < 32) {
    throw Object.assign(new Error('MFA_ENCRYPTION_KEY must be configured with at least 32 bytes.'), {
      status: 503,
      publicMessage: 'MFA is not configured. Contact the platform administrator.',
    });
  }
  return createHash('sha256').update(key).digest();
};

export const encryptMfaSecret = (secret) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', getMfaEncryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((value) => value.toString('base64url')).join('.');
};

export const decryptMfaSecret = (value) => {
  const [ivValue, tagValue, ciphertextValue] = String(value).split('.');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    getMfaEncryptionKey(),
    Buffer.from(ivValue, 'base64url')
  );
  decipher.setAuthTag(Buffer.from(tagValue, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextValue, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
};

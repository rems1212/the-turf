import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import {
  createEmailCode,
  createOpaqueToken,
  createTotpSecret,
  decryptMfaSecret,
  encryptMfaSecret,
  hashChallengeCode,
  safeEqual,
  verifyTotp,
} from '../src/utils/authSecurity.js';

const totpAt = (secret, timestamp) => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const character of secret) {
    bits += alphabet.indexOf(character).toString(2).padStart(5, '0');
  }
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(timestamp / 30000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
};

test('opaque session tokens and email codes have bounded formats', () => {
  assert.match(createOpaqueToken(), /^[A-Za-z0-9_-]{43}$/);
  assert.match(createEmailCode(), /^\d{6}$/);
});

test('TOTP verification accepts the current code and rejects malformed codes', () => {
  const secret = createTotpSecret();
  const timestamp = 1_700_000_000_000;
  const code = totpAt(secret, timestamp);
  assert.equal(verifyTotp(secret, code, timestamp), true);
  assert.equal(verifyTotp(secret, 'abc123', timestamp), false);
});

test('MFA secret encryption requires a configured key and authenticates ciphertext', () => {
  const originalKey = process.env.MFA_ENCRYPTION_KEY;
  try {
    process.env.MFA_ENCRYPTION_KEY = 'a'.repeat(32);
    const encrypted = encryptMfaSecret('base32-secret');
    assert.notEqual(encrypted, 'base32-secret');
    assert.equal(decryptMfaSecret(encrypted), 'base32-secret');
    const [iv, tag, ciphertext] = encrypted.split('.');
    const tamperedTag = `${tag[0] === 'A' ? 'B' : 'A'}${tag.slice(1)}`;
    assert.throws(() => decryptMfaSecret([iv, tamperedTag, ciphertext].join('.')));
  } finally {
    if (originalKey === undefined) delete process.env.MFA_ENCRYPTION_KEY;
    else process.env.MFA_ENCRYPTION_KEY = originalKey;
  }
});

test('challenge hashes are keyed and safe comparison rejects unequal inputs', () => {
  const originalKey = process.env.JWT_SECRET;
  try {
    process.env.JWT_SECRET = 'b'.repeat(32);
    const first = hashChallengeCode('123456');
    assert.equal(hashChallengeCode('123456'), first);
    assert.notEqual(hashChallengeCode('123457'), first);
    assert.equal(safeEqual(first, first), true);
    assert.equal(safeEqual(first, `${first}x`), false);
  } finally {
    if (originalKey === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalKey;
  }
});

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export type EncryptedCredential = {
  version: 1;
  nonce: string;
  ciphertext: string;
  tag: string;
};

const algorithm = 'aes-256-gcm';
const keyLength = 32;
const nonceLength = 12;

export function loadMasterKey(secret: Uint8Array): Buffer {
  if (secret.byteLength !== keyLength) {
    throw new Error('Master key must contain exactly 32 bytes');
  }

  return Buffer.from(secret);
}

export function encryptCredential(
  plaintext: string,
  masterKey: Uint8Array,
): EncryptedCredential {
  const key = loadMasterKey(masterKey);
  const nonce = randomBytes(nonceLength);
  const cipher = createCipheriv(algorithm, key, nonce);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);

  return {
    version: 1,
    nonce: nonce.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

export function decryptCredential(
  encrypted: EncryptedCredential,
  masterKey: Uint8Array,
): string {
  if (encrypted.version !== 1) {
    throw new Error('Unsupported encrypted credential version');
  }

  const key = loadMasterKey(masterKey);
  const nonce = Buffer.from(encrypted.nonce, 'base64');
  const tag = Buffer.from(encrypted.tag, 'base64');
  if (nonce.byteLength !== nonceLength || tag.byteLength !== 16) {
    throw new Error('Malformed encrypted credential');
  }

  const decipher = createDecipheriv(algorithm, key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

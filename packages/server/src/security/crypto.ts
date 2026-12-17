import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual
} from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const ENC_PREFIX = 'enc:v1:';
const IV_LENGTH = 12;

export class SecretVault {
  private readonly key: Buffer;

  constructor(keyMaterial: Buffer) {
    if (keyMaterial.length !== 32) {
      this.key = createHash('sha256').update(keyMaterial).digest();
    } else {
      this.key = keyMaterial;
    }
  }

  static fromDataDir(dataDir: string, explicitSecret?: string): SecretVault {
    if (explicitSecret && explicitSecret.trim().length > 0) {
      return new SecretVault(Buffer.from(explicitSecret.trim(), 'utf8'));
    }

    if (dataDir === ':memory:') {
      return new SecretVault(randomBytes(32));
    }

    const secretPath = resolve(dataDir, '.secret');
    if (existsSync(secretPath)) {
      const raw = readFileSync(secretPath, 'utf8').trim();
      if (raw.length >= 32) {
        const keyBuf = /^[0-9a-fA-F]{64}$/.test(raw)
          ? Buffer.from(raw, 'hex')
          : createHash('sha256').update(raw, 'utf8').digest();
        return new SecretVault(keyBuf);
      }
    }

    mkdirSync(dirname(secretPath), { recursive: true });
    const generated = randomBytes(32);
    writeFileSync(secretPath, generated.toString('hex') + '\n', {
      encoding: 'utf8',
      mode: 0o600
    });
    return new SecretVault(generated);
  }

  encrypt(plaintext: string): string {
    if (!plaintext) {
      return '';
    }
    if (plaintext.startsWith(ENC_PREFIX)) {
      return plaintext;
    }
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${ENC_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
  }

  decrypt(payload: string): string {
    if (!payload) {
      return '';
    }
    if (!payload.startsWith(ENC_PREFIX)) {
      // Legacy / plaintext fallback
      return payload;
    }
    const rest = payload.slice(ENC_PREFIX.length);
    const parts = rest.split(':');
    if (parts.length !== 3) {
      throw new Error('Malformed encrypted secret payload');
    }
    const [ivB64, tagB64, dataB64] = parts as [string, string, string];
    const iv = Buffer.from(ivB64, 'base64');
    const authTag = Buffer.from(tagB64, 'base64');
    const encrypted = Buffer.from(dataB64, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  }
}

export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.length <= 6) {
    return '****';
  }
  if (trimmed.length <= 10) {
    return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`;
  }
  const dashIdx = trimmed.indexOf('-');
  const prefix = dashIdx > 0 && dashIdx <= 6 ? trimmed.slice(0, dashIdx + 1) : trimmed.slice(0, 3);
  const suffix = trimmed.slice(-4);
  return `${prefix}****${suffix}`;
}

export function timingSafeTokenEquals(a: string, b: string): boolean {
  const bufA = createHash('sha256').update(a, 'utf8').digest();
  const bufB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(bufA, bufB);
}

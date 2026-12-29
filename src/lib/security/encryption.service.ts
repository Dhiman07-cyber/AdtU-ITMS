/**
 * Encryption Service for ADTU Bus Services
 * 
 * Provides secure end-to-end encryption for:
 * - QR Code data (student UID + metadata)
 * - Payment identifiers
 * - Sensitive student information
 * 
 * SECURITY FEATURES:
 * - AES-256-GCM encryption (authenticated encryption)
 * - HMAC-SHA256 for data integrity
 * - Time-based token expiration
 * - Secure key derivation with PBKDF2
 * - Tamper-proof signatures
 */

import crypto from 'crypto';

// ============================================================================
// CONFIGURATION
// ============================================================================

// Fail closed unless explicitly running in local development or test.
// Unset NODE_ENV or staging must never silently fall back to ephemeral random keys.
const isDevOrTest = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test' || !!process.env.VITEST;
const isEncryptionKeySet = !isDevOrTest
    ? !!process.env.ENCRYPTION_SECRET_KEY
    : !!(process.env.ENCRYPTION_SECRET_KEY || process.env.NEXTAUTH_SECRET);
const isSigningKeySet = !isDevOrTest
    ? !!process.env.SIGNING_SECRET_KEY
    : !!(process.env.SIGNING_SECRET_KEY || process.env.NEXTAUTH_SECRET);

// Fallback to random key in local dev/test only; non-dev fails closed in checkKeys()
const ENCRYPTION_KEY = process.env.ENCRYPTION_SECRET_KEY || (isDevOrTest ? process.env.NEXTAUTH_SECRET : undefined) || crypto.randomBytes(32).toString('hex');
const SIGNING_KEY = process.env.SIGNING_SECRET_KEY || (isDevOrTest ? process.env.NEXTAUTH_SECRET : undefined) || crypto.randomBytes(32).toString('hex');

// Graceful key-rotation verification keyrings (comma-separated previous secrets)
function getPreviousKeys(envName: string): string[] {
    return (process.env[envName] || '')
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);
}

function getEncryptionKeyring(): string[] {
    return [ENCRYPTION_KEY, ...getPreviousKeys('ENCRYPTION_PREVIOUS_SECRET_KEYS')];
}

function getSigningKeyring(): string[] {
    return [SIGNING_KEY, ...getPreviousKeys('SIGNING_PREVIOUS_SECRET_KEYS')];
}

function checkKeys() {
    const devOrTest = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test' || !!process.env.VITEST;
    if (!devOrTest) {
        if (!isEncryptionKeySet) {
            throw new Error('ENCRYPTION_SECRET_KEY must be set outside development/test');
        }
        if (!isSigningKeySet) {
            throw new Error('SIGNING_SECRET_KEY must be set outside development/test');
        }
    }
}

// Algorithm configurations
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16; // 128 bits for AES
const AUTH_TAG_LENGTH = 16; // 128 bits for GCM
const SALT_LENGTH = 16;
const KEY_LENGTH = 32; // 256 bits for AES-256
const ITERATION_COUNT = 100000; // PBKDF2 iterations (legacy v2 decryption & password hashing)

// Token expiration settings
export const QR_TOKEN_EXPIRY_MS = 24 * 60 * 60 * 1000; // Default 24h fallback when no session validUntil is provided
const PAYMENT_TOKEN_EXPIRY_MS = 60 * 60 * 1000; // 1 hour for payment tokens

// Key derivation LRU cache to prevent event-loop lockup on repeated field decryptions
const derivedKeyCache = new Map<string, Buffer>();
const MAX_KEY_CACHE_SIZE = 5000;
const secretHashCache = new Map<string, string>();

function getSecretHash(secret: string): string {
    let hash = secretHashCache.get(secret);
    if (!hash) {
        hash = crypto.createHash('sha256').update(secret).digest('hex').slice(0, 16);
        secretHashCache.set(secret, hash);
    }
    return hash;
}

/**
 * Derive a cryptographic key from the master secret using PBKDF2 with LRU caching
 */
function deriveKey(salt: Buffer, secret: string = ENCRYPTION_KEY): Buffer {
    checkKeys();
    const cacheKey = `${salt.toString('hex')}:${getSecretHash(secret)}`;
    const cached = derivedKeyCache.get(cacheKey);
    if (cached) {
        // Refresh LRU position
        derivedKeyCache.delete(cacheKey);
        derivedKeyCache.set(cacheKey, cached);
        return cached;
    }

    const derived = crypto.pbkdf2Sync(secret, salt, ITERATION_COUNT, KEY_LENGTH, 'sha256');

    if (derivedKeyCache.size >= MAX_KEY_CACHE_SIZE) {
        const oldest = derivedKeyCache.keys().next().value;
        if (oldest) {
            derivedKeyCache.delete(oldest);
        }
    }
    derivedKeyCache.set(cacheKey, derived);
    return derived;
}

/**
 * Fast, non-blocking HKDF-SHA256 key derivation for high-entropy server secrets (v3 QR tokens).
 */
function deriveFastKey(salt: Buffer, info: string = 'itms-qr-v3', secret: string = ENCRYPTION_KEY): Buffer {
    checkKeys();
    return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(secret, 'utf8'), salt, Buffer.from(info, 'utf8'), KEY_LENGTH));
}

export function clearDerivedKeyCache(): void {
    derivedKeyCache.clear();
}

// ============================================================================
// QR CODE ENCRYPTION
// ============================================================================

export interface QRCodePayload {
    uid: string;           // Student UID
    enrollmentId?: string; // Enrollment ID for display
    name?: string;         // Student name (first name only for privacy)
    busId?: string;        // Assigned bus
    issuedAt: number;      // Timestamp when token was issued
    expiresAt: number;     // Timestamp when token expires
    version: number;       // Token version for future upgrades
}

/**
 * Encrypt QR code data with AES-256-GCM
 * Creates a secure, time-limited token for the student's QR code
 * 
 * @param studentUid - The student's Firebase UID
 * @param metadata - Additional metadata to include
 * @returns Encrypted token string (base64 encoded)
 */
export function encryptQRCodeData(
    studentUid: string,
    metadata: {
        enrollmentId?: string;
        name?: string;
        busId?: string;
        expiresAt?: number;
    } = {}
): string {
    // Create payload — use explicit session validUntil timestamp when supplied so
    // downloaded/printed passes remain valid for the student's active session.
    const now = Date.now();
    const resolvedExpiresAt =
        typeof metadata.expiresAt === 'number' && Number.isFinite(metadata.expiresAt) && metadata.expiresAt > now
            ? metadata.expiresAt
            : now + QR_TOKEN_EXPIRY_MS;
    const payload: QRCodePayload = {
        uid: studentUid,
        enrollmentId: metadata.enrollmentId,
        name: metadata.name?.split(' ')[0], // First name only for privacy
        busId: metadata.busId,
        issuedAt: now,
        expiresAt: resolvedExpiresAt,
        version: 1
    };

    // Convert payload to JSON
    const plaintext = JSON.stringify(payload);

    // Generate random salt and IV
    const salt = crypto.randomBytes(SALT_LENGTH);
    const iv = crypto.randomBytes(IV_LENGTH);

    // Derive per-token key using fast HKDF-SHA256 (v3 — zero event-loop blocking)
    const key = deriveFastKey(salt, 'itms-qr-v3');

    // Encrypt with AES-256-GCM
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });

    let encrypted = cipher.update(plaintext, 'utf8');
    encrypted = Buffer.concat([encrypted, cipher.final()]);

    const authTag = cipher.getAuthTag();

    // Combine: version (1 byte) + salt (16 bytes) + iv (16 bytes) + authTag (16 bytes) + encrypted
    const combined = Buffer.concat([
        Buffer.from([3]), // Version 3 byte (HKDF-SHA256 + 128-bit HMAC signature)
        salt,
        iv,
        authTag,
        encrypted
    ]);

    // Create HMAC signature for additional integrity
    const hmac = crypto.createHmac('sha256', SIGNING_KEY);
    hmac.update(combined);
    const signature = hmac.digest();

    // Combine with 16-byte (128-bit) signature
    const finalBuffer = Buffer.concat([combined, signature.subarray(0, 16)]);

    return finalBuffer.toString('base64url');
}

/**
 * Decrypt and validate QR code token
 * 
 * @param token - Encrypted token string
 * @returns Decrypted payload or null if invalid/expired
 */
export function decryptQRCodeData(token: string): QRCodePayload | null {
    try {
        // Decode from base64url
        const buffer = Buffer.from(token, 'base64url');

        // Minimum size check (header + salt + iv + authTag + 16-byte sig + min-encrypted)
        if (buffer.length < 1 + SALT_LENGTH + IV_LENGTH + AUTH_TAG_LENGTH + 16 + 1) {
            console.warn('QR token too short');
            return null;
        }

        // Extract components
        let offset = 0;

        const version = buffer[offset];
        offset += 1;

        // Only accept 128-bit HMAC versions: v2 (PBKDF2 legacy in-flight) and v3 (HKDF)
        if (version !== 2 && version !== 3) {
            console.warn('Unsupported QR token version:', version);
            return null;
        }

        const sigLength = 16;

        const salt = buffer.subarray(offset, offset + SALT_LENGTH);
        offset += SALT_LENGTH;

        const iv = buffer.subarray(offset, offset + IV_LENGTH);
        offset += IV_LENGTH;

        const authTag = buffer.subarray(offset, offset + AUTH_TAG_LENGTH);
        offset += AUTH_TAG_LENGTH;

        const signatureFromToken = buffer.subarray(buffer.length - sigLength);
        const encryptedWithoutSig = buffer.subarray(offset, buffer.length - sigLength);
        const combinedWithoutSig = buffer.subarray(0, buffer.length - sigLength);

        // Verify HMAC signature against active + previous signing keys (key rotation support)
        let sigVerified = false;
        for (const signingSecret of getSigningKeyring()) {
            const hmac = crypto.createHmac('sha256', signingSecret);
            hmac.update(combinedWithoutSig);
            const expectedSignature = hmac.digest().subarray(0, sigLength);
            if (signatureFromToken.length === expectedSignature.length && crypto.timingSafeEqual(signatureFromToken, expectedSignature)) {
                sigVerified = true;
                break;
            }
        }

        if (!sigVerified) {
            console.warn('QR token signature verification failed - possible tampering');
            return null;
        }

        // Decrypt using active + previous encryption keys (key rotation support)
        let decrypted: Buffer | null = null;
        for (const encSecret of getEncryptionKeyring()) {
            try {
                const key = version === 3 ? deriveFastKey(salt, 'itms-qr-v3', encSecret) : deriveKey(salt, encSecret);
                const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
                decipher.setAuthTag(authTag);
                let out = decipher.update(encryptedWithoutSig);
                out = Buffer.concat([out, decipher.final()]);
                decrypted = out;
                break;
            } catch {
                // Try next key in rotation keyring
            }
        }

        if (!decrypted) {
            return null;
        }

        // Parse payload
        const payload: QRCodePayload = JSON.parse(decrypted.toString('utf8'));

        // Check expiration
        if (!Number.isFinite(payload.expiresAt) || Date.now() > payload.expiresAt) {
            console.warn('QR token expired');
            return null;
        }

        return payload;

    } catch (error) {
        console.error('QR token decryption failed:', error);
        return null;
    }
}

/**
 * Validate QR code without full decryption (quick check)
 * Uses HMAC verification only
 */
export function quickValidateQRToken(token: string): boolean {
    checkKeys();
    try {
        const buffer = Buffer.from(token, 'base64url');

        if (buffer.length < 50) return false;

        const version = buffer[0];
        if (version !== 2 && version !== 3) return false;

        const sigLength = 16;
        if (buffer.length < sigLength + 1) return false;

        const signatureFromToken = buffer.subarray(buffer.length - sigLength);
        const combinedWithoutSig = buffer.subarray(0, buffer.length - sigLength);

        for (const signingSecret of getSigningKeyring()) {
            const hmac = crypto.createHmac('sha256', signingSecret);
            hmac.update(combinedWithoutSig);
            const expectedSignature = hmac.digest().subarray(0, sigLength);
            if (signatureFromToken.length === expectedSignature.length && crypto.timingSafeEqual(signatureFromToken, expectedSignature)) {
                return true;
            }
        }
        return false;
    } catch {
        return false;
    }
}

// ============================================================================
// PAYMENT DATA ENCRYPTION
// ============================================================================

export interface SecurePaymentData {
    paymentId: string;
    studentUid: string;
    amount: number;
    method: 'Online' | 'Offline';
    status: 'Pending' | 'Completed';
    timestamp: number;
    signature: string; // HMAC for integrity
}

/**
 * Create a secure, signed payment reference
 * This creates a tamper-proof identifier that can be verified
 */
export function createSecurePaymentReference(
    paymentId: string,
    studentUid: string,
    amount: number,
    method: 'Online' | 'Offline'
): string {
    checkKeys();
    const data = {
        paymentId,
        studentUid,
        amount,
        method,
        timestamp: Date.now()
    };

    const dataString = JSON.stringify(data);

    // Create HMAC signature
    const hmac = crypto.createHmac('sha256', SIGNING_KEY);
    hmac.update(dataString);
    const signature = hmac.digest('hex');

    // Combine data with signature (32 hex chars = 128 bits, NEW-07)
    const signedData = {
        ...data,
        signature: signature.substring(0, 32)
    };

    // Encode as base64
    return Buffer.from(JSON.stringify(signedData)).toString('base64url');
}

/**
 * Verify and decode a secure payment reference
 */
export function verifySecurePaymentReference(reference: string): SecurePaymentData | null {
    checkKeys();
    try {
        const decoded = JSON.parse(Buffer.from(reference, 'base64url').toString('utf8'));

        const { signature, ...data } = decoded;
        if (!signature || typeof signature !== 'string') return null;

        // Require full 32-char (128-bit) signature — reject 64-bit truncation downgrade
        if (signature.length !== 32) return null;

        let verified = false;
        const bufSig = Buffer.from(signature, 'utf8');
        for (const signingSecret of getSigningKeyring()) {
            const hmac = crypto.createHmac('sha256', signingSecret);
            hmac.update(JSON.stringify(data));
            const expectedSignature = hmac.digest('hex').substring(0, 32);
            const bufExpected = Buffer.from(expectedSignature, 'utf8');
            if (bufSig.length === bufExpected.length && crypto.timingSafeEqual(bufSig, bufExpected)) {
                verified = true;
                break;
            }
        }
        if (!verified) {
            console.warn('Payment reference signature mismatch');
            return null;
        }

        // Check age (payment references valid for 1 hour)
        if (Date.now() - data.timestamp > PAYMENT_TOKEN_EXPIRY_MS) {
            console.warn('Payment reference expired');
            return null;
        }

        return { ...data, signature } as SecurePaymentData;
    } catch (error) {
        console.error('Payment reference verification failed:', error);
        return null;
    }
}

// ============================================================================
// SENSITIVE DATA HASHING
// ============================================================================

/**
 * Hash sensitive data for storage (one-way)
 * Uses SHA-256 with salt for secure hashing
 */
export function hashSensitiveData(data: string): string {
    const salt = crypto.randomBytes(16);
    const hash = crypto.pbkdf2Sync(data, salt, ITERATION_COUNT, 32, 'sha256');
    return salt.toString('hex') + ':' + hash.toString('hex');
}

/**
 * Verify hashed data
 */
export function verifyHashedData(data: string, storedHash: string): boolean {
    try {
        const [saltHex, hashHex] = storedHash.split(':');
        if (!saltHex || !hashHex) return false;
        const salt = Buffer.from(saltHex, 'hex');
        const hash = crypto.pbkdf2Sync(data, salt, ITERATION_COUNT, 32, 'sha256');
        const expected = Buffer.from(hashHex, 'hex');
        if (hash.length !== expected.length) return false;
        return crypto.timingSafeEqual(hash, expected);
    } catch {
        return false;
    }
}

// ============================================================================
// SECURE ID GENERATION
// ============================================================================

/**
 * Generate a cryptographically secure random ID
 */
export function generateSecureId(length: number = 32): string {
    return crypto.randomBytes(length / 2).toString('hex');
}

/**
 * Generate a secure token with timestamp
 */
export function generateTimestampedToken(prefix: string = ''): string {
    const timestamp = Date.now().toString(36);
    const random = crypto.randomBytes(12).toString('hex');
    return prefix ? `${prefix}_${timestamp}_${random}` : `${timestamp}_${random}`;
}

// ============================================================================
// DATA INTEGRITY VERIFICATION
// ============================================================================

/**
 * Create HMAC signature for any data
 */
export function signData(data: object | string): string {
    checkKeys();
    const dataString = typeof data === 'string' ? data : JSON.stringify(data);
    const hmac = crypto.createHmac('sha256', SIGNING_KEY);
    hmac.update(dataString);
    return hmac.digest('hex');
}

/**
 * Verify HMAC signature (UTF-8 buffer-length safe + key-rotation aware)
 */
export function verifySignature(data: object | string, signature: string): boolean {
    if (typeof signature !== 'string') {
        return false;
    }
    checkKeys();
    const dataString = typeof data === 'string' ? data : JSON.stringify(data);
    const sigBuf = Buffer.from(signature, 'utf8');
    for (const signingSecret of getSigningKeyring()) {
        const expected = crypto.createHmac('sha256', signingSecret).update(dataString).digest('hex');
        const expBuf = Buffer.from(expected, 'utf8');
        if (sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)) {
            return true;
        }
    }
    return false;
}

// ============================================================================
// EXPORT SERVICE OBJECT
// ============================================================================

export const EncryptionService = {
    // QR Code
    encryptQRCodeData,
    decryptQRCodeData,
    quickValidateQRToken,

    // Payment
    createSecurePaymentReference,
    verifySecurePaymentReference,

    // Hashing
    hashSensitiveData,
    verifyHashedData,

    // ID Generation
    generateSecureId,
    generateTimestampedToken,

    // Data Integrity
    signData,
    verifySignature,

    // Generic Data Encryption
    encryptData,
    decryptData
};

export default EncryptionService;

// ============================================================================
// GENERIC DATA ENCRYPTION
// ============================================================================

/**
 * Encrypt any string data with AES-256-GCM
 * Used for storing sensitive fields in database
 */
export function encryptData(text: string): string {
    if (!text) return text;

    // Generate random salt and IV
    const salt = crypto.randomBytes(SALT_LENGTH);
    const iv = crypto.randomBytes(IV_LENGTH);

    // Derive key
    const key = deriveKey(salt);

    // Encrypt
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });

    let encrypted = cipher.update(text, 'utf8');
    encrypted = Buffer.concat([encrypted, cipher.final()]);

    const authTag = cipher.getAuthTag();

    // Combine: salt + iv + authTag + encrypted
    const combined = Buffer.concat([
        salt,
        iv,
        authTag,
        encrypted
    ]);

    return `enc:v1:${combined.toString('base64url')}`;
}

/**
 * Decrypt string data
 */
export function decryptData(encryptedText: string): string | null {
    if (!encryptedText) return encryptedText;

    // Legacy plaintext values return as-is when no enc:v1: prefix exists
    if (!encryptedText.startsWith('enc:v1:')) {
        return encryptedText;
    }

    try {
        const ciphertext = encryptedText.substring(7);
        const buffer = Buffer.from(ciphertext, 'base64url');

        // Minimum size check
        if (buffer.length < SALT_LENGTH + IV_LENGTH + AUTH_TAG_LENGTH) {
            return null;
        }

        let offset = 0;

        const salt = buffer.subarray(offset, offset + SALT_LENGTH);
        offset += SALT_LENGTH;

        const iv = buffer.subarray(offset, offset + IV_LENGTH);
        offset += IV_LENGTH;

        const authTag = buffer.subarray(offset, offset + AUTH_TAG_LENGTH);
        offset += AUTH_TAG_LENGTH;

        const encrypted = buffer.subarray(offset);

        // Try active + previous encryption keys (supports seamless key rotation)
        for (const encSecret of getEncryptionKeyring()) {
            try {
                const key = deriveKey(salt, encSecret);
                const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
                decipher.setAuthTag(authTag);

                let decrypted = decipher.update(encrypted);
                decrypted = Buffer.concat([decrypted, decipher.final()]);

                return decrypted.toString('utf8');
            } catch {
                // Try next key in rotation keyring
            }
        }

        return null;
    } catch (error) {
        // Mismatched encryption key or corrupted payload: return null so caller falls back gracefully
        return null;
    }
}

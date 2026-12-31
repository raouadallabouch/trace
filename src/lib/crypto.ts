/**
 * Client-side Zero-Knowledge Encryption (Web Crypto API)
 * - KDF: PBKDF2-SHA256 (250,000 iterations, random 16-byte salt per write)
 * - Cipher: AES-256-GCM (random 12-byte IV per write, authenticated integrity)
 * Zero third-party crypto dependencies; works natively in Safari (iOS/macOS), Chrome, Firefox, and Node 22+.
 */

const PBKDF2_ITERATIONS = 250_000
const SALT_BYTES = 16
const IV_BYTES = 12

export interface EncryptedVaultEnvelope {
  v: 1
  alg: "AES-256-GCM"
  kdf: "PBKDF2-SHA256"
  iter: number
  salt: string
  iv: string
  ct: string
}

function getSubtleCrypto(): SubtleCrypto {
  const c = globalThis.crypto
  if (!c?.subtle) {
    throw new Error("Web Crypto API (crypto.subtle) is unavailable in this environment.")
  }
  return c.subtle
}

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64")
  }
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function fromBase64(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"))
  }
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

async function deriveAesKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number
): Promise<CryptoKey> {
  const subtle = getSubtleCrypto()
  const encoder = new TextEncoder()
  const keyMaterial = await subtle.importKey(
    "raw",
    encoder.encode(passphrase),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  )

  return subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(salt),
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  )
}

/**
 * Generates a strong human-typeable random vault passphrase (e.g. "k7m4-x9p2-r3w8-n6q5-v2t9").
 */
export function generateStrongVaultKey(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
  const raw = new Uint8Array(20)
  globalThis.crypto.getRandomValues(raw)
  const chars = Array.from(raw, (b) => alphabet[b % alphabet.length])
  return [
    chars.slice(0, 4).join(""),
    chars.slice(4, 8).join(""),
    chars.slice(8, 12).join(""),
    chars.slice(12, 16).join(""),
    chars.slice(16, 20).join(""),
  ].join("-")
}

/**
 * Encrypts a UTF-8 plaintext string into a serialized AES-256-GCM JSON envelope.
 */
export async function encryptVaultPayload(
  plaintext: string,
  passphrase: string
): Promise<string> {
  const secret = passphrase.trim()
  if (secret.length < 6) {
    throw new Error("Encryption key must be at least 6 characters long.")
  }

  const subtle = getSubtleCrypto()
  const salt = new Uint8Array(SALT_BYTES)
  const iv = new Uint8Array(IV_BYTES)
  globalThis.crypto.getRandomValues(salt)
  globalThis.crypto.getRandomValues(iv)

  const aesKey = await deriveAesKey(secret, salt, PBKDF2_ITERATIONS)
  const plainBytes = new TextEncoder().encode(plaintext)

  const cipherBuf = await subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    aesKey,
    plainBytes
  )

  const envelope: EncryptedVaultEnvelope = {
    v: 1,
    alg: "AES-256-GCM",
    kdf: "PBKDF2-SHA256",
    iter: PBKDF2_ITERATIONS,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ct: toBase64(new Uint8Array(cipherBuf)),
  }

  return JSON.stringify(envelope)
}

/**
 * Decrypts a serialized AES-256-GCM JSON envelope back into UTF-8 plaintext.
 * Fails loudly if the passphrase is wrong or if the ciphertext was tampered with.
 */
export async function decryptVaultPayload(
  envelopeJson: string,
  passphrase: string
): Promise<string> {
  const secret = passphrase.trim()
  if (!secret) {
    throw new Error(
      "This cloud database is End-to-End Encrypted. Enter your Secret Encryption Key in Settings to unlock it."
    )
  }

  let env: EncryptedVaultEnvelope
  try {
    env = JSON.parse(envelopeJson) as EncryptedVaultEnvelope
  } catch {
    throw new Error("Corrupted encrypted vault payload.")
  }

  if (
    env.v !== 1 ||
    env.alg !== "AES-256-GCM" ||
    env.kdf !== "PBKDF2-SHA256" ||
    typeof env.salt !== "string" ||
    typeof env.iv !== "string" ||
    typeof env.ct !== "string" ||
    typeof env.iter !== "number" ||
    env.iter < 10_000
  ) {
    throw new Error("Unsupported or malformed encrypted vault envelope.")
  }

  const subtle = getSubtleCrypto()
  const salt = fromBase64(env.salt)
  const iv = fromBase64(env.iv)
  const ct = fromBase64(env.ct)
  const aesKey = await deriveAesKey(secret, salt, env.iter)

  try {
    const plainBuf = await subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(ct)
    )
    return new TextDecoder("utf-8").decode(plainBuf)
  } catch {
    throw new Error(
      "Incorrect Secret Encryption Key (or corrupted cloud vault). Verify you entered the exact same key used on your other device."
    )
  }
}

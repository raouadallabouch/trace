/**
 * Client-side WebAuthn Biometric App Lock for Touch ID (MacBook) & Face ID (iPhone).
 * Stores credential strictly per-device in localStorage (never synced to cloud) and
 * tracks unlocked state in sessionStorage so closing the app re-locks automatically.
 */

const BIO_STORAGE_KEY = "trace_biometric_lock_v1"
const BIO_SESSION_KEY = "trace_biometric_unlocked_session"

export interface BiometricLockConfig {
  enabled: boolean
  credentialId: string // base64url encoded
  enrolledAt: string
}

function toBase64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let binary = ""
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

function fromBase64Url(str: string): Uint8Array {
  const base64 = str.replace(/-/g, "+").replace(/_/g, "/")
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function randomBytes(len: number): Uint8Array {
  const out = new Uint8Array(len)
  crypto.getRandomValues(out)
  return out
}

export function loadBiometricConfig(): BiometricLockConfig | null {
  if (typeof window === "undefined" || !window.localStorage) return null
  try {
    const raw = window.localStorage.getItem(BIO_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<BiometricLockConfig>
    if (parsed.enabled && typeof parsed.credentialId === "string" && parsed.credentialId.length > 0) {
      return {
        enabled: true,
        credentialId: parsed.credentialId,
        enrolledAt: typeof parsed.enrolledAt === "string" ? parsed.enrolledAt : new Date().toISOString(),
      }
    }
    return null
  } catch {
    return null
  }
}

export function clearBiometricConfig(): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.removeItem(BIO_STORAGE_KEY)
    window.sessionStorage.removeItem(BIO_SESSION_KEY)
  } catch {
    // ignore
  }
}

export function isSessionUnlocked(): boolean {
  if (typeof window === "undefined" || !window.sessionStorage) return true
  const cfg = loadBiometricConfig()
  if (!cfg?.enabled) return true
  return window.sessionStorage.getItem(BIO_SESSION_KEY) === "1"
}

export function markSessionUnlocked(): void {
  if (typeof window === "undefined" || !window.sessionStorage) return
  try {
    window.sessionStorage.setItem(BIO_SESSION_KEY, "1")
  } catch {
    // ignore
  }
}

export function lockCurrentSession(): void {
  if (typeof window === "undefined" || !window.sessionStorage) return
  try {
    window.sessionStorage.removeItem(BIO_SESSION_KEY)
  } catch {
    // ignore
  }
}

export async function isBiometricSupported(): Promise<boolean> {
  if (
    typeof window === "undefined" ||
    !window.isSecureContext ||
    typeof window.PublicKeyCredential === "undefined" ||
    !navigator.credentials?.create
  ) {
    return false
  }
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
  } catch {
    return false
  }
}

export function getDeviceBiometricLabel(): string {
  if (typeof navigator === "undefined") return "Face ID / Touch ID"
  const ua = navigator.userAgent || ""
  if (/iPhone|iPad/i.test(ua)) return "Face ID"
  if (/Mac/i.test(ua)) return "Touch ID"
  return "Biometrics"
}

/**
 * Enrolls this device's built-in platform authenticator (Face ID on iPhone, Touch ID on Mac)
 * and persists the credential ID locally on this device only.
 */
export async function enrollBiometricLock(): Promise<BiometricLockConfig> {
  const supported = await isBiometricSupported()
  if (!supported) {
    throw new Error(
      "Touch ID / Face ID is not available in this browser context. Open Trace over HTTPS on Safari or Chrome."
    )
  }

  const rpId = window.location.hostname
  const challenge = randomBytes(32)
  const userId = randomBytes(16)

  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: challenge as BufferSource,
      rp: {
        name: "Trace",
        id: rpId,
      },
      user: {
        id: userId as BufferSource,
        name: "trace-device-owner",
        displayName: "Trace Owner",
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 }, // ES256 (Apple Secure Enclave)
        { type: "public-key", alg: -257 }, // RS256 fallback
      ],
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        userVerification: "required",
        residentKey: "preferred",
      },
      timeout: 60000,
      attestation: "none",
    },
  })) as PublicKeyCredential | null

  if (!cred || !cred.rawId) {
    throw new Error("Biometric setup was cancelled.")
  }

  const config: BiometricLockConfig = {
    enabled: true,
    credentialId: toBase64Url(cred.rawId),
    enrolledAt: new Date().toISOString(),
  }
  window.localStorage.setItem(BIO_STORAGE_KEY, JSON.stringify(config))
  markSessionUnlocked()
  return config
}

/**
 * Prompts native Face ID / Touch ID verification using the enrolled local credential.
 */
export async function verifyBiometricLock(): Promise<boolean> {
  const cfg = loadBiometricConfig()
  if (!cfg?.enabled) return true

  const challenge = randomBytes(32)
  const credBytes = fromBase64Url(cfg.credentialId)

  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: challenge as BufferSource,
      rpId: window.location.hostname,
      allowCredentials: [
        {
          id: credBytes as BufferSource,
          type: "public-key",
          transports: ["internal"],
        },
      ],
      userVerification: "required",
      timeout: 60000,
    },
  })

  if (!assertion) return false
  markSessionUnlocked()
  return true
}

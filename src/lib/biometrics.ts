/**
 * Unified Client-Side WebAuthn Passkey / Biometric Verification Engine.
 * Works with Face ID (iPhone/iPad), Touch ID (Mac), Windows Hello, Android Biometrics,
 * and standard cross-platform Passkeys / security keys.
 *
 * Stores the passkey credential strictly per-device in localStorage (never synced to cloud).
 * The exact same passkey credential is used for BOTH App Launch Lock (when enabled in Settings)
 * and authorizing AI changes / deletions.
 */

const BIO_STORAGE_KEY = "trace_biometric_lock_v1"
const LEGACY_BIO_SESSION_KEY = "trace_biometric_unlocked_session"

/** Re-lock automatically after 5 minutes even while staying inside the app. */
export const SESSION_LOCK_TIMEOUT_MS = 5 * 60 * 1000

/**
 * Strictly in-memory unlock timestamp (RAM only — NEVER sessionStorage/localStorage).
 * Swiping the app away from iOS Recent Apps, closing the desktop tab, or reloading
 * completely clears JS memory, guaranteeing biometric lock on every fresh open.
 */
let unlockedAtMemoryMs: number | null = null

export type PasskeyAuthenticatorKind = "platform" | "any"

export interface BiometricLockConfig {
  /** Whether Trace requires passkey verification when reopening after fully closing */
  enabled: boolean
  /** base64url encoded WebAuthn credential ID (shared by App Lock and AI write approval) */
  credentialId: string
  enrolledAt: string
  /** "platform" for built-in Touch ID / Face ID / Windows Hello / Android biometrics; "any" for roaming passkeys */
  authenticatorKind?: PasskeyAuthenticatorKind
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

function savePasskeyRecord(record: BiometricLockConfig): void {
  if (typeof window === "undefined" || !window.localStorage) return
  window.localStorage.setItem(BIO_STORAGE_KEY, JSON.stringify(record))
}

/** Loads any stored passkey on this device (even if App Launch Lock is turned off). */
export function loadStoredPasskey(): BiometricLockConfig | null {
  if (typeof window === "undefined" || !window.localStorage) return null
  try {
    const raw = window.localStorage.getItem(BIO_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<BiometricLockConfig>
    if (typeof parsed.credentialId === "string" && parsed.credentialId.length > 0) {
      return {
        enabled: Boolean(parsed.enabled),
        credentialId: parsed.credentialId,
        enrolledAt:
          typeof parsed.enrolledAt === "string" ? parsed.enrolledAt : new Date().toISOString(),
        authenticatorKind:
          parsed.authenticatorKind === "any" || parsed.authenticatorKind === "platform"
            ? parsed.authenticatorKind
            : "platform",
      }
    }
    return null
  } catch {
    return null
  }
}

/** Loads config only when App Launch Lock is actively enabled. */
export function loadBiometricConfig(): BiometricLockConfig | null {
  const stored = loadStoredPasskey()
  return stored?.enabled ? stored : null
}

/** Turns off App Launch Lock while keeping the device passkey available for AI action approvals. */
export function disableLaunchLockOnly(): void {
  const stored = loadStoredPasskey()
  if (!stored) return
  savePasskeyRecord({
    ...stored,
    enabled: false,
  })
  markSessionUnlocked()
}

/** Completely removes the stored passkey and lock state from this device. */
export function clearBiometricConfig(): void {
  unlockedAtMemoryMs = null
  if (typeof window === "undefined") return
  try {
    window.localStorage.removeItem(BIO_STORAGE_KEY)
    window.sessionStorage?.removeItem(LEGACY_BIO_SESSION_KEY)
  } catch {
    // ignore
  }
}

export function isSessionUnlocked(nowMs: number = Date.now()): boolean {
  const cfg = loadBiometricConfig()
  if (!cfg?.enabled) return true
  if (unlockedAtMemoryMs === null) return false
  if (nowMs - unlockedAtMemoryMs >= SESSION_LOCK_TIMEOUT_MS) {
    unlockedAtMemoryMs = null
    return false
  }
  return true
}

export function markSessionUnlocked(nowMs: number = Date.now()): void {
  unlockedAtMemoryMs = nowMs
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage?.removeItem(LEGACY_BIO_SESSION_KEY)
    } catch {
      // ignore
    }
  }
}

export function lockCurrentSession(): void {
  unlockedAtMemoryMs = null
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage?.removeItem(LEGACY_BIO_SESSION_KEY)
    } catch {
      // ignore
    }
  }
}

export function isPasskeySupported(): boolean {
  return Boolean(
    typeof window !== "undefined" &&
      window.isSecureContext &&
      typeof window.PublicKeyCredential !== "undefined" &&
      typeof navigator.credentials?.create === "function" &&
      typeof navigator.credentials?.get === "function"
  )
}

export async function isPlatformAuthenticatorAvailable(): Promise<boolean> {
  if (!isPasskeySupported()) return false
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
  } catch {
    return false
  }
}

/** True when either built-in biometrics (Face ID / Touch ID / Windows Hello / Android) OR any WebAuthn Passkey is supported. */
export async function isBiometricSupported(): Promise<boolean> {
  return isPasskeySupported()
}

export function getDeviceBiometricLabel(): string {
  if (typeof navigator === "undefined") return "Passkey"
  const ua = navigator.userAgent || ""
  if (/iPhone|iPad/i.test(ua)) return "Face ID"
  if (/Mac/i.test(ua)) return "Touch ID"
  if (/Windows/i.test(ua)) return "Windows Hello"
  if (/Android/i.test(ua)) return "Biometrics"
  return "Passkey"
}

async function createDevicePasskeyCredential(lockOnLaunch: boolean): Promise<BiometricLockConfig> {
  if (!isPasskeySupported()) {
    throw new Error(
      "Passkey verification is not available in this browser context. Open Trace over HTTPS in a Passkey-supported browser."
    )
  }

  const hasPlatform = await isPlatformAuthenticatorAvailable()
  const authenticatorKind: PasskeyAuthenticatorKind = hasPlatform ? "platform" : "any"
  const rpId = window.location.hostname
  const challenge = randomBytes(32)
  const userId = randomBytes(16)

  let cred: PublicKeyCredential | null = null
  try {
    cred = (await navigator.credentials.create({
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
          { type: "public-key", alg: -7 }, // ES256 (Apple Secure Enclave, Android Keystore, Windows Hello)
          { type: "public-key", alg: -257 }, // RS256 fallback
        ],
        authenticatorSelection: {
          ...(hasPlatform ? { authenticatorAttachment: "platform" } : {}),
          userVerification: "required",
          // Use non-discoverable local platform credential (residentKey: "discouraged") so macOS Chrome
          // binds directly to local Touch ID (compatible with BOTH Chrome tabs and installed Dock PWAs)
          // instead of an iCloud Keychain passkey that Chrome macOS PWA app shims cannot read.
          residentKey: hasPlatform ? "discouraged" : "preferred",
        },
        timeout: 60000,
        attestation: "none",
      },
    })) as PublicKeyCredential | null
  } catch (err) {
    if (err instanceof DOMException && err.name === "NotAllowedError") {
      throw new Error("Passkey setup was cancelled or timed out.")
    }
    throw err
  }

  if (!cred || !cred.rawId) {
    throw new Error("Passkey setup was cancelled.")
  }

  const config: BiometricLockConfig = {
    enabled: lockOnLaunch,
    credentialId: toBase64Url(cred.rawId),
    enrolledAt: new Date().toISOString(),
    authenticatorKind,
  }
  savePasskeyRecord(config)
  if (lockOnLaunch) {
    markSessionUnlocked()
  }
  return config
}

async function assertPasskeyCredential(cfg: BiometricLockConfig): Promise<boolean> {
  if (!isPasskeySupported()) {
    throw new Error(
      "Passkey verification is not available in this browser context. Open Trace over HTTPS."
    )
  }

  const challenge = randomBytes(32)
  const credBytes = fromBase64Url(cfg.credentialId)

  const descriptor: PublicKeyCredentialDescriptor = {
    id: credBytes as BufferSource,
    type: "public-key",
    ...(cfg.authenticatorKind === "platform" ? { transports: ["internal"] } : {}),
  }

  try {
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge: challenge as BufferSource,
        rpId: window.location.hostname,
        allowCredentials: [descriptor],
        userVerification: "required",
        timeout: 60000,
      },
    })
    return Boolean(assertion)
  } catch (err) {
    if (err instanceof DOMException && err.name === "NotAllowedError") {
      throw new Error("Verification was cancelled or timed out. Try again or decline.")
    }
    throw err
  }
}

/**
 * Enables App Launch Lock on this device.
 * Always creates a fresh local platform Touch ID / Face ID / Windows Hello credential so
 * turning Lock Off and back On cleanly fixes any mismatched browser/PWA passkey.
 */
export async function enrollBiometricLock(): Promise<BiometricLockConfig> {
  return createDevicePasskeyCredential(true)
}

/**
 * Prompts Face ID / Touch ID / Windows Hello / Passkey verification for App Launch Lock.
 */
export async function verifyBiometricLock(): Promise<boolean> {
  const cfg = loadBiometricConfig()
  if (!cfg?.enabled) return true
  const ok = await assertPasskeyCredential(cfg)
  if (ok) markSessionUnlocked()
  return ok
}

/**
 * Authorizes an AI database write, deletion, or settings change using the device's Passkey
 * (exact same credential as App Lock when enrolled; enrolls on first approval if not yet created).
 */
export async function verifyActionPasskey(): Promise<boolean> {
  const existing = loadStoredPasskey()
  if (existing) {
    return assertPasskeyCredential(existing)
  }
  await createDevicePasskeyCredential(false)
  return true
}

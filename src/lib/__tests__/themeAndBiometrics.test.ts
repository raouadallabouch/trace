import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  clearBiometricConfig,
  disableLaunchLockOnly,
  isSessionUnlocked,
  loadBiometricConfig,
  loadStoredPasskey,
  lockCurrentSession,
  markSessionUnlocked,
  SESSION_LOCK_TIMEOUT_MS,
} from "../biometrics"
import { loadSettings, updateSettings } from "../storage"
import {
  applyThemeMode,
  DARK_SOLID_CHROME_BG,
  LIGHT_SOLID_CHROME_BG,
  resolveEffectiveDark,
} from "../theme"

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, String(value))
    },
  }
}

describe("themeMode settings & solid theme application", () => {
  beforeEach(() => {
    const ls = createMemoryStorage()
    const ss = createMemoryStorage()
    vi.stubGlobal("window", {
      localStorage: ls,
      sessionStorage: ss,
      matchMedia: (query: string) => ({
        matches: query.includes("dark") ? false : false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("defaults themeMode to system and persists dark/light/system", () => {
    expect(loadSettings().themeMode).toBe("system")

    updateSettings({ themeMode: "dark" })
    expect(loadSettings().themeMode).toBe("dark")

    updateSettings({ themeMode: "light" })
    expect(loadSettings().themeMode).toBe("light")

    updateSettings({ themeMode: "system" })
    expect(loadSettings().themeMode).toBe("system")
  })

  it("resolves effective dark mode accurately for explicit and system settings", () => {
    expect(resolveEffectiveDark("dark")).toBe(true)
    expect(resolveEffectiveDark("light")).toBe(false)
    expect(resolveEffectiveDark("system")).toBe(false)

    vi.stubGlobal("window", {
      ...window,
      matchMedia: () => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    })
    expect(resolveEffectiveDark("system")).toBe(true)
  })

  it("syncs html.dark, body background, and #metaThemeColor to exact solid chrome colors", () => {
    const classes = new Set<string>()
    const htmlStyle = { backgroundColor: "", colorScheme: "" }
    const bodyStyle = { backgroundColor: "" }
    let metaContent = ""

    vi.stubGlobal("document", {
      documentElement: {
        classList: {
          toggle: (cls: string, force?: boolean) => {
            if (force) classes.add(cls)
            else classes.delete(cls)
            return classes.has(cls)
          },
        },
        style: htmlStyle,
      },
      body: { style: bodyStyle },
      getElementById: (id: string) =>
        id === "metaThemeColor"
          ? {
              setAttribute: (_k: string, v: string) => {
                metaContent = v
              },
            }
          : null,
    })

    expect(DARK_SOLID_CHROME_BG).toBe("#000000")
    expect(applyThemeMode("dark")).toBe(true)
    expect(classes.has("dark")).toBe(true)
    expect(htmlStyle.backgroundColor).toBe(DARK_SOLID_CHROME_BG)
    expect(bodyStyle.backgroundColor).toBe(DARK_SOLID_CHROME_BG)
    expect(htmlStyle.colorScheme).toBe("dark")
    expect(metaContent).toBe(DARK_SOLID_CHROME_BG)

    expect(applyThemeMode("light")).toBe(false)
    expect(classes.has("dark")).toBe(false)
    expect(htmlStyle.backgroundColor).toBe(LIGHT_SOLID_CHROME_BG)
    expect(bodyStyle.backgroundColor).toBe(LIGHT_SOLID_CHROME_BG)
    expect(htmlStyle.colorScheme).toBe("light")
    expect(metaContent).toBe(LIGHT_SOLID_CHROME_BG)
  })
})

describe("biometric lock session lifecycle", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {
      localStorage: createMemoryStorage(),
      sessionStorage: createMemoryStorage(),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("starts unlocked when biometrics are not enrolled", () => {
    expect(loadBiometricConfig()).toBeNull()
    expect(isSessionUnlocked()).toBe(true)
  })

  it("locks on fresh session (even if sessionStorage has stale flags), re-locks automatically after 5 minutes, and preserves passkey on launch-lock disable", () => {
    window.localStorage.setItem(
      "trace_biometric_lock_v1",
      JSON.stringify({
        enabled: true,
        credentialId: "dGVzdC1jcmVkLWlk",
        enrolledAt: "2027-01-01T00:00:00.000Z",
      })
    )
    // Simulate iOS PWA / Chrome restoring stale sessionStorage after app kill: MUST still start locked!
    window.sessionStorage.setItem("trace_biometric_unlocked_session", "1")
    lockCurrentSession()

    expect(loadBiometricConfig()?.enabled).toBe(true)
    expect(isSessionUnlocked(1_000_000)).toBe(false)

    markSessionUnlocked(1_000_000)
    expect(isSessionUnlocked(1_000_000 + SESSION_LOCK_TIMEOUT_MS - 1)).toBe(true)

    // Automatically re-locks at exactly 5 minutes
    expect(isSessionUnlocked(1_000_000 + SESSION_LOCK_TIMEOUT_MS)).toBe(false)

    // Re-unlock then manually lock
    markSessionUnlocked(2_000_000)
    expect(isSessionUnlocked(2_000_000 + 1000)).toBe(true)
    lockCurrentSession()
    expect(isSessionUnlocked(2_000_000 + 2000)).toBe(false)

    // Turning off launch lock keeps the stored passkey intact for AI write approvals
    disableLaunchLockOnly()
    expect(loadBiometricConfig()).toBeNull()
    expect(isSessionUnlocked()).toBe(true)
    expect(loadStoredPasskey()?.credentialId).toBe("dGVzdC1jcmVkLWlk")
    expect(loadStoredPasskey()?.enabled).toBe(false)

    clearBiometricConfig()
    expect(loadStoredPasskey()).toBeNull()
    expect(loadBiometricConfig()).toBeNull()
    expect(isSessionUnlocked()).toBe(true)
  })
})

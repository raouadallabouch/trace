import type {
  AiMemoryItem,
  AppSettings,
  GenderOption,
  SystemPromptOverrides,
  ThemeMode,
  TokenUsage,
  UserProfile,
  VoiceTranscriptionSettings,
} from "@/types"
import { normalizeCurrencyCode } from "./rtl"

const STORAGE_KEY = "trace_settings_v1"

export const DEFAULT_API_BASE_URL = "https://api.deepseek.com"
export const DEFAULT_MODEL_ID = "deepseek-flash"

export function createDefaultVoiceTranscriptionSettings(): VoiceTranscriptionSettings {
  return {
    apiKey: "",
    language: "auto",
    wordTimestamps: false,
    speakerLabels: false,
    smartTranscription: false,
    customVocabulary: [],
  }
}

export function sanitizeVoiceTranscription(raw: unknown): VoiceTranscriptionSettings {
  const defaults = createDefaultVoiceTranscriptionSettings()
  if (!raw || typeof raw !== "object") return defaults
  const rec = raw as Partial<VoiceTranscriptionSettings>
  const apiKey = typeof rec.apiKey === "string" ? rec.apiKey.trim() : ""
  const language =
    typeof rec.language === "string" && rec.language.trim() ? rec.language.trim() : "auto"
  const smartTranscription = Boolean(rec.smartTranscription)
  const wordTimestamps = smartTranscription ? false : Boolean(rec.wordTimestamps)
  const speakerLabels = smartTranscription ? false : Boolean(rec.speakerLabels)
  const customVocabulary = Array.isArray(rec.customVocabulary)
    ? Array.from(
        new Set(
          rec.customVocabulary
            .filter((t): t is string => typeof t === "string")
            .map((t) => t.trim())
            .filter((t) => t.length > 0 && t.length <= 64)
        )
      ).slice(0, 1000)
    : []
  return {
    apiKey,
    language,
    wordTimestamps,
    speakerLabels,
    smartTranscription,
    customVocabulary,
  }
}

export function createDefaultSystemPromptOverrides(): SystemPromptOverrides {
  return {
    shared: null,
    accountant: null,
    analyst: null,
    advisor: null,
  }
}

export function sanitizeSystemPromptOverrides(raw: unknown): SystemPromptOverrides {
  const defaults = createDefaultSystemPromptOverrides()
  if (!raw || typeof raw !== "object") return defaults
  const rec = raw as Partial<SystemPromptOverrides>
  const clean = (val: unknown): string | null => {
    if (typeof val !== "string") return null
    const trimmed = val.trim().slice(0, 8000)
    return trimmed.length > 0 ? trimmed : null
  }
  return {
    shared: clean(rec.shared),
    accountant: clean(rec.accountant),
    analyst: clean(rec.analyst),
    advisor: clean(rec.advisor),
  }
}

export function createDefaultSettings(): AppSettings {
  return {
    apiKey: "",
    apiBaseUrl: DEFAULT_API_BASE_URL,
    model: DEFAULT_MODEL_ID,
    thinkingEnabled: false,
    showTokenUsage: false,
    tokenUsageTotals: {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    },
    voiceTranscription: createDefaultVoiceTranscriptionSettings(),
    themeMode: "system",
    defaultCurrency: null, // Strictly unset until set by user or confirmed in chat
    tursoUrl: "",
    tursoAuthToken: "",
    tursoEncryptionKey: "",
    tursoLastSyncedAt: null,
    customInstructions: "",
    systemPromptOverrides: createDefaultSystemPromptOverrides(),
    aiMemories: [],
    profile: {
      fullName: null,
      gender: null,
      dateOfBirth: null,
      dobIsEstimated: false,
    },
  }
}

export function isTursoConfigured(settings: Pick<AppSettings, "tursoUrl" | "tursoAuthToken">): boolean {
  return Boolean(settings.tursoUrl.trim() && settings.tursoAuthToken.trim())
}

export function isTursoE2eeEnabled(
  settings: Pick<AppSettings, "tursoUrl" | "tursoAuthToken" | "tursoEncryptionKey">
): boolean {
  return isTursoConfigured(settings) && settings.tursoEncryptionKey.trim().length > 0
}

export function validateGender(value: unknown): GenderOption {
  if (value === null || value === undefined || value === "") return null
  if (typeof value !== "string") {
    throw new Error('Gender must be strictly "Male", "Female", or null')
  }
  const normalized = value.trim().toLowerCase()
  if (normalized === "male" || normalized === "m" || normalized === "ذكر") return "Male"
  if (normalized === "female" || normalized === "f" || normalized === "أنثى") return "Female"
  throw new Error('Gender must be strictly "Male", "Female", or null')
}

export function validateDateOfBirth(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null
  if (typeof value !== "string") {
    throw new Error("Date of birth must be formatted as YYYY, YYYY-MM, YYYY-MM-DD, or null")
  }
  const trimmed = value.trim()

  const yearOnly = /^(\d{4})$/.exec(trimmed)
  if (yearOnly) {
    const year = Number(yearOnly[1])
    if (year < 1900 || year > 2100) {
      throw new Error("Birth year is out of valid calendar range")
    }
    return trimmed
  }

  const yearMonth = /^(\d{4})-(\d{2})$/.exec(trimmed)
  if (yearMonth) {
    const year = Number(yearMonth[1])
    const month = Number(yearMonth[2])
    if (year < 1900 || year > 2100 || month < 1 || month > 12) {
      throw new Error("Birth year-month is out of valid calendar range")
    }
    return trimmed
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
  if (!match) {
    throw new Error("Date of birth must be formatted as YYYY, YYYY-MM, or YYYY-MM-DD")
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error("Date of birth is out of valid calendar range")
  }
  const check = new Date(Date.UTC(year, month - 1, day))
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date: ${trimmed}`)
  }
  return trimmed
}

export function validateCurrencyOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null
  if (typeof value !== "string") {
    throw new Error("Currency must be a currency code string (e.g. MAD, USD, EUR) or null")
  }
  const code = normalizeCurrencyCode(value)
  if (!/^[A-Z]{3,5}$/.test(code)) {
    throw new Error(`Invalid currency code "${value}". Use a 3-letter ISO code like MAD, USD, EUR.`)
  }
  return code
}

export function sanitizeTokenUsage(raw: unknown): TokenUsage {
  if (!raw || typeof raw !== "object") {
    return { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  }
  const rec = raw as Partial<TokenUsage>
  const toNonNegInt = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0
  const promptTokens = toNonNegInt(rec.promptTokens)
  const completionTokens = toNonNegInt(rec.completionTokens)
  const rawTotal = toNonNegInt(rec.totalTokens)
  const totalTokens = rawTotal >= promptTokens + completionTokens ? rawTotal : promptTokens + completionTokens
  return { promptTokens, completionTokens, totalTokens }
}

export function sanitizeMemories(raw: unknown): AiMemoryItem[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: AiMemoryItem[] = []
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const rec = item as Partial<AiMemoryItem>
    const content = typeof rec.content === "string" ? rec.content.trim() : ""
    if (!content) continue
    const id =
      typeof rec.id === "string" && rec.id.trim()
        ? rec.id.trim()
        : `mem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
    if (seen.has(id)) continue
    seen.add(id)
    const category =
      typeof rec.category === "string" && rec.category.trim() ? rec.category.trim().slice(0, 32) : null
    const updatedAt =
      typeof rec.updatedAt === "string" && rec.updatedAt.trim()
        ? rec.updatedAt.trim()
        : new Date().toISOString()
    out.push({ id, content: content.slice(0, 400), category, updatedAt })
    if (out.length >= 100) break
  }
  return out
}

// Memory fallback when running in Node/Vitest without window.localStorage
let memoryStore: string | null = null

function readRaw(): string | null {
  if (typeof window !== "undefined" && window.localStorage) {
    return window.localStorage.getItem(STORAGE_KEY)
  }
  return memoryStore
}

function writeRaw(raw: string): void {
  if (typeof window !== "undefined" && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, raw)
  } else {
    memoryStore = raw
  }
}

type SettingsListener = (settings: AppSettings) => void
const listeners = new Set<SettingsListener>()

export function subscribeSettings(listener: SettingsListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function notify(settings: AppSettings): void {
  for (const fn of listeners) {
    try {
      fn(settings)
    } catch {
      // ignore listener errors
    }
  }
}

export function loadSettings(): AppSettings {
  const defaults = createDefaultSettings()
  const raw = readRaw()
  if (!raw) return defaults

  try {
    const parsed = JSON.parse(raw) as Partial<AppSettings> & { profile?: Partial<UserProfile> }
    let gender: GenderOption = null
    try {
      gender = validateGender(parsed.profile?.gender)
    } catch {
      gender = null
    }

    let dateOfBirth: string | null = null
    try {
      dateOfBirth = validateDateOfBirth(parsed.profile?.dateOfBirth)
    } catch {
      dateOfBirth = null
    }

    let defaultCurrency: string | null = null
    try {
      defaultCurrency = validateCurrencyOrNull(parsed.defaultCurrency)
    } catch {
      defaultCurrency = null
    }

    const rawModel =
      typeof parsed.model === "string" && parsed.model.trim()
        ? parsed.model.trim()
        : DEFAULT_MODEL_ID
    const normalizedModel =
      /v4[-_]?pro|reasoner/i.test(rawModel) ? DEFAULT_MODEL_ID : rawModel

    return {
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
      apiBaseUrl:
        typeof parsed.apiBaseUrl === "string" && parsed.apiBaseUrl.trim()
          ? parsed.apiBaseUrl.trim().replace(/\/+$/, "")
          : DEFAULT_API_BASE_URL,
      model: normalizedModel,
      thinkingEnabled: false,
      showTokenUsage: Boolean(parsed.showTokenUsage),
      tokenUsageTotals: sanitizeTokenUsage(parsed.tokenUsageTotals),
      voiceTranscription: sanitizeVoiceTranscription(parsed.voiceTranscription),
      themeMode:
        parsed.themeMode === "light" || parsed.themeMode === "dark" || parsed.themeMode === "system"
          ? (parsed.themeMode as ThemeMode)
          : "system",
      defaultCurrency,
      tursoUrl: typeof parsed.tursoUrl === "string" ? parsed.tursoUrl.trim() : "",
      tursoAuthToken: typeof parsed.tursoAuthToken === "string" ? parsed.tursoAuthToken.trim() : "",
      tursoEncryptionKey:
        typeof parsed.tursoEncryptionKey === "string" ? parsed.tursoEncryptionKey.trim() : "",
      tursoLastSyncedAt:
        typeof parsed.tursoLastSyncedAt === "string" && parsed.tursoLastSyncedAt.trim()
          ? parsed.tursoLastSyncedAt.trim()
          : null,
      customInstructions:
        typeof parsed.customInstructions === "string"
          ? parsed.customInstructions.slice(0, 4000)
          : "",
      systemPromptOverrides: sanitizeSystemPromptOverrides(parsed.systemPromptOverrides),
      aiMemories: sanitizeMemories(parsed.aiMemories),
      profile: {
        fullName:
          typeof parsed.profile?.fullName === "string" && parsed.profile.fullName.trim()
            ? parsed.profile.fullName.trim()
            : null,
        gender,
        dateOfBirth,
        dobIsEstimated: Boolean(parsed.profile?.dobIsEstimated && dateOfBirth),
      },
    }
  } catch {
    return defaults
  }
}

export function saveSettings(next: AppSettings): AppSettings {
  const candidateModel = next.model.trim() || DEFAULT_MODEL_ID
  const safeModel = /v4[-_]?pro|reasoner/i.test(candidateModel)
    ? DEFAULT_MODEL_ID
    : candidateModel

  const sanitized: AppSettings = {
    apiKey: next.apiKey.trim(),
    apiBaseUrl: (next.apiBaseUrl.trim() || DEFAULT_API_BASE_URL).replace(/\/+$/, ""),
    model: safeModel,
    thinkingEnabled: false,
    showTokenUsage: Boolean(next.showTokenUsage),
    tokenUsageTotals: sanitizeTokenUsage(next.tokenUsageTotals),
    voiceTranscription: sanitizeVoiceTranscription(next.voiceTranscription),
    themeMode:
      next.themeMode === "light" || next.themeMode === "dark" || next.themeMode === "system"
        ? next.themeMode
        : "system",
    defaultCurrency: validateCurrencyOrNull(next.defaultCurrency),
    tursoUrl: (next.tursoUrl ?? "").trim(),
    tursoAuthToken: (next.tursoAuthToken ?? "").trim(),
    tursoEncryptionKey: (next.tursoEncryptionKey ?? "").trim(),
    tursoLastSyncedAt: next.tursoLastSyncedAt?.trim() || null,
    customInstructions:
      typeof next.customInstructions === "string"
        ? next.customInstructions.trim().slice(0, 4000)
        : "",
    systemPromptOverrides: sanitizeSystemPromptOverrides(next.systemPromptOverrides),
    aiMemories: sanitizeMemories(next.aiMemories),
    profile: {
      fullName: next.profile.fullName?.trim() || null,
      gender: validateGender(next.profile.gender),
      dateOfBirth: validateDateOfBirth(next.profile.dateOfBirth),
      dobIsEstimated: Boolean(next.profile.dobIsEstimated && next.profile.dateOfBirth),
    },
  }
  writeRaw(JSON.stringify(sanitized))
  notify(sanitized)
  return sanitized
}

export function updateSettings(
  partial: Partial<
    Omit<AppSettings, "profile" | "voiceTranscription" | "systemPromptOverrides">
  > & {
    profile?: Partial<UserProfile>
    voiceTranscription?: Partial<VoiceTranscriptionSettings>
    systemPromptOverrides?: Partial<SystemPromptOverrides>
  }
): AppSettings {
  const current = loadSettings()
  const merged: AppSettings = {
    ...current,
    ...partial,
    profile: {
      ...current.profile,
      ...(partial.profile ?? {}),
    },
    voiceTranscription: {
      ...current.voiceTranscription,
      ...(partial.voiceTranscription ?? {}),
    },
    systemPromptOverrides: {
      ...current.systemPromptOverrides,
      ...(partial.systemPromptOverrides ?? {}),
    },
  }
  return saveSettings(merged)
}

export function addTokenUsage(delta: TokenUsage): AppSettings {
  const safe = sanitizeTokenUsage(delta)
  if (safe.totalTokens <= 0) return loadSettings()
  const current = loadSettings()
  const prev = current.tokenUsageTotals
  return saveSettings({
    ...current,
    tokenUsageTotals: {
      promptTokens: prev.promptTokens + safe.promptTokens,
      completionTokens: prev.completionTokens + safe.completionTokens,
      totalTokens: prev.totalTokens + safe.totalTokens,
    },
  })
}

export function resetSettingsForTests(): void {
  memoryStore = null
  if (typeof window !== "undefined" && window.localStorage) {
    window.localStorage.removeItem(STORAGE_KEY)
  }
  notify(createDefaultSettings())
}

import React, { useEffect, useRef, useState } from "react"
import {
  AlertCircle,
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cloud,
  CloudDownload,
  CloudUpload,
  Coins,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  Fingerprint,
  Globe,
  HardDrive,
  KeyRound,
  Lock,
  Mic,
  Moon,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  User,
  X,
} from "lucide-react"
import type { CloudSyncStatusInfo, TraceSqliteEngine } from "@/db/sqliteEngine"
import { testTursoConnection } from "@/db/tursoSync"
import { testDeepSeekConnection } from "@/ai/deepseekClient"
import {
  GEMINI_TRANSCRIBE_MODEL,
  testGeminiTranscribeConnection,
  VOICE_LANGUAGE_OPTIONS,
} from "@/ai/geminiTranscribe"
import {
  DEFAULT_SYSTEM_PROMPT_SECTIONS,
  getEffectiveSystemPromptSection,
  isSystemPromptSectionCustomized,
  SYSTEM_PROMPT_SECTION_META,
} from "@/ai/systemPrompt"
import {
  disableLaunchLockOnly,
  enrollBiometricLock,
  getDeviceBiometricLabel,
  isBiometricSupported,
  loadBiometricConfig,
  lockCurrentSession,
  verifyActionPasskey,
  verifyBiometricLock,
} from "@/lib/biometrics"
import { generateStrongVaultKey } from "@/lib/crypto"
import {
  DEFAULT_API_BASE_URL,
  DEFAULT_MODEL_ID,
  updateSettings,
} from "@/lib/storage"
import { applyThemeMode } from "@/lib/theme"
import { normalizeCurrencyCode } from "@/lib/rtl"
import type {
  AiMemoryItem,
  AppSettings,
  GenderOption,
  SystemPromptSectionKey,
  ThemeMode,
} from "@/types"

interface SettingsViewProps {
  engine: TraceSqliteEngine
  settings: AppSettings
  cloudStatus: CloudSyncStatusInfo
  readOnlyOffline: boolean
  onClearChat: () => Promise<void>
  onDatabaseRestored: () => Promise<void>
  onSubPageChange?: (inSubPage: boolean) => void
  onLockAppNow?: () => void
}

type SettingsSubPage =
  | "root"
  | "profile"
  | "appearance"
  | "biometrics"
  | "ai"
  | "voice"
  | "memory"
  | "cloud"
  | "currency"
  | "storage"
  | "reset"

const MEMORY_CATEGORIES = ["Work", "Study", "Living", "Household", "Goal", "Preference"] as const

const CURRENCY_PRESETS = ["MAD", "USD", "EUR", "GBP", "SAR", "AED"]

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return "—"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function getInitials(name: string | null): string {
  if (!name || !name.trim()) return ""
  const parts = name.trim().split(/\s+/).filter(Boolean)
  return parts
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("")
}

const iosInputClass =
  "w-full h-11 px-3.5 rounded-[10px] bg-[var(--wa-search)] border border-transparent focus:bg-[var(--wa-surface)] focus:border-[var(--wa-blue)] text-[15px] text-[var(--wa-ink)] placeholder:text-[var(--wa-muted)] outline-none transition-colors disabled:opacity-50"

const SettingsRow: React.FC<{
  icon: React.ReactNode
  tileBg: string
  title: string
  value?: React.ReactNode
  badge?: number | null
  hasTopDivider?: boolean
  onClick: () => void
}> = ({ icon, tileBg, title, value, badge, hasTopDivider = false, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="w-full flex items-center ps-4 bg-[var(--wa-surface)] hover:bg-[var(--wa-surface-hover)] active:bg-[var(--wa-surface-active)] transition-colors cursor-pointer text-left"
  >
    <div
      className={`w-[29px] h-[29px] rounded-[7px] flex items-center justify-center text-white shrink-0 ${tileBg}`}
    >
      {icon}
    </div>
    <div
      className={`flex-1 min-w-0 ms-3.5 pe-4 py-3 flex items-center justify-between gap-2 ${
        hasTopDivider ? "border-t border-[var(--wa-divider)]" : ""
      }`}
    >
      <span className="text-[17px] tracking-[-0.3px] text-[var(--wa-ink)] truncate">{title}</span>
      <div className="flex items-center gap-2 shrink-0">
        {badge ? (
          <span className="min-w-[22px] h-[22px] px-1.5 rounded-full bg-[#f12634] text-white text-[12px] font-semibold flex items-center justify-center">
            {badge}
          </span>
        ) : null}
        {value && <span className="text-[15px] text-[var(--wa-muted)]">{value}</span>}
        <ChevronRight className="w-[18px] h-[18px] text-[var(--wa-muted)]" />
      </div>
    </div>
  </button>
)

export const SettingsView: React.FC<SettingsViewProps> = ({
  engine,
  settings,
  cloudStatus,
  readOnlyOffline,
  onClearChat,
  onDatabaseRestored,
  onSubPageChange,
  onLockAppNow,
}) => {
  const [subPage, setSubPage] = useState<SettingsSubPage>("root")
  const [bioSupported, setBioSupported] = useState<boolean | null>(null)
  const [bioEnabled, setBioEnabled] = useState<boolean>(() => Boolean(loadBiometricConfig()?.enabled))
  const [bioBusy, setBioBusy] = useState(false)
  const [bioStatus, setBioStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [confirmResetTokens, setConfirmResetTokens] = useState(false)
  const bioLabel = getDeviceBiometricLabel()

  const handleResetTokenCounter = async () => {
    updateSettings({
      tokenUsageTotals: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    })
    setConfirmResetTokens(false)
    if (engine.isCloudEnabled() && !readOnlyOffline) {
      void engine.syncMetaToCloud().catch(() => {})
    }
  }

  useEffect(() => {
    void isBiometricSupported().then(setBioSupported)
  }, [])
  const [subOverlay, setSubOverlay] = useState<{
    phase: "dragging" | "animating"
    x: number
    closing: boolean
  } | null>(null)
  const subAnimTimerRef = useRef<number | null>(null)
  const subTouchRef = useRef<{
    startX: number
    startY: number
    lastX: number
    lastT: number
    vx: number
    locked: "none" | "horizontal" | "vertical"
  } | null>(null)

  const clearSubTimer = () => {
    if (subAnimTimerRef.current !== null) {
      window.clearTimeout(subAnimTimerRef.current)
      subAnimTimerRef.current = null
    }
  }

  useEffect(() => {
    onSubPageChange?.(subPage !== "root")
  }, [subPage, onSubPageChange])

  const openSubPage = (target: Exclude<SettingsSubPage, "root">) => {
    clearSubTimer()
    const vw = typeof window !== "undefined" ? window.innerWidth : 390
    setSubPage(target)
    setSubOverlay({ phase: "dragging", x: vw, closing: false })
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setSubOverlay({ phase: "animating", x: 0, closing: false })
      })
    })
    subAnimTimerRef.current = window.setTimeout(() => {
      setSubOverlay(null)
      subAnimTimerRef.current = null
    }, 300)
  }

  const goBackToSettingsRoot = () => {
    clearSubTimer()
    const vw = typeof window !== "undefined" ? window.innerWidth : 390
    setSubOverlay({ phase: "dragging", x: 0, closing: true })
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setSubOverlay({ phase: "animating", x: vw, closing: true })
      })
    })
    subAnimTimerRef.current = window.setTimeout(() => {
      setSubPage("root")
      setSubOverlay(null)
      subAnimTimerRef.current = null
    }, 300)
  }

  const handleSubTouchStart = (e: React.TouchEvent) => {
    if (subPage === "root" || e.touches.length !== 1) return
    const t = e.touches[0]
    subTouchRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      lastX: t.clientX,
      lastT: performance.now(),
      vx: 0,
      locked: "none",
    }
  }

  const handleSubTouchMove = (e: React.TouchEvent) => {
    const st = subTouchRef.current
    if (!st || subPage === "root" || e.touches.length !== 1) return
    const t = e.touches[0]
    const dx = t.clientX - st.startX
    const dy = t.clientY - st.startY

    if (st.locked === "none") {
      if (dx > 10 && dx > Math.abs(dy) * 1.25) {
        st.locked = "horizontal"
        clearSubTimer()
      } else if (Math.abs(dy) > 10 || dx < -10) {
        st.locked = "vertical"
        return
      } else {
        return
      }
    }

    if (st.locked === "horizontal") {
      const now = performance.now()
      const dt = Math.max(1, now - st.lastT)
      st.vx = (t.clientX - st.lastX) / dt
      st.lastX = t.clientX
      st.lastT = now
      setSubOverlay({ phase: "dragging", x: Math.max(0, dx), closing: false })
    }
  }

  const handleSubTouchEnd = () => {
    const st = subTouchRef.current
    subTouchRef.current = null
    if (!st || st.locked !== "horizontal" || !subOverlay) return
    const vw = typeof window !== "undefined" ? window.innerWidth : 390
    const shouldClose = subOverlay.x > vw * 0.28 || st.vx > 0.35
    if (shouldClose) {
      setSubOverlay({ phase: "animating", x: vw, closing: true })
      subAnimTimerRef.current = window.setTimeout(() => {
        setSubPage("root")
        setSubOverlay(null)
        subAnimTimerRef.current = null
      }, 290)
    } else {
      setSubOverlay({ phase: "animating", x: 0, closing: false })
      subAnimTimerRef.current = window.setTimeout(() => {
        setSubOverlay(null)
        subAnimTimerRef.current = null
      }, 260)
    }
  }

  useEffect(() => {
    return () => clearSubTimer()
  }, [])

  const [apiKeyDraft, setApiKeyDraft] = useState(settings.apiKey)
  const [showKey, setShowKey] = useState(false)
  const [geminiKeyDraft, setGeminiKeyDraft] = useState(settings.voiceTranscription.apiKey)
  const [showGeminiKey, setShowGeminiKey] = useState(false)
  const [testingGemini, setTestingGemini] = useState(false)
  const [geminiConnResult, setGeminiConnResult] = useState<{ ok: boolean; text: string } | null>(
    null
  )
  const [vocabInput, setVocabInput] = useState("")
  const [copiedSecret, setCopiedSecret] = useState<"api" | "gemini" | "url" | "token" | "key" | null>(null)
  const [readyCopySlot, setReadyCopySlot] = useState<"api" | "gemini" | "url" | "token" | "key" | null>(null)
  const readyCopyTimerRef = useRef<number | null>(null)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [baseUrlDraft, setBaseUrlDraft] = useState(settings.apiBaseUrl)
  const [currencyDraft, setCurrencyDraft] = useState(settings.defaultCurrency ?? "")

  // Turso Cloud SQLite Sync drafts
  const [tursoUrlDraft, setTursoUrlDraft] = useState(settings.tursoUrl)
  const [tursoTokenDraft, setTursoTokenDraft] = useState(settings.tursoAuthToken)
  const [tursoKeyDraft, setTursoKeyDraft] = useState(settings.tursoEncryptionKey)
  const [showTursoUrl, setShowTursoUrl] = useState(false)
  const [showTursoToken, setShowTursoToken] = useState(false)
  const [showTursoKey, setShowTursoKey] = useState(false)
  const [showTursoGuide, setShowTursoGuide] = useState(!settings.tursoUrl)
  const [testingTurso, setTestingTurso] = useState(false)
  const [syncingAction, setSyncingAction] = useState<string | null>(null)
  const [tursoResult, setTursoResult] = useState<{ ok: boolean; text: string } | null>(null)

  // Always re-mask all 4 secret fields & clear unlocked copy slots whenever leaving AI or Cloud sub-pages
  useEffect(() => {
    if (subPage !== "ai") setShowKey(false)
    if (subPage !== "voice") setShowGeminiKey(false)
    if (subPage !== "cloud") {
      setShowTursoUrl(false)
      setShowTursoToken(false)
      setShowTursoKey(false)
    }
    setReadyCopySlot(null)
    if (readyCopyTimerRef.current !== null) {
      window.clearTimeout(readyCopyTimerRef.current)
      readyCopyTimerRef.current = null
    }
  }, [subPage])

  const [fullNameDraft, setFullNameDraft] = useState(settings.profile.fullName ?? "")
  const [genderDraft, setGenderDraft] = useState<string>(settings.profile.gender ?? "")
  const [dobDraft, setDobDraft] = useState(settings.profile.dateOfBirth ?? "")

  // AI Instructions & Memory states
  const [memorySubTab, setMemorySubTab] = useState<"memories" | "instructions">("memories")
  const [customInstructionsDraft, setCustomInstructionsDraft] = useState(
    settings.customInstructions ?? ""
  )
  const [showAddMemory, setShowAddMemory] = useState(false)
  const [newMemContent, setNewMemContent] = useState("")
  const [newMemCategory, setNewMemCategory] = useState<string>("Work")
  const [editingMemId, setEditingMemId] = useState<string | null>(null)
  const [editMemContent, setEditMemContent] = useState("")
  const [editMemCategory, setEditMemCategory] = useState("")
  const [showBuiltInRules, setShowBuiltInRules] = useState(false)
  const [activeCoreRuleTab, setActiveCoreRuleTab] = useState<SystemPromptSectionKey>("shared")
  const [coreRuleDrafts, setCoreRuleDrafts] = useState<Record<SystemPromptSectionKey, string>>(() => ({
    shared: getEffectiveSystemPromptSection("shared", settings.systemPromptOverrides),
    accountant: getEffectiveSystemPromptSection("accountant", settings.systemPromptOverrides),
    analyst: getEffectiveSystemPromptSection("analyst", settings.systemPromptOverrides),
    advisor: getEffectiveSystemPromptSection("advisor", settings.systemPromptOverrides),
  }))

  const [testingConn, setTestingConn] = useState(false)
  const [connResult, setConnResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null)
  const [storageStats, setStorageStats] = useState<{
    sqliteBytes: number
    snapshotCount: number
    usageBytes: number | null
  }>({ sqliteBytes: 0, snapshotCount: 0, usageBytes: null })

  const [confirmResetDb, setConfirmResetDb] = useState(false)
  const [confirmClearChat, setConfirmClearChat] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    setApiKeyDraft(settings.apiKey)
    setGeminiKeyDraft(settings.voiceTranscription.apiKey)
    setBaseUrlDraft(settings.apiBaseUrl)
    setCurrencyDraft(settings.defaultCurrency ?? "")
    setTursoUrlDraft(settings.tursoUrl)
    setTursoTokenDraft(settings.tursoAuthToken)
    setTursoKeyDraft(settings.tursoEncryptionKey)
    setFullNameDraft(settings.profile.fullName ?? "")
    setGenderDraft(settings.profile.gender ?? "")
    setDobDraft(settings.profile.dateOfBirth ?? "")
    setCustomInstructionsDraft(settings.customInstructions ?? "")
    setCoreRuleDrafts({
      shared: getEffectiveSystemPromptSection("shared", settings.systemPromptOverrides),
      accountant: getEffectiveSystemPromptSection("accountant", settings.systemPromptOverrides),
      analyst: getEffectiveSystemPromptSection("analyst", settings.systemPromptOverrides),
      advisor: getEffectiveSystemPromptSection("advisor", settings.systemPromptOverrides),
    })
  }, [settings])

  useEffect(() => {
    const loadStats = async () => {
      try {
        const bytes = engine.exportSqliteBytes().byteLength
        const snaps = await engine.getPersistence().listSnapshots()
        const est = await engine.getPersistence().getStorageEstimate()
        setStorageStats({
          sqliteBytes: bytes,
          snapshotCount: snaps.length,
          usageBytes: est.usageBytes,
        })
      } catch {
        // ignore
      }
    }
    void loadStats()
  }, [engine, settings, cloudStatus])

  const notify = (ok: boolean, text: string) => {
    setFeedback({ ok, text })
    setTimeout(() => setFeedback(null), 5000)
  }

  const confirmManualBiometric = async (): Promise<boolean> => {
    try {
      const ok = await verifyActionPasskey()
      if (!ok) {
        notify(false, `${bioLabel} verification was cancelled.`)
        return false
      }
      return true
    } catch (err) {
      notify(false, err instanceof Error ? err.message : `${bioLabel} verification failed.`)
      return false
    }
  }

  const writeClipboardNow = async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        return true
      }
    } catch {
      // fall through to execCommand fallback
    }
    try {
      const ta = document.createElement("textarea")
      ta.value = text
      ta.setAttribute("readonly", "")
      ta.style.position = "fixed"
      ta.style.top = "-9999px"
      ta.style.opacity = "0"
      document.body.appendChild(ta)
      ta.focus()
      ta.select()
      ta.setSelectionRange(0, text.length)
      const ok = document.execCommand("copy")
      document.body.removeChild(ta)
      return ok
    } catch {
      return false
    }
  }

  const markCopied = (slot: "api" | "gemini" | "url" | "token" | "key") => {
    setReadyCopySlot(null)
    if (readyCopyTimerRef.current !== null) {
      window.clearTimeout(readyCopyTimerRef.current)
      readyCopyTimerRef.current = null
    }
    setCopiedSecret(slot)
    notify(true, "Copied to clipboard.")
    setTimeout(() => {
      setCopiedSecret((prev) => (prev === slot ? null : prev))
    }, 2000)
  }

  const copyTextSecurely = async (
    value: string,
    slot: "api" | "gemini" | "url" | "token" | "key"
  ) => {
    const trimmed = value.trim()
    if (!trimmed) {
      notify(false, "Nothing to copy.")
      return
    }

    // If user JUST verified biometrics for this slot (<10s ago), copy synchronously inside this click gesture
    if (readyCopySlot === slot) {
      const ok = await writeClipboardNow(trimmed)
      if (ok) {
        markCopied(slot)
      } else {
        notify(false, "Browser blocked clipboard access. Tap the eye icon to reveal and copy manually.")
      }
      return
    }

    // Start biometric verification AND (synchronously inside click gesture) bind a ClipboardItem promise
    // so Safari / Chrome can complete copy in 1 single click as soon as Touch ID / Face ID resolves.
    const authPromise = confirmManualBiometric()
    let clipboardItemPromise: Promise<boolean> = Promise.resolve(false)

    if (typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function") {
      try {
        const blobPromise = authPromise.then((ok) => {
          if (!ok) throw new Error("cancelled")
          return new Blob([trimmed], { type: "text/plain" })
        })
        clipboardItemPromise = navigator.clipboard
          .write([new ClipboardItem({ "text/plain": blobPromise })])
          .then(() => true)
          .catch(() => false)
      } catch {
        clipboardItemPromise = Promise.resolve(false)
      }
    }

    const verified = await authPromise
    if (!verified) return

    if (await clipboardItemPromise) {
      markCopied(slot)
      return
    }

    // Fallback 1: direct write right after biometric sheet dismisses
    if (await writeClipboardNow(trimmed)) {
      markCopied(slot)
      return
    }

    // Fallback 2: browser expired user-gesture activation during Touch ID modal -> arm 1-tap synchronous Copy
    setReadyCopySlot(slot)
    if (readyCopyTimerRef.current !== null) {
      window.clearTimeout(readyCopyTimerRef.current)
    }
    readyCopyTimerRef.current = window.setTimeout(() => {
      setReadyCopySlot((prev) => (prev === slot ? null : prev))
      readyCopyTimerRef.current = null
    }, 10000)
    notify(true, "Verified! Tap the highlighted Copy button now to copy.")
  }

  const toggleSecretVisibility = async (
    currentlyVisible: boolean,
    setter: React.Dispatch<React.SetStateAction<boolean>>
  ) => {
    if (currentlyVisible) {
      setter(false)
      return
    }
    if (!(await confirmManualBiometric())) return
    setter(true)
  }

  const handleSaveApiSettings = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!(await confirmManualBiometric())) return
    try {
      updateSettings({
        apiKey: apiKeyDraft.trim(),
        model: DEFAULT_MODEL_ID,
        thinkingEnabled: false,
        apiBaseUrl: baseUrlDraft.trim() || DEFAULT_API_BASE_URL,
      })
      notify(true, "AI settings saved on this device.")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Invalid settings value.")
    }
  }

  const handleSaveCurrency = async (nextCurrency: string | null) => {
    if (readOnlyOffline) {
      notify(false, "Offline Read-Only: reconnect before changing Default Currency.")
      return
    }
    if (!(await confirmManualBiometric())) return
    try {
      const normalizedCur = nextCurrency && nextCurrency.trim()
        ? normalizeCurrencyCode(nextCurrency)
        : null
      updateSettings({ defaultCurrency: normalizedCur })
      if (engine.isCloudEnabled() && engine.isOnline()) {
        await engine.syncMetaToCloud()
      }
      notify(
        true,
        normalizedCur
          ? `Default currency set to ${normalizedCur}.`
          : "Default currency cleared. Accountant will ask before recording."
      )
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Invalid currency code.")
    }
  }

  const handleSaveGeminiKey = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!(await confirmManualBiometric())) return
    updateSettings({
      voiceTranscription: { apiKey: geminiKeyDraft.trim() },
    })
    notify(true, geminiKeyDraft.trim() ? "Gemini API key saved on this device." : "Gemini API key cleared.")
  }

  const handleTestGeminiConnection = async () => {
    setTestingGemini(true)
    setGeminiConnResult(null)
    try {
      const res = await testGeminiTranscribeConnection(geminiKeyDraft)
      setGeminiConnResult({ ok: res.ok, text: res.message })
    } finally {
      setTestingGemini(false)
    }
  }

  const updateVoicePref = (
    patch: Partial<Omit<AppSettings["voiceTranscription"], "apiKey">>
  ) => {
    updateSettings({ voiceTranscription: patch })
    if (engine.isCloudEnabled() && !readOnlyOffline) {
      void engine.syncMetaToCloud().catch(() => {})
    }
  }

  const handleAddVocabularyTerm = (e?: React.FormEvent) => {
    e?.preventDefault()
    const raw = vocabInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
    if (raw.length === 0) return
    const nextVocab = Array.from(
      new Set([...settings.voiceTranscription.customVocabulary, ...raw])
    ).slice(0, 1000)
    // Custom vocabulary is mutually exclusive with word timestamps & speaker labels in gemini-transcribe-1
    updateVoicePref({
      customVocabulary: nextVocab,
      wordTimestamps: false,
      speakerLabels: false,
    })
    setVocabInput("")
  }

  const handleRemoveVocabularyTerm = (term: string) => {
    updateVoicePref({
      customVocabulary: settings.voiceTranscription.customVocabulary.filter((t) => t !== term),
    })
  }

  const handleTestConnection = async () => {
    setTestingConn(true)
    setConnResult(null)
    const res = await testDeepSeekConnection(
      apiKeyDraft.trim(),
      baseUrlDraft.trim() || DEFAULT_API_BASE_URL
    )
    setTestingConn(false)
    if (res.ok) {
      setConnResult({
        ok: true,
        text: res.hasFlashModel
          ? `Connected! deepseek-flash verified (${res.models.length} models).`
          : `Connected (${res.models.length} models available).`,
      })
    } else {
      setConnResult({ ok: false, text: res.error || "Connection failed." })
    }
  }

  const handleConnectAndSyncTurso = async (e: React.FormEvent) => {
    e.preventDefault()
    const url = tursoUrlDraft.trim()
    const token = tursoTokenDraft.trim()
    const encKey = tursoKeyDraft.trim()
    if (!url || !token) {
      setTursoResult({ ok: false, text: "Enter both your Turso Database URL and Auth Token." })
      return
    }
    if (encKey && encKey.length < 6) {
      setTursoResult({
        ok: false,
        text: "Encryption Key must be at least 6 characters (or leave empty).",
      })
      return
    }
    if (!(await confirmManualBiometric())) return
    setTestingTurso(true)
    setTursoResult(null)

    const test = await testTursoConnection(url, token)
    if (!test.ok) {
      setTestingTurso(false)
      setTursoResult({ ok: false, text: test.error || "Could not connect to Turso." })
      return
    }

    updateSettings({
      tursoUrl: url,
      tursoAuthToken: token,
      tursoEncryptionKey: encKey,
    })

    try {
      const syncRes = await engine.syncWithCloud("auto")
      await onDatabaseRestored()
      const scrubbedNote =
        syncRes.scrubbedTables && syncRes.scrubbedTables.length > 0
          ? ` Cleaned ${syncRes.scrubbedTables.length} legacy table(s).`
          : ""
      const encPrefix = syncRes.encrypted ? "[Encrypted] " : ""
      const actionMsg =
        syncRes.action === "pushed"
          ? `${encPrefix}Connected & uploaded your ledger!${scrubbedNote}`
          : syncRes.action === "pulled"
            ? `${encPrefix}Connected & restored your cloud ledger!`
            : `${encPrefix}Connected & up to date.`
      setTursoResult({
        ok: true,
        text: `${actionMsg} (rev #${syncRes.revision ?? 0})`,
      })
      setShowTursoGuide(false)
    } catch (err) {
      setTursoResult({
        ok: false,
        text: err instanceof Error ? err.message : "Connected, but initial sync failed.",
      })
    } finally {
      setTestingTurso(false)
    }
  }

  const handleGenerateKey = async () => {
    if (tursoKeyDraft.trim()) {
      if (!(await confirmManualBiometric())) return
    }
    const key = generateStrongVaultKey()
    setTursoKeyDraft(key)
    setShowTursoKey(false)
    notify(true, "New encryption key generated. Tap the eye or copy button to verify & access it.")
  }

  const handleManualCloudAction = async (mode: "auto" | "pull" | "push") => {
    if (mode === "pull" || mode === "push") {
      if (!(await confirmManualBiometric())) return
    }
    setSyncingAction(mode)
    setTursoResult(null)
    try {
      const res = await engine.syncWithCloud(mode)
      await onDatabaseRestored()
      setTursoResult({
        ok: true,
        text:
          res.action === "pushed"
            ? `Pushed local ledger to cloud (rev #${res.revision ?? 0}).`
            : res.action === "pulled"
              ? `Pulled latest ledger from cloud (rev #${res.revision ?? 0}).`
              : `Already up to date (rev #${res.revision ?? 0}).`,
      })
    } catch (err) {
      setTursoResult({
        ok: false,
        text: err instanceof Error ? err.message : "Cloud sync failed.",
      })
    } finally {
      setSyncingAction(null)
    }
  }

  const handleDisconnectTurso = async () => {
    if (!(await confirmManualBiometric())) return
    updateSettings({
      tursoUrl: "",
      tursoAuthToken: "",
      tursoEncryptionKey: "",
      tursoLastSyncedAt: null,
    })
    setShowTursoUrl(false)
    setShowTursoToken(false)
    setShowTursoKey(false)
    setTursoResult(null)
    notify(true, "Disconnected Cloud Sync. Local cached data kept.")
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault()
    if (readOnlyOffline) {
      notify(false, "Offline Read-Only: reconnect to update your profile.")
      return
    }
    if (!(await confirmManualBiometric())) return
    try {
      const nextGender: GenderOption =
        genderDraft === "Male" || genderDraft === "Female" ? genderDraft : null
      const trimmedDob = dobDraft.trim() || null
      const dobChanged = trimmedDob !== settings.profile.dateOfBirth
      const isPartialDob = trimmedDob !== null && trimmedDob.length < 10
      updateSettings({
        profile: {
          fullName: fullNameDraft.trim() || null,
          gender: nextGender,
          dateOfBirth: trimmedDob,
          dobIsEstimated: dobChanged ? isPartialDob : settings.profile.dobIsEstimated,
        },
      })
      if (engine.isCloudEnabled() && engine.isOnline()) {
        await engine.syncMetaToCloud()
      }
      notify(true, "Profile saved.")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Failed to save profile.")
    }
  }

  const handleExportSqlite = () => {
    try {
      const bytes = engine.exportSqliteBytes()
      const dateStr = new Date().toISOString().slice(0, 10)
      triggerDownload(
        new Blob([new Uint8Array(bytes)], { type: "application/x-sqlite3" }),
        `trace-ledger-${dateStr}.sqlite`
      )
      notify(true, "Exported .sqlite backup.")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Export failed.")
    }
  }

  const handleExportJson = async () => {
    try {
      const backup = await engine.exportFullJsonBackup()
      const dateStr = new Date().toISOString().slice(0, 10)
      triggerDownload(
        new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }),
        `trace-backup-${dateStr}.json`
      )
      notify(true, "Exported JSON backup (secrets excluded).")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "JSON export failed.")
    }
  }

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    if (readOnlyOffline) {
      notify(false, "Offline Read-Only: reconnect to import a backup.")
      return
    }
    if (!(await confirmManualBiometric())) return
    try {
      if (file.name.toLowerCase().endsWith(".json")) {
        const text = await file.text()
        const res = await engine.importFullJsonBackup(text)
        await onDatabaseRestored()
        notify(true, `Imported backup (${res.restoredMessages} chat messages restored).`)
      } else {
        const buf = await file.arrayBuffer()
        await engine.importSqliteBytes(new Uint8Array(buf), file.name)
        await onDatabaseRestored()
        notify(true, `Imported "${file.name}".`)
      }
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Import failed.")
    }
  }

  const handleResetDatabase = async () => {
    if (readOnlyOffline) {
      notify(false, "Offline Read-Only: reconnect before resetting.")
      return
    }
    if (!(await confirmManualBiometric())) return
    try {
      await engine.factoryResetDatabase()
      await onDatabaseRestored()
      setConfirmResetDb(false)
      notify(true, "Database reset to a clean empty ledger.")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Failed to reset database.")
    }
  }

  const handleClearAllChats = async () => {
    if (!(await confirmManualBiometric())) return
    try {
      await onClearChat()
      setConfirmClearChat(false)
      notify(true, "All chat messages cleared.")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Failed to clear chats.")
    }
  }

  const handleSelectTheme = (mode: ThemeMode) => {
    updateSettings({ themeMode: mode })
    applyThemeMode(mode)
    notify(
      true,
      mode === "system"
        ? "Appearance set to Automatic (follows device)."
        : mode === "dark"
          ? "Dark mode enabled."
          : "Light mode enabled."
    )
  }

  const handleEnableBiometrics = async () => {
    setBioBusy(true)
    setBioStatus(null)
    try {
      await enrollBiometricLock()
      setBioEnabled(true)
      setBioStatus({
        ok: true,
        text: `${bioLabel} lock enabled on this device. Trace will ask for ${bioLabel} after being fully closed and reopened.`,
      })
    } catch (err) {
      setBioStatus({
        ok: false,
        text: err instanceof Error ? err.message : `Could not set up ${bioLabel}.`,
      })
    } finally {
      setBioBusy(false)
    }
  }

  const handleDisableBiometrics = async () => {
    setBioBusy(true)
    setBioStatus(null)
    try {
      const ok = await verifyBiometricLock()
      if (!ok) {
        setBioStatus({ ok: false, text: `${bioLabel} verification was cancelled.` })
        return
      }
      disableLaunchLockOnly()
      setBioEnabled(false)
      setBioStatus({
        ok: true,
        text: `${bioLabel} launch lock disabled. Your passkey still protects AI changes.`,
      })
    } catch (err) {
      setBioStatus({
        ok: false,
        text: err instanceof Error ? err.message : `${bioLabel} verification failed.`,
      })
    } finally {
      setBioBusy(false)
    }
  }

  const handleSaveCustomInstructions = async (e: React.FormEvent) => {
    e.preventDefault()
    if (readOnlyOffline) {
      notify(false, "Offline Read-Only: reconnect to update instructions.")
      return
    }
    if (!(await confirmManualBiometric())) return
    try {
      updateSettings({ customInstructions: customInstructionsDraft.trim() })
      if (engine.isCloudEnabled() && engine.isOnline()) {
        await engine.syncMetaToCloud()
      }
      notify(true, "Custom instructions saved.")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Failed to save instructions.")
    }
  }

  const handleSaveCoreRuleSection = async (key: SystemPromptSectionKey) => {
    if (readOnlyOffline) {
      notify(false, "Offline Read-Only: reconnect to edit core rules.")
      return
    }
    if (!(await confirmManualBiometric())) return
    try {
      const trimmed = (coreRuleDrafts[key] ?? "").trim()
      const defaultText = DEFAULT_SYSTEM_PROMPT_SECTIONS[key].trim()
      const nextValue = !trimmed || trimmed === defaultText ? null : trimmed
      updateSettings({
        systemPromptOverrides: {
          [key]: nextValue,
        },
      })
      if (engine.isCloudEnabled() && engine.isOnline()) {
        await engine.syncMetaToCloud()
      }
      const label = SYSTEM_PROMPT_SECTION_META.find((m) => m.key === key)?.label ?? "Core"
      notify(
        true,
        nextValue ? `${label} core rules saved.` : `${label} core rules restored to built-in default.`
      )
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Failed to save core rules.")
    }
  }

  const handleResetCoreRuleSection = async (key: SystemPromptSectionKey) => {
    if (readOnlyOffline) {
      notify(false, "Offline Read-Only: reconnect to reset core rules.")
      return
    }
    if (!(await confirmManualBiometric())) return
    try {
      updateSettings({
        systemPromptOverrides: {
          [key]: null,
        },
      })
      setCoreRuleDrafts((prev) => ({
        ...prev,
        [key]: DEFAULT_SYSTEM_PROMPT_SECTIONS[key],
      }))
      if (engine.isCloudEnabled() && engine.isOnline()) {
        await engine.syncMetaToCloud()
      }
      const label = SYSTEM_PROMPT_SECTION_META.find((m) => m.key === key)?.label ?? "Core"
      notify(true, `${label} rules reset to built-in default.`)
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Failed to reset core rules.")
    }
  }

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault()
    if (readOnlyOffline) {
      notify(false, "Offline Read-Only: reconnect to add memory.")
      return
    }
    const content = newMemContent.trim()
    if (!content) {
      notify(false, "Enter a concise fact to memorize.")
      return
    }
    if (!(await confirmManualBiometric())) return
    try {
      const nextItem: AiMemoryItem = {
        id: `mem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        content,
        category: newMemCategory.trim() || null,
        updatedAt: new Date().toISOString(),
      }
      updateSettings({ aiMemories: [nextItem, ...settings.aiMemories] })
      if (engine.isCloudEnabled() && engine.isOnline()) {
        await engine.syncMetaToCloud()
      }
      setNewMemContent("")
      setShowAddMemory(false)
      notify(true, "Memory saved.")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Failed to save memory.")
    }
  }

  const handleSaveMemoryEdit = async (item: AiMemoryItem) => {
    if (readOnlyOffline) {
      notify(false, "Offline Read-Only: reconnect to edit memory.")
      return
    }
    const content = editMemContent.trim()
    if (!content) {
      notify(false, "Memory text cannot be empty.")
      return
    }
    if (!(await confirmManualBiometric())) return
    try {
      const next = settings.aiMemories.map((m) =>
        m.id === item.id
          ? {
              ...m,
              content,
              category: editMemCategory.trim() || null,
              updatedAt: new Date().toISOString(),
            }
          : m
      )
      updateSettings({ aiMemories: next })
      if (engine.isCloudEnabled() && engine.isOnline()) {
        await engine.syncMetaToCloud()
      }
      setEditingMemId(null)
      notify(true, "Memory updated.")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Failed to update memory.")
    }
  }

  const handleDeleteMemory = async (item: AiMemoryItem) => {
    if (readOnlyOffline) {
      notify(false, "Offline Read-Only: reconnect to delete memory.")
      return
    }
    if (!(await confirmManualBiometric())) return
    try {
      const next = settings.aiMemories.filter((m) => m.id !== item.id)
      updateSettings({ aiMemories: next })
      if (engine.isCloudEnabled() && engine.isOnline()) {
        await engine.syncMetaToCloud()
      }
      if (editingMemId === item.id) setEditingMemId(null)
      notify(true, "Memory removed.")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Failed to remove memory.")
    }
  }

  const handleLockNow = () => {
    lockCurrentSession()
    onLockAppNow?.()
  }

  const initials = getInitials(settings.profile.fullName)

  const themeLabel =
    settings.themeMode === "dark"
      ? "Dark"
      : settings.themeMode === "light"
        ? "Light"
        : "Automatic"

  const subPageTitles: Record<Exclude<SettingsSubPage, "root">, string> = {
    profile: "Edit Profile",
    appearance: "Appearance",
    biometrics: `${bioLabel} Lock`,
    ai: "AI Engine",
    voice: "Voice Transcription",
    memory: "Instructions & Memory",
    cloud: "Cloud Sync",
    currency: "Default Currency",
    storage: "Storage & Backups",
    reset: "Clear & Reset",
  }

  const isSubAnimating = subPage !== "root" && subOverlay !== null
  const subOverlayStyle: React.CSSProperties | undefined = isSubAnimating
    ? {
        transform: `translate3d(${subOverlay.x}px, 0, 0)`,
        transition:
          subOverlay.phase === "animating"
            ? "transform 280ms cubic-bezier(0.32, 0.72, 0, 1)"
            : "none",
      }
    : undefined

  return (
    <div
      className={`min-h-full w-full bg-[var(--wa-chrome)] pb-[84px] md:pb-12 ${
        isSubAnimating ? "fixed inset-0 z-40 md:static md:inset-auto overflow-hidden shadow-[-8px_0_24px_rgba(0,0,0,0.14)]" : ""
      }`}
      style={subOverlayStyle}
      onTouchStart={handleSubTouchStart}
      onTouchMove={handleSubTouchMove}
      onTouchEnd={handleSubTouchEnd}
      onTouchCancel={handleSubTouchEnd}
    >
      {/* Mobile-only Fixed Opaque Header on root Settings (iOS 26 no-blur rule) */}
      {subPage === "root" && (
        <header className="md:hidden ios-fixed-header bg-[var(--wa-chrome)] border-b border-[var(--wa-divider)]">
          <div className="w-full px-4 flex items-center justify-between">
            <span className="text-[17px] font-semibold tracking-[-0.35px] text-[var(--wa-ink)]">
              Settings
            </span>
          </div>
        </header>
      )}

      {/* Sub-page iOS Drill-Down Header (fixed opaque on mobile, solid sticky on desktop) */}
      {subPage !== "root" && (
        <header className="ios-fixed-header md:sticky md:top-0 md:z-20 bg-[var(--wa-chrome)] border-b border-[var(--wa-divider)]">
          <div className="w-full max-w-3xl mx-auto px-2 sm:px-6 md:h-[50px] grid grid-cols-3 items-center">
            <button
              type="button"
              onClick={goBackToSettingsRoot}
              className="inline-flex items-center text-[var(--wa-blue)] hover:opacity-75 cursor-pointer justify-self-start"
            >
              <ChevronLeft className="w-6 h-6 -ms-1" strokeWidth={2.2} />
              <span className="text-[17px] -ms-0.5">Settings</span>
            </button>
            <h2 className="text-[17px] font-semibold tracking-[-0.35px] text-[var(--wa-ink)] text-center truncate">
              {subPageTitles[subPage]}
            </h2>
            <div />
          </div>
        </header>
      )}

      <div className="ios-header-offset max-w-3xl mx-auto sm:px-6 pt-4 md:py-4 space-y-6">
        {/* Global feedback banner */}
        {feedback && (
          <div className="px-4 sm:px-0">
            <div
              className={`px-4 py-2.5 rounded-[12px] text-[13.5px] flex items-center gap-2 ${
                feedback.ok
                  ? "bg-[var(--wa-surface)] border border-[var(--wa-divider)] text-[var(--wa-ink)]"
                  : "bg-[#f12634]/10 border border-[#f12634]/25 text-[var(--wa-red)]"
              }`}
            >
              {feedback.ok ? (
                <Check className="w-4 h-4 text-[var(--wa-green-text)] shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          </div>
        )}

        {readOnlyOffline && (
          <div className="px-4 sm:px-0">
            <div className="px-4 py-3 rounded-[12px] bg-[var(--wa-banner-bg)] text-[var(--wa-banner-ink)] flex items-start gap-2.5 text-[13px]">
              <Lock className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                <strong>Offline Read-Only Mode:</strong> You can still export local backups offline.
                Cloud-synced edits unlock once you reconnect.
              </span>
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* ROOT SETTINGS MENU (Pixel-faithful to Figma settings.1)           */}
        {/* ================================================================= */}
        {subPage === "root" && (
          <>
            <div className="hidden md:block px-4 sm:px-0 pt-2">
              <h1 className="text-[32px] sm:text-[34px] font-bold tracking-[-0.5px] leading-[1.1] text-[var(--wa-ink)]">
                Settings
              </h1>
            </div>

            {/* Profile Card (top white card just like Alex in Figma settings.1) */}
            <div className="bg-[var(--wa-surface)] border-y sm:border border-[var(--wa-divider)] sm:rounded-[12px] overflow-hidden">
              <button
                type="button"
                onClick={() => openSubPage("profile")}
                className="w-full px-4 py-3.5 flex items-center gap-3.5 text-left hover:bg-[var(--wa-surface-hover)] active:bg-[var(--wa-surface-active)] transition-colors cursor-pointer"
              >
                <div className="w-[56px] h-[56px] rounded-full bg-[var(--wa-blue)]/15 text-[var(--wa-blue)] flex items-center justify-center shrink-0 text-[20px] font-semibold">
                  {initials || <User className="w-7 h-7" />}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-[21px] font-medium tracking-[-0.4px] text-[var(--wa-ink-strong)] truncate">
                    {settings.profile.fullName || "Your Profile"}
                  </p>
                  <p className="text-[15px] text-[var(--wa-muted)] truncate">
                    {[
                      settings.defaultCurrency ? `Currency: ${settings.defaultCurrency}` : "Currency unset",
                      settings.profile.gender,
                      settings.profile.dateOfBirth,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <ChevronRight className="w-5 h-5 text-[var(--wa-muted)] shrink-0" />
              </button>
            </div>

            {/* Group 1: AI Engine & Cloud Sync */}
            <div className="bg-[var(--wa-surface)] border-y sm:border border-[var(--wa-divider)] sm:rounded-[12px] overflow-hidden">
              <SettingsRow
                icon={<KeyRound className="w-[17px] h-[17px]" />}
                tileBg="bg-[#0e7ef8]"
                title="AI Engine & API Key"
                value={settings.apiKey ? "Flash" : undefined}
                badge={!settings.apiKey ? 1 : null}
                onClick={() => openSubPage("ai")}
              />
              <SettingsRow
                icon={<Mic className="w-[17px] h-[17px]" />}
                tileBg="bg-[#34c759]"
                title="Voice Transcription"
                value={settings.voiceTranscription.apiKey ? "Ready" : "Off"}
                hasTopDivider
                onClick={() => openSubPage("voice")}
              />
              <SettingsRow
                icon={<Brain className="w-[17px] h-[17px]" />}
                tileBg="bg-[#5856d6]"
                title="Instructions & Memory"
                value={
                  settings.aiMemories.length > 0
                    ? `${settings.aiMemories.length} ${settings.aiMemories.length === 1 ? "memory" : "memories"}`
                    : settings.customInstructions.trim()
                      ? "Custom"
                      : "Default"
                }
                hasTopDivider
                onClick={() => openSubPage("memory")}
              />
              <SettingsRow
                icon={
                  cloudStatus.encrypted ? (
                    <ShieldCheck className="w-[17px] h-[17px]" />
                  ) : (
                    <Cloud className="w-[17px] h-[17px]" />
                  )
                }
                tileBg="bg-[#00c7be]"
                title="Cloud Sync & Encryption"
                value={
                  cloudStatus.enabled
                    ? cloudStatus.encrypted
                      ? "Encrypted"
                      : "Connected"
                    : "Off"
                }
                hasTopDivider
                onClick={() => openSubPage("cloud")}
              />
            </div>

            {/* Group 2: Appearance, Biometrics, Currency & Backups */}
            <div className="bg-[var(--wa-surface)] border-y sm:border border-[var(--wa-divider)] sm:rounded-[12px] overflow-hidden">
              <SettingsRow
                icon={
                  settings.themeMode === "dark" ? (
                    <Moon className="w-[17px] h-[17px]" />
                  ) : (
                    <Sun className="w-[17px] h-[17px]" />
                  )
                }
                tileBg="bg-[#5856d6]"
                title="Appearance"
                value={themeLabel}
                onClick={() => openSubPage("appearance")}
              />
              <SettingsRow
                icon={<Fingerprint className="w-[17px] h-[17px]" />}
                tileBg="bg-[#0e7ef8]"
                title={`App Lock (${bioLabel})`}
                value={bioEnabled ? "On" : "Off"}
                hasTopDivider
                onClick={() => openSubPage("biometrics")}
              />
              <SettingsRow
                icon={<Coins className="w-[17px] h-[17px]" />}
                tileBg="bg-[#40dc5d]"
                title="Default Currency"
                value={settings.defaultCurrency ?? "Ask me"}
                hasTopDivider
                onClick={() => openSubPage("currency")}
              />
              <SettingsRow
                icon={<HardDrive className="w-[17px] h-[17px]" />}
                tileBg="bg-[#ff9500]"
                title="Storage & Backups"
                value={formatBytes(storageStats.sqliteBytes)}
                hasTopDivider
                onClick={() => openSubPage("storage")}
              />
            </div>

            {/* Group 3: Clear & Reset */}
            <div className="bg-[var(--wa-surface)] border-y sm:border border-[var(--wa-divider)] sm:rounded-[12px] overflow-hidden">
              <SettingsRow
                icon={<Trash2 className="w-[17px] h-[17px]" />}
                tileBg="bg-[#f12634]"
                title="Clear Chats & Reset Data"
                onClick={() => openSubPage("reset")}
              />
            </div>

            <p className="px-4 sm:px-1 text-[12.5px] text-[var(--wa-muted)] text-center">
              Trace runs 100% client-side with zero backend server. API keys and encryption keys
              never leave your device.
            </p>
          </>
        )}

        {/* ================================================================= */}
        {/* SUB-PAGE: APPEARANCE (AUTOMATIC / LIGHT / DARK)                   */}
        {/* ================================================================= */}
        {subPage === "appearance" && (
          <div className="px-4 sm:px-0 space-y-4">
            <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
              {(
                [
                  {
                    id: "system" as const,
                    title: "Automatic",
                    subtitle: "Matches your iPhone or Mac system appearance",
                  },
                  {
                    id: "light" as const,
                    title: "Light",
                    subtitle: "Classic bright WhatsApp iOS palette",
                  },
                  {
                    id: "dark" as const,
                    title: "Dark",
                    subtitle: "Pure black OLED dark mode",
                  },
                ]
              ).map((opt, idx) => {
                const selected = settings.themeMode === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSelectTheme(opt.id)}
                    className={`w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--wa-surface-hover)] cursor-pointer transition-colors ${
                      idx > 0 ? "border-t border-[var(--wa-divider)]" : ""
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-[16px] font-medium text-[var(--wa-ink)]">{opt.title}</p>
                      <p className="text-[13px] text-[var(--wa-muted)]">{opt.subtitle}</p>
                    </div>
                    {selected && <Check className="w-5 h-5 text-[var(--wa-blue)] shrink-0" />}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* SUB-PAGE: BIOMETRIC APP LOCK (FACE ID / TOUCH ID)                 */}
        {/* ================================================================= */}
        {subPage === "biometrics" && (
          <div className="px-4 sm:px-0 space-y-4">
            {/* Native iOS Screen Lock Toggle Card */}
            <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
              <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-[9px] bg-[var(--wa-blue)]/15 text-[var(--wa-blue)] flex items-center justify-center shrink-0">
                    <Fingerprint className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[16px] font-medium text-[var(--wa-ink)] leading-snug">
                      Require {bioLabel}
                    </p>
                    <p className="text-[12.5px] text-[var(--wa-muted)] leading-snug">
                      Ask on every fresh open and every 5 minutes
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={bioEnabled}
                  aria-label={`Require ${bioLabel}`}
                  disabled={bioBusy || (!bioEnabled && bioSupported === false)}
                  onClick={() =>
                    void (bioEnabled ? handleDisableBiometrics() : handleEnableBiometrics())
                  }
                  className={`relative inline-flex h-[31px] w-[51px] shrink-0 items-center rounded-full p-[2px] transition-colors cursor-pointer disabled:opacity-45 ${
                    bioEnabled ? "bg-[var(--wa-green)]" : "bg-[var(--wa-bar-border)]"
                  }`}
                >
                  <span
                    className={`inline-block h-[27px] w-[27px] rounded-full bg-white shadow-[0_2px_4px_rgba(0,0,0,0.28)] transition-transform ${
                      bioEnabled ? "translate-x-[20px]" : "translate-x-0"
                    }`}
                  />
                </button>
              </div>
            </div>

            {bioSupported === false && (
              <div className="p-3.5 rounded-[12px] bg-[var(--wa-banner-bg)] text-[var(--wa-banner-ink)] text-[13.5px] leading-snug">
                {bioLabel} is not detected in this browser window. Open Trace over HTTPS on Safari
                or Chrome on a device with Touch ID or Face ID.
              </div>
            )}

            {bioStatus && (
              <div
                className={`p-3.5 rounded-[12px] text-[13.5px] flex items-start gap-2.5 ${
                  bioStatus.ok
                    ? "bg-[var(--wa-bubble-out)] text-[var(--wa-ink)]"
                    : "bg-[#f12634]/12 text-[var(--wa-red)]"
                }`}
              >
                {bioStatus.ok ? (
                  <Check className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span>{bioStatus.text}</span>
              </div>
            )}

            {/* Full-Height Native iOS Primary Action Button (never squished on mobile) */}
            {!bioEnabled ? (
              <button
                type="button"
                disabled={bioBusy || bioSupported === false}
                onClick={() => void handleEnableBiometrics()}
                className="w-full min-h-[50px] px-4 py-3 rounded-[14px] bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] active:opacity-90 disabled:bg-[var(--wa-bar-border)] text-white text-[16px] font-semibold cursor-pointer transition-colors"
              >
                {bioBusy ? `Setting up ${bioLabel}...` : `Enable ${bioLabel} Lock`}
              </button>
            ) : (
              <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
                <button
                  type="button"
                  disabled={bioBusy}
                  onClick={handleLockNow}
                  className="w-full min-h-[48px] px-4 py-3 text-left text-[16px] font-medium text-[var(--wa-blue)] hover:bg-[var(--wa-surface-hover)] cursor-pointer transition-colors disabled:opacity-50"
                >
                  Lock Now &amp; Test {bioLabel}
                </button>
                <button
                  type="button"
                  disabled={bioBusy}
                  onClick={() => void handleEnableBiometrics()}
                  className="w-full min-h-[48px] px-4 py-3 border-t border-[var(--wa-divider)] text-left text-[16px] font-medium text-[var(--wa-ink)] hover:bg-[var(--wa-surface-hover)] cursor-pointer transition-colors disabled:opacity-50"
                >
                  {bioBusy ? `Setting up ${bioLabel}...` : `Re-register ${bioLabel} on This Device`}
                </button>
                <button
                  type="button"
                  disabled={bioBusy}
                  onClick={() => void handleDisableBiometrics()}
                  className="w-full min-h-[48px] px-4 py-3 border-t border-[var(--wa-divider)] text-left text-[16px] font-medium text-[var(--wa-red)] hover:bg-[var(--wa-surface-hover)] cursor-pointer transition-colors disabled:opacity-50"
                >
                  {bioBusy ? "Verifying..." : `Turn Off ${bioLabel} Lock`}
                </button>
              </div>
            )}

            <p className="px-1 text-[12.5px] text-[var(--wa-muted)] leading-relaxed">
              Saved per device, so enable it separately on your phone and computer. Trace re-locks
              every time you close the app/tab and every 5 minutes while open. This same passkey
              also protects AI writes, manual edits/undos, and viewing or copying secrets.
            </p>
          </div>
        )}

        {/* ================================================================= */}
        {/* SUB-PAGE: PROFILE                                                 */}
        {/* ================================================================= */}
        {subPage === "profile" && (
          <form onSubmit={handleSaveProfile} className="px-4 sm:px-0 space-y-5">
            <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] p-4 space-y-4">
              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[var(--wa-muted)]">Full Name</label>
                <input
                  value={fullNameDraft}
                  onChange={(e) => setFullNameDraft(e.target.value)}
                  disabled={readOnlyOffline}
                  placeholder="Optional"
                  className={iosInputClass}
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[var(--wa-muted)]">Gender</label>
                <select
                  value={genderDraft}
                  onChange={(e) => setGenderDraft(e.target.value)}
                  disabled={readOnlyOffline}
                  className={iosInputClass}
                >
                  <option value="">Not set</option>
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[var(--wa-muted)]">
                  Date of Birth{" "}
                  {settings.profile.dobIsEstimated && settings.profile.dateOfBirth && (
                    <span className="text-[var(--wa-blue)]">(birth year only)</span>
                  )}
                </label>
                <input
                  type="text"
                  value={dobDraft}
                  onChange={(e) => setDobDraft(e.target.value)}
                  disabled={readOnlyOffline}
                  placeholder="YYYY, YYYY-MM, or YYYY-MM-DD"
                  className={iosInputClass}
                />
                <p className="text-[12px] text-[var(--wa-muted)]">
                  If you mention your name, gender, birthday, or age in chat, Accountant updates
                  this automatically.
                </p>
              </div>
            </div>

            <button
              type="submit"
              disabled={readOnlyOffline}
              className="w-full h-11 rounded-[12px] bg-[#0e7ef8] hover:bg-[var(--wa-blue-hover)] disabled:bg-[var(--wa-bar-border)] text-white text-[16px] font-semibold cursor-pointer transition-colors"
            >
              Save Profile
            </button>
          </form>
        )}

        {/* ================================================================= */}
        {/* SUB-PAGE: AI ENGINE & DEEPSEEK KEY                                */}
        {/* ================================================================= */}
        {subPage === "ai" && (
          <div className="px-4 sm:px-0 space-y-5">
            <form onSubmit={handleSaveApiSettings} className="space-y-5">
              <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] p-4 space-y-4">
              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[var(--wa-muted)]">
                  DeepSeek API Key
                </label>
                <div className="relative">
                  <input
                    type={showKey ? "text" : "password"}
                    value={apiKeyDraft}
                    onChange={(e) => setApiKeyDraft(e.target.value)}
                    placeholder="sk-..."
                    autoComplete="off"
                    className={`${iosInputClass} pr-[78px] font-mono text-[14px]`}
                  />
                  <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void toggleSecretVisibility(showKey, setShowKey)}
                      className="w-8 h-8 rounded-[8px] flex items-center justify-center text-[var(--wa-muted)] hover:text-[var(--wa-ink)] hover:bg-[var(--wa-surface-active)] cursor-pointer transition-colors"
                      aria-label={showKey ? "Hide API key" : "Show API key"}
                      title={showKey ? "Hide" : "Show"}
                    >
                      {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      disabled={!apiKeyDraft.trim()}
                      onClick={() => void copyTextSecurely(apiKeyDraft, "api")}
                      className={`h-8 rounded-[8px] flex items-center justify-center disabled:opacity-35 cursor-pointer transition-colors ${
                        readyCopySlot === "api"
                          ? "px-2 bg-[var(--wa-blue)] text-white text-[11.5px] font-semibold"
                          : "w-8 text-[var(--wa-muted)] hover:text-[var(--wa-blue)] hover:bg-[var(--wa-surface-active)]"
                      }`}
                      aria-label="Copy API key"
                      title={readyCopySlot === "api" ? "Tap to copy now" : "Copy"}
                    >
                      {copiedSecret === "api" ? (
                        <Check className="w-4 h-4 text-[var(--wa-green-text)]" />
                      ) : readyCopySlot === "api" ? (
                        <span>Copy</span>
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
                <p className="text-[12px] text-[var(--wa-muted)]">
                  Stored only on this device.
                </p>
              </div>

              <div className="pt-2 border-t border-[var(--wa-divider)] flex items-center justify-between text-[14px]">
                <span className="text-[var(--wa-muted)]">Engine</span>
                <span className="font-medium text-[var(--wa-ink)]">DeepSeek Flash (Fast)</span>
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="inline-flex items-center gap-1 text-[13.5px] font-medium text-[var(--wa-blue)] cursor-pointer"
                >
                  {showAdvanced ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  <span>Custom API endpoint</span>
                </button>

                {showAdvanced && (
                  <div className="mt-3 space-y-3 pt-3 border-t border-[var(--wa-divider)]">
                    <div className="space-y-1">
                      <label className="block text-[12.5px] text-[var(--wa-muted)]">API Base URL</label>
                      <input
                        value={baseUrlDraft}
                        onChange={(e) => setBaseUrlDraft(e.target.value)}
                        className={`${iosInputClass} font-mono text-[14px]`}
                      />
                    </div>
                  </div>
                )}
              </div>

              {connResult && (
                <div
                  className={`p-3 rounded-[10px] text-[13px] flex items-start gap-2 ${
                    connResult.ok
                      ? "bg-[var(--wa-bubble-out)] text-[var(--wa-ink)]"
                      : "bg-[#f12634]/10 text-[var(--wa-red)]"
                  }`}
                >
                  {connResult.ok ? (
                    <Check className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <span>{connResult.text}</span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={testingConn || !apiKeyDraft.trim()}
                onClick={() => void handleTestConnection()}
                className="h-11 rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] hover:border-[var(--wa-blue)] text-[var(--wa-blue)] text-[15px] font-semibold disabled:opacity-45 cursor-pointer transition-colors"
              >
                {testingConn ? "Testing..." : "Test Connection"}
              </button>
              <button
                type="submit"
                className="h-11 rounded-[12px] bg-[#0e7ef8] hover:bg-[var(--wa-blue-hover)] text-white text-[15px] font-semibold cursor-pointer transition-colors"
              >
                Save Key
              </button>
            </div>
            </form>

            {/* Token Usage Display Toggle (OFF by default) */}
            <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
              <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-[16px] font-medium text-[var(--wa-ink)] leading-snug">
                    Show Token Usage
                  </p>
                  <p className="text-[12.5px] text-[var(--wa-muted)] leading-snug">
                    Display tokens used on each prompt, answer, and total
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.showTokenUsage}
                  aria-label="Show Token Usage"
                  onClick={() => updateSettings({ showTokenUsage: !settings.showTokenUsage })}
                  className={`relative inline-flex h-[31px] w-[51px] shrink-0 items-center rounded-full p-[2px] transition-colors cursor-pointer ${
                    settings.showTokenUsage ? "bg-[var(--wa-green)]" : "bg-[var(--wa-bar-border)]"
                  }`}
                >
                  <span
                    className={`inline-block h-[27px] w-[27px] rounded-full bg-white shadow-[0_2px_4px_rgba(0,0,0,0.28)] transition-transform ${
                      settings.showTokenUsage ? "translate-x-[20px]" : "translate-x-0"
                    }`}
                  />
                </button>
              </div>

              {settings.showTokenUsage && (
                <div className="px-4 py-3.5 border-t border-[var(--wa-divider)] space-y-3">
                  <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-[9px] bg-[var(--wa-search)] px-3 py-2">
                      <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--wa-muted)]">
                        Total
                      </p>
                      <p
                        dir="ltr"
                        className="text-[15.5px] font-semibold text-[var(--wa-ink)] tabular-nums mt-0.5 truncate"
                      >
                        {settings.tokenUsageTotals.totalTokens.toLocaleString("en-US")}
                      </p>
                    </div>
                    <div className="rounded-[9px] bg-[var(--wa-search)] px-3 py-2">
                      <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--wa-muted)]">
                        Prompts
                      </p>
                      <p
                        dir="ltr"
                        className="text-[15.5px] font-semibold text-[var(--wa-ink)] tabular-nums mt-0.5 truncate"
                      >
                        {settings.tokenUsageTotals.promptTokens.toLocaleString("en-US")}
                      </p>
                    </div>
                    <div className="rounded-[9px] bg-[var(--wa-search)] px-3 py-2">
                      <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--wa-muted)]">
                        Answers
                      </p>
                      <p
                        dir="ltr"
                        className="text-[15.5px] font-semibold text-[var(--wa-ink)] tabular-nums mt-0.5 truncate"
                      >
                        {settings.tokenUsageTotals.completionTokens.toLocaleString("en-US")}
                      </p>
                    </div>
                  </div>

                  {settings.tokenUsageTotals.totalTokens > 0 && !readOnlyOffline && (
                    <div className="flex justify-end">
                      {confirmResetTokens ? (
                        <div className="inline-flex items-center gap-2 text-[12.5px]">
                          <span className="text-[var(--wa-muted)]">Reset counter?</span>
                          <button
                            type="button"
                            onClick={() => void handleResetTokenCounter()}
                            className="font-semibold text-[var(--wa-red)] cursor-pointer"
                          >
                            Yes
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmResetTokens(false)}
                            className="text-[var(--wa-muted)] cursor-pointer"
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmResetTokens(true)}
                          className="text-[12.5px] font-medium text-[var(--wa-muted)] hover:text-[var(--wa-red)] transition-colors cursor-pointer"
                        >
                          Reset counter
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* SUB-PAGE: VOICE TRANSCRIPTION (GEMINI TRANSCRIBE 1)               */}
        {/* ================================================================= */}
        {subPage === "voice" && (
          <div className="px-4 sm:px-0 space-y-5">
            {/* Gemini API Key Card */}
            <form onSubmit={(e) => void handleSaveGeminiKey(e)} className="space-y-4">
              <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] p-4 space-y-4">
                <div className="space-y-1.5">
                  <label className="block text-[13px] font-medium text-[var(--wa-muted)]">
                    Google Gemini API Key
                  </label>
                  <div className="relative">
                    <input
                      type={showGeminiKey ? "text" : "password"}
                      value={geminiKeyDraft}
                      onChange={(e) => setGeminiKeyDraft(e.target.value)}
                      placeholder="AIza..."
                      autoComplete="off"
                      className={`${iosInputClass} pr-[78px] font-mono text-[14px]`}
                    />
                    <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void toggleSecretVisibility(showGeminiKey, setShowGeminiKey)}
                        className="w-8 h-8 rounded-[8px] flex items-center justify-center text-[var(--wa-muted)] hover:text-[var(--wa-ink)] hover:bg-[var(--wa-surface-active)] cursor-pointer transition-colors"
                        aria-label={showGeminiKey ? "Hide Gemini API key" : "Show Gemini API key"}
                        title={showGeminiKey ? "Hide" : "Show"}
                      >
                        {showGeminiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                      <button
                        type="button"
                        disabled={!geminiKeyDraft.trim()}
                        onClick={() => void copyTextSecurely(geminiKeyDraft, "gemini")}
                        className={`h-8 rounded-[8px] flex items-center justify-center disabled:opacity-35 cursor-pointer transition-colors ${
                          readyCopySlot === "gemini"
                            ? "px-2 bg-[var(--wa-blue)] text-white text-[11.5px] font-semibold"
                            : "w-8 text-[var(--wa-muted)] hover:text-[var(--wa-blue)] hover:bg-[var(--wa-surface-active)]"
                        }`}
                        aria-label="Copy Gemini API key"
                        title={readyCopySlot === "gemini" ? "Tap to copy now" : "Copy"}
                      >
                        {copiedSecret === "gemini" ? (
                          <Check className="w-4 h-4 text-[var(--wa-green-text)]" />
                        ) : readyCopySlot === "gemini" ? (
                          <span>Copy</span>
                        ) : (
                          <Copy className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>
                  <p className="text-[12px] text-[var(--wa-muted)]">
                    Voice notes are transcribed by Google first, then only the text is sent to DeepSeek. Stored only on this device.
                  </p>
                </div>

                <div className="pt-2 border-t border-[var(--wa-divider)] flex items-center justify-between text-[14px]">
                  <span className="text-[var(--wa-muted)]">Model</span>
                  <span className="font-mono text-[13px] font-medium text-[var(--wa-ink)]">
                    {GEMINI_TRANSCRIBE_MODEL}
                  </span>
                </div>

                {geminiConnResult && (
                  <div
                    className={`p-3 rounded-[10px] text-[13px] flex items-start gap-2 ${
                      geminiConnResult.ok
                        ? "bg-[var(--wa-bubble-out)] text-[var(--wa-ink)]"
                        : "bg-[#f12634]/10 text-[var(--wa-red)]"
                    }`}
                  >
                    {geminiConnResult.ok ? (
                      <Check className="w-4 h-4 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    )}
                    <span>{geminiConnResult.text}</span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={testingGemini || !geminiKeyDraft.trim()}
                  onClick={() => void handleTestGeminiConnection()}
                  className="h-11 rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] hover:border-[var(--wa-blue)] text-[var(--wa-blue)] text-[15px] font-semibold disabled:opacity-45 cursor-pointer transition-colors"
                >
                  {testingGemini ? "Testing..." : "Test Connection"}
                </button>
                <button
                  type="submit"
                  className="h-11 rounded-[12px] bg-[#0e7ef8] hover:bg-[var(--wa-blue-hover)] text-white text-[15px] font-semibold cursor-pointer transition-colors"
                >
                  Save Key
                </button>
              </div>
            </form>

            {/* Transcription Controls matching Google AI Studio settings */}
            <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] divide-y divide-[var(--wa-divider)] overflow-hidden">
              {/* Primary language */}
              <div className="p-4 space-y-2">
                <label className="block text-[15px] font-medium text-[var(--wa-ink)]">
                  Primary language
                </label>
                <div className="relative flex items-center">
                  <Globe className="w-4 h-4 text-[var(--wa-muted)] absolute left-3 pointer-events-none" />
                  <select
                    value={settings.voiceTranscription.language}
                    onChange={(e) => updateVoicePref({ language: e.target.value })}
                    className="w-full h-11 pl-9 pr-9 rounded-[11px] bg-[var(--wa-search)] border border-transparent focus:border-[var(--wa-blue)] text-[15px] text-[var(--wa-ink)] outline-none appearance-none cursor-pointer"
                  >
                    {VOICE_LANGUAGE_OPTIONS.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-4 h-4 text-[var(--wa-muted)] absolute right-3 pointer-events-none" />
                </div>
              </div>

              {/* Word timestamps */}
              <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-[15.5px] font-medium text-[var(--wa-ink)] leading-snug">
                    Word timestamps
                  </p>
                  {(settings.voiceTranscription.smartTranscription ||
                    settings.voiceTranscription.customVocabulary.length > 0) && (
                    <p className="text-[12px] text-[var(--wa-muted)] leading-snug">
                      Unavailable with Smart transcription or Custom vocabulary
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.voiceTranscription.wordTimestamps}
                  aria-label="Word timestamps"
                  disabled={
                    settings.voiceTranscription.smartTranscription ||
                    settings.voiceTranscription.customVocabulary.length > 0
                  }
                  onClick={() =>
                    updateVoicePref({
                      wordTimestamps: !settings.voiceTranscription.wordTimestamps,
                    })
                  }
                  className={`relative inline-flex h-[31px] w-[51px] shrink-0 items-center rounded-full p-[2px] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    settings.voiceTranscription.wordTimestamps
                      ? "bg-[var(--wa-green)]"
                      : "bg-[var(--wa-bar-border)]"
                  }`}
                >
                  <span
                    className={`inline-block h-[27px] w-[27px] rounded-full bg-white shadow-[0_2px_4px_rgba(0,0,0,0.28)] transition-transform ${
                      settings.voiceTranscription.wordTimestamps
                        ? "translate-x-[20px]"
                        : "translate-x-0"
                    }`}
                  />
                </button>
              </div>

              {/* Speaker labels */}
              <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-[15.5px] font-medium text-[var(--wa-ink)] leading-snug">
                    Speaker labels
                  </p>
                  {(settings.voiceTranscription.smartTranscription ||
                    settings.voiceTranscription.customVocabulary.length > 0) && (
                    <p className="text-[12px] text-[var(--wa-muted)] leading-snug">
                      Unavailable with Smart transcription or Custom vocabulary
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.voiceTranscription.speakerLabels}
                  aria-label="Speaker labels"
                  disabled={
                    settings.voiceTranscription.smartTranscription ||
                    settings.voiceTranscription.customVocabulary.length > 0
                  }
                  onClick={() =>
                    updateVoicePref({
                      speakerLabels: !settings.voiceTranscription.speakerLabels,
                    })
                  }
                  className={`relative inline-flex h-[31px] w-[51px] shrink-0 items-center rounded-full p-[2px] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    settings.voiceTranscription.speakerLabels
                      ? "bg-[var(--wa-green)]"
                      : "bg-[var(--wa-bar-border)]"
                  }`}
                >
                  <span
                    className={`inline-block h-[27px] w-[27px] rounded-full bg-white shadow-[0_2px_4px_rgba(0,0,0,0.28)] transition-transform ${
                      settings.voiceTranscription.speakerLabels
                        ? "translate-x-[20px]"
                        : "translate-x-0"
                    }`}
                  />
                </button>
              </div>

              {/* Smart transcription */}
              <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-[15.5px] font-medium text-[var(--wa-ink)] leading-snug">
                    Smart transcription
                  </p>
                  <p className="text-[12px] text-[var(--wa-muted)] leading-snug">
                    Removes filler words and formats spoken numbers cleanly
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.voiceTranscription.smartTranscription}
                  aria-label="Smart transcription"
                  onClick={() => {
                    const nextSmart = !settings.voiceTranscription.smartTranscription
                    updateVoicePref({
                      smartTranscription: nextSmart,
                      ...(nextSmart ? { wordTimestamps: false, speakerLabels: false } : {}),
                    })
                  }}
                  className={`relative inline-flex h-[31px] w-[51px] shrink-0 items-center rounded-full p-[2px] transition-colors cursor-pointer ${
                    settings.voiceTranscription.smartTranscription
                      ? "bg-[var(--wa-green)]"
                      : "bg-[var(--wa-bar-border)]"
                  }`}
                >
                  <span
                    className={`inline-block h-[27px] w-[27px] rounded-full bg-white shadow-[0_2px_4px_rgba(0,0,0,0.28)] transition-transform ${
                      settings.voiceTranscription.smartTranscription
                        ? "translate-x-[20px]"
                        : "translate-x-0"
                    }`}
                  />
                </button>
              </div>

              {/* Custom vocabulary */}
              <div className="p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <label className="text-[15.5px] font-medium text-[var(--wa-ink)] shrink-0">
                    Custom vocabulary
                  </label>
                  <form
                    onSubmit={handleAddVocabularyTerm}
                    className="flex-1 max-w-[240px] flex items-center gap-1.5"
                  >
                    <input
                      value={vocabInput}
                      onChange={(e) => setVocabInput(e.target.value)}
                      placeholder="Add vocabulary..."
                      className="flex-1 min-w-0 h-9 px-3 rounded-[9px] bg-[var(--wa-search)] border border-transparent focus:border-[var(--wa-blue)] text-[14px] text-[var(--wa-ink)] placeholder:text-[var(--wa-muted)] outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!vocabInput.trim()}
                      aria-label="Add vocabulary term"
                      className="w-9 h-9 rounded-[9px] bg-[var(--wa-blue)] text-white flex items-center justify-center shrink-0 disabled:opacity-40 cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </form>
                </div>

                {settings.voiceTranscription.customVocabulary.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {settings.voiceTranscription.customVocabulary.map((term) => (
                      <span
                        key={term}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--wa-search)] text-[12.5px] text-[var(--wa-ink)]"
                      >
                        <span>{term}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveVocabularyTerm(term)}
                          aria-label={`Remove ${term}`}
                          className="text-[var(--wa-muted)] hover:text-[var(--wa-red)] cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* SUB-PAGE: AI INSTRUCTIONS & SELECTIVE MEMORY                      */}
        {/* ================================================================= */}
        {subPage === "memory" && (
          <div className="px-4 sm:px-0 space-y-5">
            {/* iOS Segmented Switcher: Memory | System Prompt */}
            <div className="p-0.5 rounded-[10px] bg-[var(--wa-seg-bg)] grid grid-cols-2">
              <button
                type="button"
                onClick={() => setMemorySubTab("memories")}
                className={`h-8 rounded-[8px] text-[13.5px] font-semibold transition-all cursor-pointer ${
                  memorySubTab === "memories"
                    ? "bg-[var(--wa-surface)] text-[var(--wa-ink)] shadow-[0_1px_2px_rgba(0,0,0,0.12)]"
                    : "text-[var(--wa-muted)] hover:text-[var(--wa-ink)]"
                }`}
              >
                Memory ({settings.aiMemories.length})
              </button>
              <button
                type="button"
                onClick={() => setMemorySubTab("instructions")}
                className={`h-8 rounded-[8px] text-[13.5px] font-semibold transition-all cursor-pointer ${
                  memorySubTab === "instructions"
                    ? "bg-[var(--wa-surface)] text-[var(--wa-ink)] shadow-[0_1px_2px_rgba(0,0,0,0.12)]"
                    : "text-[var(--wa-muted)] hover:text-[var(--wa-ink)]"
                }`}
              >
                System Prompt
              </button>
            </div>

            {memorySubTab === "memories" && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2 px-1">
                  <p className="text-[13px] text-[var(--wa-muted)] leading-snug">
                    Only durable personal context (work, study, living, goals) that helps the AI.
                  </p>
                  {!readOnlyOffline && (
                    <button
                      type="button"
                      onClick={() => setShowAddMemory((v) => !v)}
                      className="inline-flex items-center gap-1 text-[14px] font-medium text-[var(--wa-blue)] hover:opacity-80 shrink-0 cursor-pointer"
                    >
                      <Plus
                        className={`w-4 h-4 transition-transform duration-200 ease-out ${
                          showAddMemory ? "rotate-45" : "rotate-0"
                        }`}
                      />
                      <span>{showAddMemory ? "Close" : "Add"}</span>
                    </button>
                  )}
                </div>

                {showAddMemory && !readOnlyOffline && (
                  <form
                    onSubmit={(e) => void handleAddMemory(e)}
                    className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] p-4 space-y-3"
                  >
                    <div className="flex flex-wrap gap-1.5">
                      {MEMORY_CATEGORIES.map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setNewMemCategory(cat)}
                          className={`px-2.5 py-1 rounded-full text-[12px] font-medium cursor-pointer transition-colors ${
                            newMemCategory === cat
                              ? "bg-[#5856d6] text-white"
                              : "bg-[var(--wa-search)] text-[var(--wa-muted)] hover:text-[var(--wa-ink)]"
                          }`}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                    <textarea
                      rows={2}
                      dir="auto"
                      value={newMemContent}
                      onChange={(e) => setNewMemContent(e.target.value)}
                      placeholder="One durable personal fact (work, study, living situation, preference)..."
                      className="w-full px-3 py-2.5 rounded-[10px] bg-[var(--wa-search)] focus:bg-[var(--wa-surface)] border border-transparent focus:border-[var(--wa-blue)] text-[15px] text-[var(--wa-ink)] placeholder:text-[var(--wa-muted)] outline-none resize-none"
                    />
                    <button
                      type="submit"
                      disabled={!newMemContent.trim()}
                      className="w-full min-h-[46px] px-4 py-2.5 rounded-[12px] bg-[#5856d6] hover:opacity-90 disabled:opacity-45 text-white text-[15px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-opacity"
                    >
                      <span>Save Memory</span>
                    </button>
                  </form>
                )}

                <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
                  {settings.aiMemories.length === 0 ? (
                    <div className="p-5 text-center space-y-1.5">
                      <Brain className="w-6 h-6 text-[#5856d6] mx-auto opacity-75" />
                      <p className="text-[15px] font-medium text-[var(--wa-ink)]">
                        No memories saved yet
                      </p>
                      <p className="text-[13px] text-[var(--wa-muted)] leading-snug max-w-sm mx-auto">
                        When you mention useful long-term context in Accountant, it will ask your
                        permission to memorize it here. You can also add or edit items anytime.
                      </p>
                    </div>
                  ) : (
                    settings.aiMemories.map((item, idx) => {
                      const isEditing = editingMemId === item.id
                      return (
                        <div
                          key={item.id}
                          className={`px-4 py-3.5 ${
                            idx > 0 ? "border-t border-[var(--wa-divider)]" : ""
                          }`}
                        >
                          {isEditing ? (
                            <div className="space-y-2.5">
                              <div className="flex flex-wrap gap-1.5">
                                {MEMORY_CATEGORIES.map((cat) => (
                                  <button
                                    key={cat}
                                    type="button"
                                    onClick={() => setEditMemCategory(cat)}
                                    className={`px-2.5 py-0.5 rounded-full text-[11.5px] font-medium cursor-pointer ${
                                      editMemCategory === cat
                                        ? "bg-[#5856d6] text-white"
                                        : "bg-[var(--wa-search)] text-[var(--wa-muted)]"
                                    }`}
                                  >
                                    {cat}
                                  </button>
                                ))}
                              </div>
                              <textarea
                                rows={2}
                                dir="auto"
                                value={editMemContent}
                                onChange={(e) => setEditMemContent(e.target.value)}
                                className="w-full px-3 py-2 rounded-[9px] bg-[var(--wa-search)] border border-[var(--wa-blue)] text-[15px] text-[var(--wa-ink)] outline-none resize-none"
                              />
                              <div className="flex justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setEditingMemId(null)}
                                  className="px-3.5 py-1.5 rounded-full text-[13.5px] text-[var(--wa-muted)] cursor-pointer"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleSaveMemoryEdit(item)}
                                  className="px-4 py-1.5 rounded-full bg-[var(--wa-blue)] text-white text-[13.5px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <span>Save</span>
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-2">
                                  {item.category && (
                                    <span className="px-2 py-0.5 rounded-full bg-[#5856d6]/15 text-[#5856d6] text-[11px] font-semibold">
                                      {item.category}
                                    </span>
                                  )}
                                  <span className="text-[11.5px] text-[var(--wa-muted)] tabular-nums">
                                    {item.updatedAt.slice(0, 10)}
                                  </span>
                                </div>
                                <p
                                  dir="auto"
                                  className="text-[15px] text-[var(--wa-ink)] leading-snug break-words"
                                >
                                  {item.content}
                                </p>
                              </div>

                              {!readOnlyOffline && (
                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingMemId(item.id)
                                      setEditMemContent(item.content)
                                      setEditMemCategory(item.category ?? "Work")
                                    }}
                                    className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--wa-blue)] hover:bg-[var(--wa-search)] cursor-pointer"
                                    title="Edit memory"
                                    aria-label="Edit memory"
                                  >
                                    <Edit3 className="w-4 h-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteMemory(item)}
                                    className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--wa-red)] hover:bg-[var(--wa-red)]/10 cursor-pointer"
                                    title="Delete memory"
                                    aria-label="Delete memory"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            )}

            {memorySubTab === "instructions" && (
              <div className="space-y-4">
                <form
                  onSubmit={(e) => void handleSaveCustomInstructions(e)}
                  className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[15px] font-semibold text-[var(--wa-ink)]">
                      Your Custom Instructions
                    </label>
                    <span className="text-[12px] text-[var(--wa-muted)] tabular-nums">
                      {customInstructionsDraft.length} / 4000
                    </span>
                  </div>
                  <p className="text-[13px] text-[var(--wa-muted)] leading-snug">
                    Applied to Accountant, Analyst, and Advisor alongside your saved memories.
                  </p>
                  <textarea
                    rows={6}
                    dir="auto"
                    maxLength={4000}
                    disabled={readOnlyOffline}
                    value={customInstructionsDraft}
                    onChange={(e) => setCustomInstructionsDraft(e.target.value)}
                    placeholder="Write custom rules, budgeting priorities, or formatting preferences for Trace..."
                    className="w-full px-3.5 py-2.5 rounded-[10px] bg-[var(--wa-search)] focus:bg-[var(--wa-surface)] border border-transparent focus:border-[var(--wa-blue)] text-[15px] text-[var(--wa-ink)] placeholder:text-[var(--wa-muted)] outline-none resize-y leading-relaxed"
                  />
                  <button
                    type="submit"
                    disabled={readOnlyOffline}
                    className="w-full min-h-[48px] px-4 py-2.5 rounded-[12px] bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] disabled:bg-[var(--wa-bar-border)] text-white text-[15.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <span>Save Instructions</span>
                  </button>
                </form>

                {/* Built-in Core System Rules (Live Single-Source-of-Truth Editor) */}
                {(() => {
                  const editedCount = SYSTEM_PROMPT_SECTION_META.filter((m) =>
                    isSystemPromptSectionCustomized(m.key, settings.systemPromptOverrides)
                  ).length
                  const activeMeta =
                    SYSTEM_PROMPT_SECTION_META.find((m) => m.key === activeCoreRuleTab) ??
                    SYSTEM_PROMPT_SECTION_META[0]
                  const activeDraft = coreRuleDrafts[activeCoreRuleTab] ?? ""
                  const savedEffective = getEffectiveSystemPromptSection(
                    activeCoreRuleTab,
                    settings.systemPromptOverrides
                  )
                  const isDirty = activeDraft.trim() !== savedEffective.trim()
                  const isCustomized = isSystemPromptSectionCustomized(
                    activeCoreRuleTab,
                    settings.systemPromptOverrides
                  )
                  const differsFromDefault =
                    activeDraft.trim() !== DEFAULT_SYSTEM_PROMPT_SECTIONS[activeCoreRuleTab].trim()

                  return (
                    <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setShowBuiltInRules((v) => !v)}
                        className="w-full px-4 py-3.5 flex items-center justify-between gap-2 text-left text-[15px] font-medium text-[var(--wa-ink)] hover:bg-[var(--wa-surface-hover)] cursor-pointer transition-colors"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="truncate">Built-in Core System Rules</span>
                          {editedCount > 0 && (
                            <span className="shrink-0 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[var(--wa-blue-soft)] text-[var(--wa-blue)]">
                              {editedCount} edited
                            </span>
                          )}
                        </div>
                        {showBuiltInRules ? (
                          <ChevronDown className="w-4 h-4 shrink-0 text-[var(--wa-muted)]" />
                        ) : (
                          <ChevronRight className="w-4 h-4 shrink-0 text-[var(--wa-muted)]" />
                        )}
                      </button>

                      {showBuiltInRules && (
                        <div className="px-4 pb-4 pt-3 border-t border-[var(--wa-divider)] space-y-3">
                          <p className="text-[13px] text-[var(--wa-muted)] leading-snug">
                            Live instructions sent directly to the AI. Unedited sections automatically stay in sync with app updates.
                          </p>

                          {/* 4-channel core prompt selector */}
                          <div className="grid grid-cols-4 p-0.5 rounded-[10px] bg-[var(--wa-search)] border border-[var(--wa-divider)]">
                            {SYSTEM_PROMPT_SECTION_META.map((sec) => {
                              const active = activeCoreRuleTab === sec.key
                              const edited = isSystemPromptSectionCustomized(
                                sec.key,
                                settings.systemPromptOverrides
                              )
                              return (
                                <button
                                  key={sec.key}
                                  type="button"
                                  onClick={() => setActiveCoreRuleTab(sec.key)}
                                  className={`py-1.5 px-1 rounded-[8px] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                                    active
                                      ? "bg-[var(--wa-surface)] text-[var(--wa-ink)] shadow-xs"
                                      : "text-[var(--wa-muted)] hover:text-[var(--wa-ink)]"
                                  }`}
                                >
                                  <span className="truncate">{sec.label}</span>
                                  {edited && (
                                    <span
                                      className="w-1.5 h-1.5 rounded-full bg-[var(--wa-blue)] shrink-0"
                                      aria-label="Edited"
                                    />
                                  )}
                                </button>
                              )
                            })}
                          </div>

                          <div className="flex items-center justify-between gap-2">
                            <p className="text-[12.5px] text-[var(--wa-muted)] leading-snug">
                              {activeMeta.description}
                            </p>
                            <span className="shrink-0 text-[11.5px] text-[var(--wa-muted)] tabular-nums">
                              {activeDraft.length} / 8000
                            </span>
                          </div>

                          <textarea
                            rows={11}
                            dir="auto"
                            maxLength={8000}
                            disabled={readOnlyOffline}
                            value={activeDraft}
                            onChange={(e) =>
                              setCoreRuleDrafts((prev) => ({
                                ...prev,
                                [activeCoreRuleTab]: e.target.value,
                              }))
                            }
                            className="w-full px-3.5 py-2.5 rounded-[10px] bg-[var(--wa-search)] focus:bg-[var(--wa-surface)] border border-transparent focus:border-[var(--wa-blue)] text-[13.5px] text-[var(--wa-ink)] placeholder:text-[var(--wa-muted)] outline-none resize-y leading-relaxed"
                          />

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={readOnlyOffline || !isDirty}
                              onClick={() => void handleSaveCoreRuleSection(activeCoreRuleTab)}
                              className="flex-1 min-h-[44px] px-4 py-2 rounded-[11px] bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] disabled:bg-[var(--wa-bar-border)] disabled:text-[var(--wa-muted)] text-white text-[14.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                            >
                              <span>Save {activeMeta.label} Rules</span>
                            </button>
                            {(isCustomized || differsFromDefault) && (
                              <button
                                type="button"
                                disabled={readOnlyOffline}
                                onClick={() => {
                                  if (isCustomized) {
                                    void handleResetCoreRuleSection(activeCoreRuleTab)
                                  } else {
                                    setCoreRuleDrafts((prev) => ({
                                      ...prev,
                                      [activeCoreRuleTab]:
                                        DEFAULT_SYSTEM_PROMPT_SECTIONS[activeCoreRuleTab],
                                    }))
                                  }
                                }}
                                title="Reset to built-in default"
                                className="min-h-[44px] px-3.5 py-2 rounded-[11px] bg-[var(--wa-search)] hover:bg-[var(--wa-surface-hover)] disabled:opacity-50 border border-[var(--wa-divider)] text-[var(--wa-ink)] text-[14px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>Reset</span>
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })()}
              </div>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* SUB-PAGE: DEFAULT CURRENCY (matching Figma settings.3 list style) */}
        {/* ================================================================= */}
        {subPage === "currency" && (
          <div className="px-4 sm:px-0 space-y-5">
            <div className="space-y-2">
              <p className="px-1 text-[13px] font-medium uppercase tracking-wide text-[var(--wa-muted)]">
                Quick Select
              </p>
              <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
                {[null, ...CURRENCY_PRESETS].map((cur, idx) => {
                  const selected = (settings.defaultCurrency ?? null) === cur
                  return (
                    <button
                      key={cur ?? "unset"}
                      type="button"
                      disabled={readOnlyOffline}
                      onClick={() => void handleSaveCurrency(cur)}
                      className={`w-full px-4 py-3 flex items-center justify-between text-left hover:bg-[var(--wa-surface-hover)] cursor-pointer disabled:opacity-50 ${
                        idx > 0 ? "border-t border-[var(--wa-divider)]" : ""
                      }`}
                    >
                      <span className="text-[16px] text-[var(--wa-ink)]">
                        {cur ?? "Unset (ask me every time)"}
                      </span>
                      {selected && <Check className="w-5 h-5 text-[var(--wa-blue)]" />}
                    </button>
                  )
                })}
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault()
                void handleSaveCurrency(currencyDraft)
              }}
              className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] p-4 space-y-3"
            >
              <label className="block text-[13px] font-medium text-[var(--wa-muted)]">
                Custom 3-Letter Currency Code
              </label>
              <div className="flex gap-2">
                <input
                  value={currencyDraft}
                  onChange={(e) => setCurrencyDraft(e.target.value.toUpperCase())}
                  disabled={readOnlyOffline}
                  placeholder="e.g. MAD, CAD, CHF"
                  className={`${iosInputClass} flex-1 uppercase`}
                />
                <button
                  type="submit"
                  disabled={readOnlyOffline}
                  className="px-5 rounded-[10px] bg-[#0e7ef8] hover:bg-[var(--wa-blue-hover)] disabled:bg-[var(--wa-bar-border)] text-white text-[15px] font-semibold cursor-pointer"
                >
                  Save
                </button>
              </div>
            </form>
          </div>
        )}

        {/* ================================================================= */}
        {/* SUB-PAGE: CLOUD SYNC & ENCRYPTION                                 */}
        {/* ================================================================= */}
        {subPage === "cloud" && (
          <div className="px-4 sm:px-0 space-y-5">
            <form
              onSubmit={handleConnectAndSyncTurso}
              className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] p-4 space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {cloudStatus.encrypted ? (
                    <ShieldCheck className="w-5 h-5 text-[var(--wa-green-text)]" />
                  ) : (
                    <Cloud className="w-5 h-5 text-[var(--wa-blue)]" />
                  )}
                  <span className="text-[16px] font-semibold text-[var(--wa-ink)]">
                    {cloudStatus.enabled
                      ? cloudStatus.encrypted
                        ? "End-to-End Encrypted"
                        : "Connected to Turso"
                      : "Not Connected"}
                  </span>
                </div>
                {settings.tursoLastSyncedAt && (
                  <span className="text-[12px] text-[var(--wa-muted)]">
                    Synced {new Date(settings.tursoLastSyncedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </span>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[var(--wa-muted)]">
                  Turso Database URL
                </label>
                <div className="relative">
                  <input
                    type={showTursoUrl ? "text" : "password"}
                    value={tursoUrlDraft}
                    onChange={(e) => setTursoUrlDraft(e.target.value)}
                    placeholder="libsql://your-db-name.turso.io"
                    autoComplete="off"
                    className={`${iosInputClass} pr-[78px] font-mono text-[13.5px]`}
                  />
                  <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void toggleSecretVisibility(showTursoUrl, setShowTursoUrl)}
                      className="w-8 h-8 rounded-[8px] flex items-center justify-center text-[var(--wa-muted)] hover:text-[var(--wa-ink)] hover:bg-[var(--wa-surface-active)] cursor-pointer transition-colors"
                      aria-label={showTursoUrl ? "Hide database URL" : "Show database URL"}
                      title={showTursoUrl ? "Hide" : "Show"}
                    >
                      {showTursoUrl ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      disabled={!tursoUrlDraft.trim()}
                      onClick={() => void copyTextSecurely(tursoUrlDraft, "url")}
                      className={`h-8 rounded-[8px] flex items-center justify-center disabled:opacity-35 cursor-pointer transition-colors ${
                        readyCopySlot === "url"
                          ? "px-2 bg-[var(--wa-blue)] text-white text-[11.5px] font-semibold"
                          : "w-8 text-[var(--wa-muted)] hover:text-[var(--wa-blue)] hover:bg-[var(--wa-surface-active)]"
                      }`}
                      aria-label="Copy database URL"
                      title={readyCopySlot === "url" ? "Tap to copy now" : "Copy"}
                    >
                      {copiedSecret === "url" ? (
                        <Check className="w-4 h-4 text-[var(--wa-green-text)]" />
                      ) : readyCopySlot === "url" ? (
                        <span>Copy</span>
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[var(--wa-muted)]">
                  Turso Auth Token
                </label>
                <div className="relative">
                  <input
                    type={showTursoToken ? "text" : "password"}
                    value={tursoTokenDraft}
                    onChange={(e) => setTursoTokenDraft(e.target.value)}
                    placeholder="eyJhbGci..."
                    autoComplete="off"
                    className={`${iosInputClass} pr-[78px] font-mono text-[13.5px]`}
                  />
                  <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void toggleSecretVisibility(showTursoToken, setShowTursoToken)}
                      className="w-8 h-8 rounded-[8px] flex items-center justify-center text-[var(--wa-muted)] hover:text-[var(--wa-ink)] hover:bg-[var(--wa-surface-active)] cursor-pointer transition-colors"
                      aria-label={showTursoToken ? "Hide auth token" : "Show auth token"}
                      title={showTursoToken ? "Hide" : "Show"}
                    >
                      {showTursoToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      disabled={!tursoTokenDraft.trim()}
                      onClick={() => void copyTextSecurely(tursoTokenDraft, "token")}
                      className={`h-8 rounded-[8px] flex items-center justify-center disabled:opacity-35 cursor-pointer transition-colors ${
                        readyCopySlot === "token"
                          ? "px-2 bg-[var(--wa-blue)] text-white text-[11.5px] font-semibold"
                          : "w-8 text-[var(--wa-muted)] hover:text-[var(--wa-blue)] hover:bg-[var(--wa-surface-active)]"
                      }`}
                      aria-label="Copy auth token"
                      title={readyCopySlot === "token" ? "Tap to copy now" : "Copy"}
                    >
                      {copiedSecret === "token" ? (
                        <Check className="w-4 h-4 text-[var(--wa-green-text)]" />
                      ) : readyCopySlot === "token" ? (
                        <span>Copy</span>
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[13px] font-medium text-[var(--wa-muted)]">
                    Personal Encryption Key (AES-256)
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleGenerateKey()}
                    className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[var(--wa-blue)] cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Generate</span>
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showTursoKey ? "text" : "password"}
                    value={tursoKeyDraft}
                    onChange={(e) => setTursoKeyDraft(e.target.value)}
                    placeholder="Same secret passphrase on all devices"
                    autoComplete="off"
                    className={`${iosInputClass} pr-[78px] font-mono text-[13.5px]`}
                  />
                  <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void toggleSecretVisibility(showTursoKey, setShowTursoKey)}
                      className="w-8 h-8 rounded-[8px] flex items-center justify-center text-[var(--wa-muted)] hover:text-[var(--wa-ink)] hover:bg-[var(--wa-surface-active)] cursor-pointer transition-colors"
                      aria-label={showTursoKey ? "Hide encryption key" : "Show encryption key"}
                      title={showTursoKey ? "Hide" : "Show"}
                    >
                      {showTursoKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      disabled={!tursoKeyDraft.trim()}
                      onClick={() => void copyTextSecurely(tursoKeyDraft, "key")}
                      className={`h-8 rounded-[8px] flex items-center justify-center disabled:opacity-35 cursor-pointer transition-colors ${
                        readyCopySlot === "key"
                          ? "px-2 bg-[var(--wa-blue)] text-white text-[11.5px] font-semibold"
                          : "w-8 text-[var(--wa-muted)] hover:text-[var(--wa-blue)] hover:bg-[var(--wa-surface-active)]"
                      }`}
                      aria-label="Copy encryption key"
                      title={readyCopySlot === "key" ? "Tap to copy now" : "Copy"}
                    >
                      {copiedSecret === "key" ? (
                        <Check className="w-4 h-4 text-[var(--wa-green-text)]" />
                      ) : readyCopySlot === "key" ? (
                        <span>Copy</span>
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
                <p className="text-[12px] text-[var(--wa-muted)]">
                  Encrypts every change on your device before sending to Turso.
                </p>
              </div>

              {tursoResult && (
                <div
                  className={`p-3 rounded-[10px] text-[13px] flex items-start gap-2 ${
                    tursoResult.ok
                      ? "bg-[var(--wa-bubble-out)] text-[var(--wa-ink)]"
                      : "bg-[#f12634]/10 text-[var(--wa-red)]"
                  }`}
                >
                  {tursoResult.ok ? (
                    <Check className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <span>{tursoResult.text}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={testingTurso || readOnlyOffline}
                className="w-full h-11 rounded-[12px] bg-[#0e7ef8] hover:bg-[var(--wa-blue-hover)] disabled:bg-[var(--wa-bar-border)] text-white text-[15px] font-semibold cursor-pointer transition-colors"
              >
                {testingTurso ? "Connecting & Syncing..." : "Save & Sync Now"}
              </button>
            </form>

            {cloudStatus.enabled && (
              <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
                <button
                  type="button"
                  disabled={readOnlyOffline || syncingAction !== null}
                  onClick={() => void handleManualCloudAction("auto")}
                  className="w-full px-4 py-3 flex items-center gap-3 text-[16px] text-[var(--wa-blue)] hover:bg-[var(--wa-surface-hover)] cursor-pointer disabled:opacity-45"
                >
                  <RefreshCw className={`w-4 h-4 ${syncingAction === "auto" ? "animate-spin" : ""}`} />
                  <span>Sync Now</span>
                </button>
                <button
                  type="button"
                  disabled={readOnlyOffline || syncingAction !== null}
                  onClick={() => void handleManualCloudAction("pull")}
                  className="w-full px-4 py-3 border-t border-[var(--wa-divider)] flex items-center gap-3 text-[16px] text-[var(--wa-ink)] hover:bg-[var(--wa-surface-hover)] cursor-pointer disabled:opacity-45"
                >
                  <CloudDownload className="w-4 h-4 text-[var(--wa-blue)]" />
                  <span>Force Pull from Cloud</span>
                </button>
                <button
                  type="button"
                  disabled={readOnlyOffline || syncingAction !== null}
                  onClick={() => void handleManualCloudAction("push")}
                  className="w-full px-4 py-3 border-t border-[var(--wa-divider)] flex items-center gap-3 text-[16px] text-[var(--wa-ink)] hover:bg-[var(--wa-surface-hover)] cursor-pointer disabled:opacity-45"
                >
                  <CloudUpload className="w-4 h-4 text-[var(--wa-blue)]" />
                  <span>Force Push Local to Cloud</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDisconnectTurso()}
                  className="w-full px-4 py-3 border-t border-[var(--wa-divider)] flex items-center gap-3 text-[16px] text-[var(--wa-red)] hover:bg-[var(--wa-surface-hover)] cursor-pointer"
                >
                  <span>Disconnect Cloud Sync</span>
                </button>
              </div>
            )}

            <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] p-4">
              <button
                type="button"
                onClick={() => setShowTursoGuide((v) => !v)}
                className="w-full flex items-center justify-between text-[15px] font-medium text-[var(--wa-ink)] cursor-pointer"
              >
                <span>How to set up free Turso sync</span>
                {showTursoGuide ? (
                  <ChevronDown className="w-4 h-4 text-[var(--wa-muted)]" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-[var(--wa-muted)]" />
                )}
              </button>
              {showTursoGuide && (
                <ol className="mt-3 space-y-1.5 text-[13.5px] text-[var(--wa-muted)] list-decimal ps-5">
                  <li>Create a free database at turso.tech.</li>
                  <li>Copy your Database URL and generate a Read &amp; Write Auth Token.</li>
                  <li>Generate a Personal Encryption Key and save it in iCloud Keychain / Apple Notes.</li>
                  <li>Paste the exact same URL, Token, and Encryption Key on both iPhone and Mac.</li>
                </ol>
              )}
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* SUB-PAGE: STORAGE & BACKUPS                                       */}
        {/* ================================================================= */}
        {subPage === "storage" && (
          <div className="px-4 sm:px-0 space-y-5">
            <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] divide-y divide-[var(--wa-divider)]">
              <div className="px-4 py-3 flex items-center justify-between text-[15px]">
                <span className="text-[var(--wa-muted)]">Local database size</span>
                <span className="font-medium text-[var(--wa-ink)] tabular-nums">
                  {formatBytes(storageStats.sqliteBytes)}
                </span>
              </div>
              <div className="px-4 py-3 flex items-center justify-between text-[15px]">
                <span className="text-[var(--wa-muted)]">Undo snapshots saved</span>
                <span className="font-medium text-[var(--wa-ink)] tabular-nums">
                  {storageStats.snapshotCount} / 50
                </span>
              </div>
              {storageStats.usageBytes !== null && (
                <div className="px-4 py-3 flex items-center justify-between text-[15px]">
                  <span className="text-[var(--wa-muted)]">Browser storage used</span>
                  <span className="font-medium text-[var(--wa-ink)] tabular-nums">
                    {formatBytes(storageStats.usageBytes)}
                  </span>
                </div>
              )}
            </div>

            <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
              <button
                type="button"
                onClick={handleExportSqlite}
                className="w-full px-4 py-3.5 flex items-center gap-3 text-[16px] text-[var(--wa-blue)] hover:bg-[var(--wa-surface-hover)] cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Export SQLite File (.sqlite)</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportJson()}
                className="w-full px-4 py-3.5 border-t border-[var(--wa-divider)] flex items-center gap-3 text-[16px] text-[var(--wa-blue)] hover:bg-[var(--wa-surface-hover)] cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Export Full Backup (.json)</span>
              </button>
              <button
                type="button"
                disabled={readOnlyOffline}
                onClick={() => fileInputRef.current?.click()}
                className="w-full px-4 py-3.5 border-t border-[var(--wa-divider)] flex items-center gap-3 text-[16px] text-[var(--wa-ink)] hover:bg-[var(--wa-surface-hover)] cursor-pointer disabled:opacity-45"
              >
                <Upload className="w-4 h-4 text-[var(--wa-blue)]" />
                <span>Import Backup (.json or .sqlite)</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.sqlite,.db,.sqlite3"
                onChange={(e) => void handleImportFile(e)}
                className="hidden"
              />
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* SUB-PAGE: CLEAR & RESET                                           */}
        {/* ================================================================= */}
        {subPage === "reset" && (
          <div className="px-4 sm:px-0 space-y-4">
            <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] p-4 space-y-3">
              <div>
                <p className="text-[16px] font-semibold text-[var(--wa-ink)]">Clear All Chat Messages</p>
                <p className="text-[13.5px] text-[var(--wa-muted)] mt-0.5">
                  Clears chat history across all 4 chats. Your accounts, transactions, and debts
                  stay untouched.
                </p>
              </div>
              {confirmClearChat ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleClearAllChats()}
                    className="px-4 py-2 rounded-full bg-[#f12634] text-white text-[14px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Confirm Clear</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearChat(false)}
                    className="px-4 py-2 rounded-full text-[14px] text-[var(--wa-muted)] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  onClick={() => setConfirmClearChat(true)}
                  className="text-[15px] font-medium text-[var(--wa-red)] cursor-pointer disabled:opacity-45"
                >
                  Clear All Chat History
                </button>
              )}
            </div>

            <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] p-4 space-y-3">
              <div>
                <p className="text-[16px] font-semibold text-[var(--wa-ink)]">Reset Financial Database</p>
                <p className="text-[13.5px] text-[var(--wa-muted)] mt-0.5">
                  Wipes all accounts, transactions, debts, custom tables, and Undo history. Export
                  a backup first if you might need your records.
                </p>
              </div>
              {confirmResetDb ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleResetDatabase()}
                    className="px-4 py-2 rounded-full bg-[#f12634] text-white text-[14px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Confirm Wipe</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmResetDb(false)}
                    className="px-4 py-2 rounded-full text-[14px] text-[var(--wa-muted)] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  onClick={() => setConfirmResetDb(true)}
                  className="text-[15px] font-medium text-[var(--wa-red)] cursor-pointer disabled:opacity-45"
                >
                  Reset Database to Empty
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default React.memo(SettingsView)

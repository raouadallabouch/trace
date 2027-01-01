import React, { useEffect, useRef, useState } from "react"
import {
  AlertCircle,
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
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  User,
} from "lucide-react"
import type { CloudSyncStatusInfo, TraceSqliteEngine } from "@/db/sqliteEngine"
import { testTursoConnection } from "@/db/tursoSync"
import { testDeepSeekConnection } from "@/ai/deepseekClient"
import { generateStrongVaultKey } from "@/lib/crypto"
import {
  DEFAULT_API_BASE_URL,
  DEFAULT_MODEL_ID,
  updateSettings,
} from "@/lib/storage"
import { normalizeCurrencyCode } from "@/lib/rtl"
import type { AppSettings, GenderOption } from "@/types"

interface SettingsViewProps {
  engine: TraceSqliteEngine
  settings: AppSettings
  cloudStatus: CloudSyncStatusInfo
  readOnlyOffline: boolean
  onClearChat: () => Promise<void>
  onDatabaseRestored: () => Promise<void>
  onSubPageChange?: (inSubPage: boolean) => void
}

type SettingsSubPage = "root" | "profile" | "ai" | "cloud" | "currency" | "storage" | "reset"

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
  "w-full h-11 px-3.5 rounded-[10px] bg-[#f0edf1] border border-transparent focus:bg-white focus:border-[#0e7ef8] text-[15px] text-[#333034] placeholder:text-[#838189] outline-none transition-colors disabled:opacity-50"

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
    className="w-full flex items-center ps-4 bg-white hover:bg-[#f7f4f8] active:bg-[#f0edf1] transition-colors cursor-pointer text-left"
  >
    <div
      className={`w-[29px] h-[29px] rounded-[7px] flex items-center justify-center text-white shrink-0 ${tileBg}`}
    >
      {icon}
    </div>
    <div
      className={`flex-1 min-w-0 ms-3.5 pe-4 py-3 flex items-center justify-between gap-2 ${
        hasTopDivider ? "border-t border-[#e7e4e8]" : ""
      }`}
    >
      <span className="text-[17px] tracking-[-0.3px] text-[#333034] truncate">{title}</span>
      <div className="flex items-center gap-2 shrink-0">
        {badge ? (
          <span className="min-w-[22px] h-[22px] px-1.5 rounded-full bg-[#f12634] text-white text-[12px] font-semibold flex items-center justify-center">
            {badge}
          </span>
        ) : null}
        {value && <span className="text-[15px] text-[#838189]">{value}</span>}
        <ChevronRight className="w-[18px] h-[18px] text-[#c6c3c7]" />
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
}) => {
  const [subPage, setSubPage] = useState<SettingsSubPage>("root")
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
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [baseUrlDraft, setBaseUrlDraft] = useState(settings.apiBaseUrl)
  const [currencyDraft, setCurrencyDraft] = useState(settings.defaultCurrency ?? "")

  // Turso Cloud SQLite Sync drafts
  const [tursoUrlDraft, setTursoUrlDraft] = useState(settings.tursoUrl)
  const [tursoTokenDraft, setTursoTokenDraft] = useState(settings.tursoAuthToken)
  const [tursoKeyDraft, setTursoKeyDraft] = useState(settings.tursoEncryptionKey)
  const [showTursoToken, setShowTursoToken] = useState(false)
  const [showTursoKey, setShowTursoKey] = useState(false)
  const [copiedKey, setCopiedKey] = useState(false)
  const [showTursoGuide, setShowTursoGuide] = useState(!settings.tursoUrl)
  const [testingTurso, setTestingTurso] = useState(false)
  const [syncingAction, setSyncingAction] = useState<string | null>(null)
  const [tursoResult, setTursoResult] = useState<{ ok: boolean; text: string } | null>(null)

  const [fullNameDraft, setFullNameDraft] = useState(settings.profile.fullName ?? "")
  const [genderDraft, setGenderDraft] = useState<string>(settings.profile.gender ?? "")
  const [dobDraft, setDobDraft] = useState(settings.profile.dateOfBirth ?? "")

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
    setBaseUrlDraft(settings.apiBaseUrl)
    setCurrencyDraft(settings.defaultCurrency ?? "")
    setTursoUrlDraft(settings.tursoUrl)
    setTursoTokenDraft(settings.tursoAuthToken)
    setTursoKeyDraft(settings.tursoEncryptionKey)
    setFullNameDraft(settings.profile.fullName ?? "")
    setGenderDraft(settings.profile.gender ?? "")
    setDobDraft(settings.profile.dateOfBirth ?? "")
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

  const handleSaveApiSettings = async (e: React.FormEvent) => {
    e.preventDefault()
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

  const handleTestConnection = async () => {
    setTestingConn(true)
    setConnResult(null)
    if (apiKeyDraft.trim() !== settings.apiKey) {
      updateSettings({
        apiKey: apiKeyDraft.trim(),
        apiBaseUrl: baseUrlDraft.trim() || DEFAULT_API_BASE_URL,
      })
    }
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

  const handleGenerateKey = () => {
    const key = generateStrongVaultKey()
    setTursoKeyDraft(key)
    setShowTursoKey(true)
  }

  const handleCopyKey = () => {
    if (!tursoKeyDraft.trim()) return
    try {
      void navigator.clipboard.writeText(tursoKeyDraft.trim())
      setCopiedKey(true)
      setTimeout(() => setCopiedKey(false), 2000)
    } catch {
      // ignore
    }
  }

  const handleManualCloudAction = async (mode: "auto" | "pull" | "push") => {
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

  const handleDisconnectTurso = () => {
    updateSettings({
      tursoUrl: "",
      tursoAuthToken: "",
      tursoEncryptionKey: "",
      tursoLastSyncedAt: null,
    })
    setTursoResult(null)
    notify(true, "Disconnected Cloud Sync. Local cached data kept.")
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault()
    if (readOnlyOffline) {
      notify(false, "Offline Read-Only: reconnect to update your profile.")
      return
    }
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
    try {
      await onClearChat()
      setConfirmClearChat(false)
      notify(true, "All chat messages cleared.")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Failed to clear chats.")
    }
  }

  const initials = getInitials(settings.profile.fullName)

  const subPageTitles: Record<Exclude<SettingsSubPage, "root">, string> = {
    profile: "Edit Profile",
    ai: "AI Engine",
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
      className={`min-h-full w-full bg-[#f4f2fa] pb-[84px] md:pb-12 ${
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
        <header className="md:hidden ios-fixed-header bg-[#f4f2fa] border-b border-[#e7e4e8]">
          <div className="w-full px-4 flex items-center justify-between">
            <span className="text-[17px] font-semibold tracking-[-0.35px] text-[#333034]">
              Settings
            </span>
          </div>
        </header>
      )}

      {/* Sub-page iOS Drill-Down Header (fixed opaque on mobile, solid sticky on desktop) */}
      {subPage !== "root" && (
        <header className="ios-fixed-header md:sticky md:top-0 md:z-20 bg-[#f4f2fa] border-b border-[#e7e4e8]">
          <div className="w-full max-w-3xl mx-auto px-2 sm:px-6 md:h-[50px] grid grid-cols-3 items-center">
            <button
              type="button"
              onClick={goBackToSettingsRoot}
              className="inline-flex items-center text-[#0e7ef8] hover:opacity-75 cursor-pointer justify-self-start"
            >
              <ChevronLeft className="w-6 h-6 -ms-1" strokeWidth={2.2} />
              <span className="text-[17px] -ms-0.5">Settings</span>
            </button>
            <h2 className="text-[17px] font-semibold tracking-[-0.35px] text-[#333034] text-center truncate">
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
                  ? "bg-white border border-[#e7e4e8] text-[#333034]"
                  : "bg-[#f12634]/10 border border-[#f12634]/25 text-[#c81e2b]"
              }`}
            >
              {feedback.ok ? (
                <Check className="w-4 h-4 text-[#1b8f3a] shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          </div>
        )}

        {readOnlyOffline && (
          <div className="px-4 sm:px-0">
            <div className="px-4 py-3 rounded-[12px] bg-[#fff7bf] text-[#333034] flex items-start gap-2.5 text-[13px]">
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
              <h1 className="text-[32px] sm:text-[34px] font-bold tracking-[-0.5px] leading-[1.1] text-[#333034]">
                Settings
              </h1>
            </div>

            {/* Profile Card (top white card just like Alex in Figma settings.1) */}
            <div className="bg-white border-y sm:border border-[#e7e4e8] sm:rounded-[12px] overflow-hidden">
              <button
                type="button"
                onClick={() => openSubPage("profile")}
                className="w-full px-4 py-3.5 flex items-center gap-3.5 text-left hover:bg-[#f7f4f8] active:bg-[#f0edf1] transition-colors cursor-pointer"
              >
                <div className="w-[56px] h-[56px] rounded-full bg-[#0e7ef8]/12 text-[#0e7ef8] flex items-center justify-center shrink-0 text-[20px] font-semibold">
                  {initials || <User className="w-7 h-7" />}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-[21px] font-medium tracking-[-0.4px] text-[#000000] truncate">
                    {settings.profile.fullName || "Your Profile"}
                  </p>
                  <p className="text-[15px] text-[#838189] truncate">
                    {[
                      settings.defaultCurrency ? `Currency: ${settings.defaultCurrency}` : "Currency unset",
                      settings.profile.gender,
                      settings.profile.dateOfBirth,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <ChevronRight className="w-5 h-5 text-[#c6c3c7] shrink-0" />
              </button>
            </div>

            {/* Group 1: AI Engine & Cloud Sync */}
            <div className="bg-white border-y sm:border border-[#e7e4e8] sm:rounded-[12px] overflow-hidden">
              <SettingsRow
                icon={<KeyRound className="w-[17px] h-[17px]" />}
                tileBg="bg-[#0e7ef8]"
                title="AI Engine & API Key"
                value={settings.apiKey ? "Flash" : undefined}
                badge={!settings.apiKey ? 1 : null}
                onClick={() => openSubPage("ai")}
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

            {/* Group 2: Currency & Backups */}
            <div className="bg-white border-y sm:border border-[#e7e4e8] sm:rounded-[12px] overflow-hidden">
              <SettingsRow
                icon={<Coins className="w-[17px] h-[17px]" />}
                tileBg="bg-[#40dc5d]"
                title="Default Currency"
                value={settings.defaultCurrency ?? "Ask me"}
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
            <div className="bg-white border-y sm:border border-[#e7e4e8] sm:rounded-[12px] overflow-hidden">
              <SettingsRow
                icon={<Trash2 className="w-[17px] h-[17px]" />}
                tileBg="bg-[#f12634]"
                title="Clear Chats & Reset Data"
                onClick={() => openSubPage("reset")}
              />
            </div>

            <p className="px-4 sm:px-1 text-[12.5px] text-[#838189] text-center">
              Trace runs 100% client-side with zero backend server. API keys and encryption keys
              never leave your device.
            </p>
          </>
        )}

        {/* ================================================================= */}
        {/* SUB-PAGE: PROFILE                                                 */}
        {/* ================================================================= */}
        {subPage === "profile" && (
          <form onSubmit={handleSaveProfile} className="px-4 sm:px-0 space-y-5">
            <div className="rounded-[12px] bg-white border border-[#e7e4e8] p-4 space-y-4">
              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[#838189]">Full Name</label>
                <input
                  value={fullNameDraft}
                  onChange={(e) => setFullNameDraft(e.target.value)}
                  disabled={readOnlyOffline}
                  placeholder="Optional"
                  className={iosInputClass}
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[#838189]">Gender</label>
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
                <label className="block text-[13px] font-medium text-[#838189]">
                  Date of Birth{" "}
                  {settings.profile.dobIsEstimated && settings.profile.dateOfBirth && (
                    <span className="text-[#0e7ef8]">(birth year only)</span>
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
                <p className="text-[12px] text-[#838189]">
                  If you mention your name, gender, birthday, or age in chat, Accountant updates
                  this automatically.
                </p>
              </div>
            </div>

            <button
              type="submit"
              disabled={readOnlyOffline}
              className="w-full h-11 rounded-[12px] bg-[#0e7ef8] hover:bg-[#0067da] disabled:bg-[#c6c3c7] text-white text-[16px] font-semibold cursor-pointer transition-colors"
            >
              Save Profile
            </button>
          </form>
        )}

        {/* ================================================================= */}
        {/* SUB-PAGE: AI ENGINE & DEEPSEEK KEY                                */}
        {/* ================================================================= */}
        {subPage === "ai" && (
          <form onSubmit={handleSaveApiSettings} className="px-4 sm:px-0 space-y-5">
            <div className="rounded-[12px] bg-white border border-[#e7e4e8] p-4 space-y-4">
              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[#838189]">
                  DeepSeek API Key
                </label>
                <div className="relative">
                  <input
                    type={showKey ? "text" : "password"}
                    value={apiKeyDraft}
                    onChange={(e) => setApiKeyDraft(e.target.value)}
                    placeholder="sk-..."
                    autoComplete="off"
                    className={`${iosInputClass} pr-11 font-mono text-[14px]`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#838189] hover:text-[#333034] cursor-pointer"
                    aria-label={showKey ? "Hide API key" : "Show API key"}
                  >
                    {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[12px] text-[#838189]">
                  Stored only on this device. Sent directly to DeepSeek and never included in
                  exports or cloud sync.
                </p>
              </div>

              <div className="pt-2 border-t border-[#e7e4e8] flex items-center justify-between text-[14px]">
                <span className="text-[#838189]">Engine</span>
                <span className="font-medium text-[#333034]">DeepSeek Flash (Fast)</span>
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="inline-flex items-center gap-1 text-[13.5px] font-medium text-[#0e7ef8] cursor-pointer"
                >
                  {showAdvanced ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  <span>Custom API endpoint</span>
                </button>

                {showAdvanced && (
                  <div className="mt-3 space-y-3 pt-3 border-t border-[#e7e4e8]">
                    <div className="space-y-1">
                      <label className="block text-[12.5px] text-[#838189]">API Base URL</label>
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
                      ? "bg-[#e4ffd5]/70 text-[#1b5e20]"
                      : "bg-[#f12634]/10 text-[#c81e2b]"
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
                className="h-11 rounded-[12px] bg-white border border-[#e7e4e8] hover:border-[#0e7ef8] text-[#0e7ef8] text-[15px] font-semibold disabled:opacity-45 cursor-pointer transition-colors"
              >
                {testingConn ? "Testing..." : "Test Connection"}
              </button>
              <button
                type="submit"
                className="h-11 rounded-[12px] bg-[#0e7ef8] hover:bg-[#0067da] text-white text-[15px] font-semibold cursor-pointer transition-colors"
              >
                Save Key
              </button>
            </div>
          </form>
        )}

        {/* ================================================================= */}
        {/* SUB-PAGE: DEFAULT CURRENCY (matching Figma settings.3 list style) */}
        {/* ================================================================= */}
        {subPage === "currency" && (
          <div className="px-4 sm:px-0 space-y-5">
            <div className="space-y-2">
              <p className="px-1 text-[13px] font-medium uppercase tracking-wide text-[#838189]">
                Quick Select
              </p>
              <div className="rounded-[12px] bg-white border border-[#e7e4e8] overflow-hidden">
                {[null, ...CURRENCY_PRESETS].map((cur, idx) => {
                  const selected = (settings.defaultCurrency ?? null) === cur
                  return (
                    <button
                      key={cur ?? "unset"}
                      type="button"
                      disabled={readOnlyOffline}
                      onClick={() => void handleSaveCurrency(cur)}
                      className={`w-full px-4 py-3 flex items-center justify-between text-left hover:bg-[#f7f4f8] cursor-pointer disabled:opacity-50 ${
                        idx > 0 ? "border-t border-[#e7e4e8]" : ""
                      }`}
                    >
                      <span className="text-[16px] text-[#333034]">
                        {cur ?? "Unset (ask me every time)"}
                      </span>
                      {selected && <Check className="w-5 h-5 text-[#0e7ef8]" />}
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
              className="rounded-[12px] bg-white border border-[#e7e4e8] p-4 space-y-3"
            >
              <label className="block text-[13px] font-medium text-[#838189]">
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
                  className="px-5 rounded-[10px] bg-[#0e7ef8] hover:bg-[#0067da] disabled:bg-[#c6c3c7] text-white text-[15px] font-semibold cursor-pointer"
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
              className="rounded-[12px] bg-white border border-[#e7e4e8] p-4 space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {cloudStatus.encrypted ? (
                    <ShieldCheck className="w-5 h-5 text-[#1b8f3a]" />
                  ) : (
                    <Cloud className="w-5 h-5 text-[#0e7ef8]" />
                  )}
                  <span className="text-[16px] font-semibold text-[#333034]">
                    {cloudStatus.enabled
                      ? cloudStatus.encrypted
                        ? "End-to-End Encrypted"
                        : "Connected to Turso"
                      : "Not Connected"}
                  </span>
                </div>
                {settings.tursoLastSyncedAt && (
                  <span className="text-[12px] text-[#838189]">
                    Synced {new Date(settings.tursoLastSyncedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </span>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[#838189]">
                  Turso Database URL
                </label>
                <input
                  value={tursoUrlDraft}
                  onChange={(e) => setTursoUrlDraft(e.target.value)}
                  placeholder="libsql://your-db-name.turso.io"
                  className={`${iosInputClass} font-mono text-[13.5px]`}
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[#838189]">
                  Turso Auth Token
                </label>
                <div className="relative">
                  <input
                    type={showTursoToken ? "text" : "password"}
                    value={tursoTokenDraft}
                    onChange={(e) => setTursoTokenDraft(e.target.value)}
                    placeholder="eyJhbGci..."
                    className={`${iosInputClass} pr-11 font-mono text-[13.5px]`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowTursoToken((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#838189] cursor-pointer"
                  >
                    {showTursoToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[13px] font-medium text-[#838189]">
                    Personal Encryption Key (AES-256)
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleGenerateKey}
                      className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[#0e7ef8] cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Generate</span>
                    </button>
                    {tursoKeyDraft.trim() && (
                      <button
                        type="button"
                        onClick={handleCopyKey}
                        className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[#0e7ef8] cursor-pointer"
                      >
                        {copiedKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedKey ? "Copied" : "Copy"}</span>
                      </button>
                    )}
                  </div>
                </div>
                <div className="relative">
                  <input
                    type={showTursoKey ? "text" : "password"}
                    value={tursoKeyDraft}
                    onChange={(e) => setTursoKeyDraft(e.target.value)}
                    placeholder="Same secret passphrase on iPhone & Mac"
                    className={`${iosInputClass} pr-11 font-mono text-[13.5px]`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowTursoKey((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#838189] cursor-pointer"
                  >
                    {showTursoKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[12px] text-[#838189]">
                  Encrypts every change on your device before sending to Turso. Use the exact same
                  key on all your devices.
                </p>
              </div>

              {tursoResult && (
                <div
                  className={`p-3 rounded-[10px] text-[13px] flex items-start gap-2 ${
                    tursoResult.ok
                      ? "bg-[#e4ffd5]/70 text-[#1b5e20]"
                      : "bg-[#f12634]/10 text-[#c81e2b]"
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
                className="w-full h-11 rounded-[12px] bg-[#0e7ef8] hover:bg-[#0067da] disabled:bg-[#c6c3c7] text-white text-[15px] font-semibold cursor-pointer transition-colors"
              >
                {testingTurso ? "Connecting & Syncing..." : "Save & Sync Now"}
              </button>
            </form>

            {cloudStatus.enabled && (
              <div className="rounded-[12px] bg-white border border-[#e7e4e8] overflow-hidden">
                <button
                  type="button"
                  disabled={readOnlyOffline || syncingAction !== null}
                  onClick={() => void handleManualCloudAction("auto")}
                  className="w-full px-4 py-3 flex items-center gap-3 text-[16px] text-[#0e7ef8] hover:bg-[#f7f4f8] cursor-pointer disabled:opacity-45"
                >
                  <RefreshCw className={`w-4 h-4 ${syncingAction === "auto" ? "animate-spin" : ""}`} />
                  <span>Sync Now</span>
                </button>
                <button
                  type="button"
                  disabled={readOnlyOffline || syncingAction !== null}
                  onClick={() => void handleManualCloudAction("pull")}
                  className="w-full px-4 py-3 border-t border-[#e7e4e8] flex items-center gap-3 text-[16px] text-[#333034] hover:bg-[#f7f4f8] cursor-pointer disabled:opacity-45"
                >
                  <CloudDownload className="w-4 h-4 text-[#0e7ef8]" />
                  <span>Force Pull from Cloud</span>
                </button>
                <button
                  type="button"
                  disabled={readOnlyOffline || syncingAction !== null}
                  onClick={() => void handleManualCloudAction("push")}
                  className="w-full px-4 py-3 border-t border-[#e7e4e8] flex items-center gap-3 text-[16px] text-[#333034] hover:bg-[#f7f4f8] cursor-pointer disabled:opacity-45"
                >
                  <CloudUpload className="w-4 h-4 text-[#0e7ef8]" />
                  <span>Force Push Local to Cloud</span>
                </button>
                <button
                  type="button"
                  onClick={handleDisconnectTurso}
                  className="w-full px-4 py-3 border-t border-[#e7e4e8] flex items-center gap-3 text-[16px] text-[#f12634] hover:bg-[#f7f4f8] cursor-pointer"
                >
                  <span>Disconnect Cloud Sync</span>
                </button>
              </div>
            )}

            <div className="rounded-[12px] bg-white border border-[#e7e4e8] p-4">
              <button
                type="button"
                onClick={() => setShowTursoGuide((v) => !v)}
                className="w-full flex items-center justify-between text-[15px] font-medium text-[#333034] cursor-pointer"
              >
                <span>How to set up free Turso sync</span>
                {showTursoGuide ? (
                  <ChevronDown className="w-4 h-4 text-[#838189]" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-[#838189]" />
                )}
              </button>
              {showTursoGuide && (
                <ol className="mt-3 space-y-1.5 text-[13.5px] text-[#838189] list-decimal ps-5">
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
            <div className="rounded-[12px] bg-white border border-[#e7e4e8] divide-y divide-[#e7e4e8]">
              <div className="px-4 py-3 flex items-center justify-between text-[15px]">
                <span className="text-[#838189]">Local database size</span>
                <span className="font-medium text-[#333034] tabular-nums">
                  {formatBytes(storageStats.sqliteBytes)}
                </span>
              </div>
              <div className="px-4 py-3 flex items-center justify-between text-[15px]">
                <span className="text-[#838189]">Undo snapshots saved</span>
                <span className="font-medium text-[#333034] tabular-nums">
                  {storageStats.snapshotCount} / 50
                </span>
              </div>
              {storageStats.usageBytes !== null && (
                <div className="px-4 py-3 flex items-center justify-between text-[15px]">
                  <span className="text-[#838189]">Browser storage used</span>
                  <span className="font-medium text-[#333034] tabular-nums">
                    {formatBytes(storageStats.usageBytes)}
                  </span>
                </div>
              )}
            </div>

            <div className="rounded-[12px] bg-white border border-[#e7e4e8] overflow-hidden">
              <button
                type="button"
                onClick={handleExportSqlite}
                className="w-full px-4 py-3.5 flex items-center gap-3 text-[16px] text-[#0e7ef8] hover:bg-[#f7f4f8] cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Export SQLite File (.sqlite)</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportJson()}
                className="w-full px-4 py-3.5 border-t border-[#e7e4e8] flex items-center gap-3 text-[16px] text-[#0e7ef8] hover:bg-[#f7f4f8] cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Export Full Backup (.json)</span>
              </button>
              <button
                type="button"
                disabled={readOnlyOffline}
                onClick={() => fileInputRef.current?.click()}
                className="w-full px-4 py-3.5 border-t border-[#e7e4e8] flex items-center gap-3 text-[16px] text-[#333034] hover:bg-[#f7f4f8] cursor-pointer disabled:opacity-45"
              >
                <Upload className="w-4 h-4 text-[#0e7ef8]" />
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
            <div className="rounded-[12px] bg-white border border-[#e7e4e8] p-4 space-y-3">
              <div>
                <p className="text-[16px] font-semibold text-[#333034]">Clear All Chat Messages</p>
                <p className="text-[13.5px] text-[#838189] mt-0.5">
                  Clears chat history across all 4 chats. Your accounts, transactions, and debts
                  stay untouched.
                </p>
              </div>
              {confirmClearChat ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleClearAllChats()}
                    className="px-4 py-2 rounded-full bg-[#f12634] text-white text-[14px] font-semibold cursor-pointer"
                  >
                    Confirm Clear All Chats
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearChat(false)}
                    className="px-4 py-2 rounded-full text-[14px] text-[#838189] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  onClick={() => setConfirmClearChat(true)}
                  className="text-[15px] font-medium text-[#f12634] cursor-pointer disabled:opacity-45"
                >
                  Clear All Chat History
                </button>
              )}
            </div>

            <div className="rounded-[12px] bg-white border border-[#e7e4e8] p-4 space-y-3">
              <div>
                <p className="text-[16px] font-semibold text-[#333034]">Reset Financial Database</p>
                <p className="text-[13.5px] text-[#838189] mt-0.5">
                  Wipes all accounts, transactions, debts, custom tables, and Undo history. Export
                  a backup first if you might need your records.
                </p>
              </div>
              {confirmResetDb ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleResetDatabase()}
                    className="px-4 py-2 rounded-full bg-[#f12634] text-white text-[14px] font-semibold cursor-pointer"
                  >
                    Yes, Wipe Database
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmResetDb(false)}
                    className="px-4 py-2 rounded-full text-[14px] text-[#838189] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  onClick={() => setConfirmResetDb(true)}
                  className="text-[15px] font-medium text-[#f12634] cursor-pointer disabled:opacity-45"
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

export default SettingsView

import React, { useEffect, useRef, useState } from "react"
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudDownload,
  CloudOff,
  CloudUpload,
  Copy,
  Download,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Loader2,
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
import GlyphButton from "./GlyphButton"

interface SettingsViewProps {
  engine: TraceSqliteEngine
  settings: AppSettings
  cloudStatus: CloudSyncStatusInfo
  readOnlyOffline: boolean
  onClearChat: () => Promise<void>
  onDatabaseRestored: () => Promise<void>
}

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

export const SettingsView: React.FC<SettingsViewProps> = ({
  engine,
  settings,
  cloudStatus,
  readOnlyOffline,
  onClearChat,
  onDatabaseRestored,
}) => {
  const [apiKeyDraft, setApiKeyDraft] = useState(settings.apiKey)
  const [showKey, setShowKey] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [modelDraft, setModelDraft] = useState(settings.model)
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
    setModelDraft(settings.model)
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
      const normalizedCur = currencyDraft.trim() ? normalizeCurrencyCode(currencyDraft) : null
      const currencyChanged = normalizedCur !== settings.defaultCurrency
      if (currencyChanged && readOnlyOffline) {
        notify(false, "Offline Read-Only: reconnect before changing synced Default Currency.")
        return
      }
      updateSettings({
        apiKey: apiKeyDraft.trim(),
        model: modelDraft.trim() || DEFAULT_MODEL_ID,
        apiBaseUrl: baseUrlDraft.trim() || DEFAULT_API_BASE_URL,
        defaultCurrency: normalizedCur,
      })
      if (currencyChanged && engine.isCloudEnabled() && engine.isOnline()) {
        await engine.syncMetaToCloud()
      }
      notify(true, "API & currency settings saved on this device.")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Invalid settings value.")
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
          ? `Connected — deepseek-flash verified (${res.models.length} models available).`
          : `Connected (${res.models.length} models returned: ${res.models.slice(0, 5).join(", ")}).`,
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
        text: "Secret Encryption Key must be at least 6 characters (or leave empty for non-E2EE mode).",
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
          ? ` Scrubbed ${syncRes.scrubbedTables.length} plaintext table(s) from Turso.`
          : ""
      const encPrefix = syncRes.encrypted ? "[E2EE AES-256-GCM] " : ""
      const actionMsg =
        syncRes.action === "pushed"
          ? `${encPrefix}Connected & uploaded your data to Turso!${scrubbedNote}`
          : syncRes.action === "pulled"
            ? `${encPrefix}Connected & decrypted/restored your cloud ledger from Turso!`
            : `${encPrefix}Connected & already up to date with Turso.`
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
            ? `Pushed local database to Turso (rev #${res.revision ?? 0}).`
            : res.action === "pulled"
              ? `Pulled latest database from Turso (rev #${res.revision ?? 0}).`
              : `Already in sync with Turso (rev #${res.revision ?? 0}).`,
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
    notify(true, "Disconnected Turso Cloud Sync. Trace is now in local-only mode (cached data kept).")
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault()
    if (readOnlyOffline) {
      notify(false, "Offline Read-Only: reconnect to update your cloud-synced profile.")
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
      notify(
        true,
        engine.isCloudEnabled()
          ? "Profile saved & synced to Turso."
          : "Local profile saved. Trace will use it dynamically in chat."
      )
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
      notify(true, "Exported .sqlite database file.")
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
      notify(true, "Exported full JSON backup (API keys & cloud tokens excluded).")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "JSON export failed.")
    }
  }

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    if (readOnlyOffline) {
      notify(false, "Offline Read-Only: reconnect to import and sync a backup.")
      return
    }

    try {
      if (file.name.toLowerCase().endsWith(".json")) {
        const text = await file.text()
        const res = await engine.importFullJsonBackup(text)
        await onDatabaseRestored()
        notify(
          true,
          `Imported Trace JSON backup cleanly (${res.restoredMessages} chat messages restored).`
        )
      } else {
        const buf = await file.arrayBuffer()
        await engine.importSqliteBytes(new Uint8Array(buf), file.name)
        await onDatabaseRestored()
        notify(true, `Imported SQLite database "${file.name}" cleanly.`)
      }
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Import failed.")
    }
  }

  return (
    <div className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-8 pb-16">
      <div className="space-y-1 border-b border-neutral-200 pb-4">
        <p className="font-departure text-[11px] uppercase tracking-[0.14em] text-[#0052ff]">
          KEYS STRICTLY ON-DEVICE · ZERO BACKEND SERVER
        </p>
        <h1 className="font-display text-2xl sm:text-3xl font-black tracking-tight text-neutral-950">
          Settings &amp; Cloud Sync
        </h1>
      </div>

      {readOnlyOffline && (
        <div className="px-4 py-3 border-s-2 border-amber-600 border-y border-e border-amber-300 bg-amber-50/70 flex items-start gap-2.5 text-xs text-amber-900">
          <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>
            <strong>Offline Read-Only Mode:</strong> You can still export local backups offline. Cloud-synced edits (profile, currency, imports, resets) unlock automatically once you are back online.
          </span>
        </div>
      )}

      {feedback && (
        <div
          className={`px-3.5 py-2.5 border text-xs flex items-center gap-2 ${
            feedback.ok
              ? "border-neutral-950 bg-neutral-50 text-neutral-900"
              : "border-red-500 bg-red-50 text-red-700"
          }`}
        >
          {feedback.ok ? (
            <Check className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* ================================================================= */}
      {/* 1. TURSO CLOUD SQLITE SYNC (MULTI-DEVICE + STOLEN PHONE SAFETY)   */}
      {/* ================================================================= */}
      <form
        onSubmit={handleConnectAndSyncTurso}
        className="border-t-2 border-neutral-950 pt-5 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cloud className="w-4 h-4 text-[#0052ff]" />
            <h2 className="font-departure text-xs uppercase tracking-widest text-neutral-700">
              TURSO CLOUD SQLITE SYNC
            </h2>
          </div>

          <span
            className={`px-2 py-0.5 font-departure text-[10px] uppercase tracking-wider border ${
              cloudStatus.enabled
                ? cloudStatus.state === "offline_readonly"
                  ? "border-amber-500 bg-amber-50 text-amber-800"
                  : cloudStatus.state === "error"
                    ? "border-red-400 bg-red-50 text-red-700"
                    : "border-emerald-600/40 bg-emerald-50 text-emerald-800"
                : "border-neutral-200 bg-neutral-50 text-neutral-500"
            }`}
          >
            {cloudStatus.enabled
              ? cloudStatus.state === "offline_readonly"
                ? "OFFLINE · READ-ONLY"
                : cloudStatus.state === "syncing"
                  ? "SYNCING..."
                  : cloudStatus.state === "error"
                    ? "SYNC ERROR"
                    : `${cloudStatus.encrypted ? "E2EE AES-256 · " : ""}SYNCED${
                        cloudStatus.revision !== null ? ` · REV #${cloudStatus.revision}` : ""
                      }`
              : "NOT CONFIGURED (LOCAL ONLY)"}
          </span>
        </div>

        <p className="text-xs text-neutral-600 leading-relaxed">
          Connect a free personal <strong>Turso</strong> cloud SQLite database so your accounts, transactions, AI-created tables, profile, and chat history stay safe even if your phone is lost or broken. While offline, your phone keeps a local <strong>read-only</strong> mirror; all writes sync to Turso once online.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label
              htmlFor="turso-url"
              className="block font-departure text-[11px] uppercase tracking-wider text-neutral-700"
            >
              Turso Database URL
            </label>
            <input
              id="turso-url"
              type="text"
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              value={tursoUrlDraft}
              onChange={(e) => setTursoUrlDraft(e.target.value)}
              placeholder="libsql://trace-yourname.turso.io"
              className="w-full h-11 px-3.5 bg-white border border-neutral-300 focus:border-[#0052ff] font-departure text-xs text-neutral-950 outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="turso-token"
              className="block font-departure text-[11px] uppercase tracking-wider text-neutral-700"
            >
              Turso Auth Token
            </label>
            <div className="relative">
              <input
                id="turso-token"
                type={showTursoToken ? "text" : "password"}
                dir="ltr"
                autoComplete="off"
                spellCheck={false}
                value={tursoTokenDraft}
                onChange={(e) => setTursoTokenDraft(e.target.value)}
                placeholder="eyJhbGciOi..."
                className="w-full h-11 pl-3.5 pr-10 bg-white border border-neutral-300 focus:border-[#0052ff] font-departure text-xs text-neutral-950 outline-none"
              />
              <button
                type="button"
                onClick={() => setShowTursoToken((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-900 cursor-pointer"
                aria-label={showTursoToken ? "Hide Turso token" : "Show Turso token"}
              >
                {showTursoToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>

        {/* Client-Side Zero-Knowledge E2EE Key */}
        <div className="p-3.5 border border-neutral-950 bg-neutral-50/70 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="turso-e2ee-key"
              className="inline-flex items-center gap-1.5 font-departure text-[11px] uppercase tracking-wider text-neutral-900 font-bold"
            >
              <Lock className="w-3.5 h-3.5 text-[#0052ff]" />
              <span>Secret Encryption Key (Zero-Knowledge E2EE)</span>
            </label>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleGenerateKey}
                className="inline-flex items-center gap-1 px-2 py-1 border border-neutral-300 bg-white hover:border-[#0052ff] hover:text-[#0052ff] font-departure text-[10px] uppercase cursor-pointer"
                title="Generate a strong random vault key"
              >
                <Sparkles className="w-3 h-3" />
                <span>GENERATE</span>
              </button>
              {tursoKeyDraft.trim() && (
                <button
                  type="button"
                  onClick={handleCopyKey}
                  className="inline-flex items-center gap-1 px-2 py-1 border border-neutral-300 bg-white hover:border-[#0052ff] hover:text-[#0052ff] font-departure text-[10px] uppercase cursor-pointer"
                >
                  {copiedKey ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedKey ? "COPIED" : "COPY"}</span>
                </button>
              )}
            </div>
          </div>

          <div className="relative">
            <input
              id="turso-e2ee-key"
              type={showTursoKey ? "text" : "password"}
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              value={tursoKeyDraft}
              onChange={(e) => setTursoKeyDraft(e.target.value)}
              placeholder="Enter or generate your secret passphrase (put the exact same key on iPhone & Mac)"
              className="w-full h-11 pl-3.5 pr-10 bg-white border border-neutral-300 focus:border-[#0052ff] font-departure text-xs text-neutral-950 outline-none"
            />
            <button
              type="button"
              onClick={() => setShowTursoKey((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-900 cursor-pointer"
              aria-label={showTursoKey ? "Hide encryption key" : "Show encryption key"}
            >
              {showTursoKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>

          <p className="text-[11px] text-neutral-600 leading-relaxed">
            When set, Trace uses an append-only <strong>AES-256-GCM encrypted WAL</strong> (<code className="font-departure">_trace_vault_ops</code> + rolling checkpoints in <code className="font-departure">_trace_vault_checkpoints</code>). Each change uploads only a tiny encrypted delta, keeps the last 5 encrypted checkpoints as cloud backups, and automatically <strong>deletes all old plaintext tables</strong> from Turso.{" "}
            <strong className="text-neutral-900">
              Save this key in Apple Passwords / iCloud Keychain — nobody (not even Turso) can recover it if lost.
            </strong>
          </p>
        </div>

        <p className="text-xs text-neutral-500 flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>
            Token stays exclusively in localStorage on this device and is never included in backups or Git. If your phone is stolen, revoke the token in Turso immediately.
          </span>
        </p>

        {tursoResult && (
          <p
            className={`text-xs font-departure p-2.5 border ${
              tursoResult.ok
                ? "border-emerald-600/40 bg-emerald-50/50 text-emerald-800"
                : "border-red-400 bg-red-50 text-red-700"
            }`}
          >
            {tursoResult.text}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <GlyphButton
            type="submit"
            variant="reversed"
            disabled={testingTurso || !tursoUrlDraft.trim() || !tursoTokenDraft.trim()}
            className="h-10 px-5 text-xs"
          >
            {testingTurso ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Cloud className="w-3.5 h-3.5" />
            )}
            <span>
              {tursoKeyDraft.trim()
                ? cloudStatus.encrypted
                  ? "SAVE & E2EE SYNC"
                  : "ENABLE E2EE & SCRUB CLOUD"
                : cloudStatus.enabled
                  ? "SAVE & SYNC"
                  : "CONNECT & SYNC"}
            </span>
          </GlyphButton>

          {cloudStatus.enabled && (
            <>
              <button
                type="button"
                disabled={readOnlyOffline || syncingAction !== null}
                onClick={() => void handleManualCloudAction("auto")}
                className="inline-flex items-center gap-1.5 h-10 px-3.5 border border-neutral-950 bg-white hover:bg-neutral-950 hover:text-white font-departure text-[11px] uppercase cursor-pointer disabled:opacity-45"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingAction === "auto" ? "animate-spin" : ""}`} />
                <span>SYNC NOW</span>
              </button>

              <button
                type="button"
                disabled={readOnlyOffline || syncingAction !== null}
                onClick={() => void handleManualCloudAction("pull")}
                className="inline-flex items-center gap-1.5 h-10 px-3 border border-neutral-300 bg-white hover:border-[#0052ff] hover:text-[#0052ff] font-departure text-[10px] uppercase cursor-pointer disabled:opacity-45"
                title="Replace local cache with Turso cloud state"
              >
                <CloudDownload className="w-3.5 h-3.5" />
                <span>PULL CLOUD</span>
              </button>

              <button
                type="button"
                disabled={readOnlyOffline || syncingAction !== null}
                onClick={() => void handleManualCloudAction("push")}
                className="inline-flex items-center gap-1.5 h-10 px-3 border border-neutral-300 bg-white hover:border-[#0052ff] hover:text-[#0052ff] font-departure text-[10px] uppercase cursor-pointer disabled:opacity-45"
                title="Overwrite Turso cloud with current local database"
              >
                <CloudUpload className="w-3.5 h-3.5" />
                <span>PUSH LOCAL</span>
              </button>

              <button
                type="button"
                onClick={handleDisconnectTurso}
                className="inline-flex items-center gap-1.5 h-10 px-3 border border-neutral-200 hover:border-red-500 text-neutral-500 hover:text-red-600 font-departure text-[10px] uppercase cursor-pointer"
              >
                <CloudOff className="w-3.5 h-3.5" />
                <span>DISCONNECT</span>
              </button>
            </>
          )}
        </div>

        {/* Collapsible 1-minute setup guide */}
        <div className="border-t border-neutral-200 pt-3">
          <button
            type="button"
            onClick={() => setShowTursoGuide((v) => !v)}
            className="inline-flex items-center gap-1.5 font-departure text-[11px] uppercase tracking-wider text-neutral-500 hover:text-neutral-950 cursor-pointer"
          >
            {showTursoGuide ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <span>HOW TO GET YOUR FREE TURSO URL &amp; TOKEN (1 MIN)</span>
          </button>

          {showTursoGuide && (
            <ol className="mt-3 p-3.5 border border-neutral-200 bg-neutral-50/70 space-y-2 text-xs text-neutral-700 list-decimal ps-6 leading-relaxed">
              <li>
                Create a free account at{" "}
                <a
                  href="https://app.turso.tech"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#0052ff] underline font-medium"
                >
                  app.turso.tech
                </a>{" "}
                (Sign in with GitHub takes 10 seconds).
              </li>
              <li>
                Click <strong>Create Database</strong>, name it <code className="font-departure bg-white px-1 border border-neutral-200">trace</code>, and pick the closest region (e.g. Frankfurt or Madrid).
              </li>
              <li>
                Open your database, click <strong>Create Token</strong> (Read &amp; Write, Never Expires or 1 year), and copy both the <strong>Database URL</strong> (<code className="font-departure bg-white px-1 border border-neutral-200">libsql://...</code>) and the <strong>Auth Token</strong>.
              </li>
              <li>
                Paste both above and tap <strong>CONNECT &amp; SYNC</strong>. Your existing local accounts will upload automatically if the cloud DB is empty!
              </li>
            </ol>
          )}
        </div>
      </form>

      {/* ================================================================= */}
      {/* 2. DEEPSEEK API & DEFAULT CURRENCY                                */}
      {/* ================================================================= */}
      <form onSubmit={handleSaveApiSettings} className="border-t-2 border-neutral-950 pt-5 space-y-5">
        <div className="flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-[#0052ff]" />
          <h2 className="font-departure text-xs uppercase tracking-widest text-neutral-700">
            DEEPSEEK API &amp; CURRENCY
          </h2>
        </div>

        <div className="space-y-2">
          <label
            htmlFor="deepseek-api-key"
            className="block font-departure text-[11px] uppercase tracking-wider text-neutral-700"
          >
            DeepSeek API Key
          </label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <input
                id="deepseek-api-key"
                type={showKey ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                dir="ltr"
                value={apiKeyDraft}
                onChange={(e) => setApiKeyDraft(e.target.value)}
                placeholder="sk-..."
                className="w-full h-11 pl-3.5 pr-10 bg-white border border-neutral-300 focus:border-[#0052ff] font-departure text-sm text-neutral-950 outline-none"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-900 cursor-pointer"
                aria-label={showKey ? "Hide API key" : "Show API key"}
              >
                {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <GlyphButton
              variant="standard"
              onClick={() => void handleTestConnection()}
              disabled={testingConn || !apiKeyDraft.trim()}
              className="h-11 px-4 text-xs shrink-0"
            >
              {testingConn ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "TEST"}
            </GlyphButton>
          </div>
          {/* Client-Side Zero-Knowledge E2EE Key */}
        <div className="p-3.5 border border-neutral-950 bg-neutral-50/70 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="turso-e2ee-key"
              className="inline-flex items-center gap-1.5 font-departure text-[11px] uppercase tracking-wider text-neutral-900 font-bold"
            >
              <Lock className="w-3.5 h-3.5 text-[#0052ff]" />
              <span>Secret Encryption Key (Zero-Knowledge E2EE)</span>
            </label>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleGenerateKey}
                className="inline-flex items-center gap-1 px-2 py-1 border border-neutral-300 bg-white hover:border-[#0052ff] hover:text-[#0052ff] font-departure text-[10px] uppercase cursor-pointer"
                title="Generate a strong random vault key"
              >
                <Sparkles className="w-3 h-3" />
                <span>GENERATE</span>
              </button>
              {tursoKeyDraft.trim() && (
                <button
                  type="button"
                  onClick={handleCopyKey}
                  className="inline-flex items-center gap-1 px-2 py-1 border border-neutral-300 bg-white hover:border-[#0052ff] hover:text-[#0052ff] font-departure text-[10px] uppercase cursor-pointer"
                >
                  {copiedKey ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedKey ? "COPIED" : "COPY"}</span>
                </button>
              )}
            </div>
          </div>

          <div className="relative">
            <input
              id="turso-e2ee-key"
              type={showTursoKey ? "text" : "password"}
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              value={tursoKeyDraft}
              onChange={(e) => setTursoKeyDraft(e.target.value)}
              placeholder="Enter or generate your secret passphrase (put the exact same key on iPhone & Mac)"
              className="w-full h-11 pl-3.5 pr-10 bg-white border border-neutral-300 focus:border-[#0052ff] font-departure text-xs text-neutral-950 outline-none"
            />
            <button
              type="button"
              onClick={() => setShowTursoKey((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-900 cursor-pointer"
              aria-label={showTursoKey ? "Hide encryption key" : "Show encryption key"}
            >
              {showTursoKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>

          <p className="text-[11px] text-neutral-600 leading-relaxed">
            When set, Trace uses an append-only <strong>AES-256-GCM encrypted WAL</strong> (<code className="font-departure">_trace_vault_ops</code> + rolling checkpoints in <code className="font-departure">_trace_vault_checkpoints</code>). Each change uploads only a tiny encrypted delta, keeps the last 5 encrypted checkpoints as cloud backups, and automatically <strong>deletes all old plaintext tables</strong> from Turso.{" "}
            <strong className="text-neutral-900">
              Save this key in Apple Passwords / iCloud Keychain — nobody (not even Turso) can recover it if lost.
            </strong>
          </p>
        </div>

        <p className="text-xs text-neutral-500 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>
              Stored exclusively in localStorage on this device and sent only to DeepSeek API. Never exported in backups.
            </span>
          </p>
          {connResult && (
            <p
              className={`text-xs font-departure p-2.5 border ${
                connResult.ok
                  ? "border-emerald-600/40 bg-emerald-50/50 text-emerald-800"
                  : "border-red-400 bg-red-50 text-red-700"
              }`}
            >
              {connResult.text}
            </p>
          )}
        </div>

        {/* Default Currency (Starts UNSET until set here or confirmed via AI) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="default-currency"
              className="block font-departure text-[11px] uppercase tracking-wider text-neutral-700"
            >
              Default Currency (Optional)
            </label>
            <span className="font-departure text-[10px] uppercase text-neutral-500">
              CURRENT: <strong className="text-neutral-950">{settings.defaultCurrency ?? "NOT SET"}</strong>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="default-currency"
              type="text"
              dir="ltr"
              maxLength={8}
              disabled={readOnlyOffline}
              value={currencyDraft}
              onChange={(e) => setCurrencyDraft(e.target.value.toUpperCase())}
              placeholder="Not set (AI will ask)"
              className="h-10 w-48 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] font-departure text-sm uppercase outline-none disabled:bg-neutral-50"
            />
            {CURRENCY_PRESETS.map((code) => (
              <button
                key={code}
                type="button"
                disabled={readOnlyOffline}
                onClick={() => setCurrencyDraft(code)}
                className={`h-10 px-2.5 border font-departure text-xs cursor-pointer transition-colors disabled:opacity-45 ${
                  currencyDraft === code
                    ? "bg-[#0052ff] border-[#0038b8] text-white"
                    : "bg-white border-neutral-300 text-neutral-700 hover:border-neutral-950"
                }`}
              >
                {code}
              </button>
            ))}
            {currencyDraft && !readOnlyOffline && (
              <button
                type="button"
                onClick={() => setCurrencyDraft("")}
                className="h-10 px-2.5 border border-neutral-200 font-departure text-[10px] uppercase text-neutral-500 hover:text-red-600 cursor-pointer"
              >
                UNSET
              </button>
            )}
          </div>
          <p className="text-xs text-neutral-500">
            When unset, Trace will never guess your currency—it will ask you and offer to save it here after you confirm.
          </p>
        </div>

        {/* Advanced API override */}
        <div className="border-t border-neutral-200 pt-3">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="inline-flex items-center gap-1.5 font-departure text-[11px] uppercase tracking-wider text-neutral-500 hover:text-neutral-950 cursor-pointer"
          >
            {showAdvanced ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <span>ADVANCED MODEL &amp; ENDPOINT</span>
          </button>

          {showAdvanced && (
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block font-departure text-[10px] uppercase text-neutral-600">
                  Model ID
                </label>
                <input
                  dir="ltr"
                  value={modelDraft}
                  onChange={(e) => setModelDraft(e.target.value)}
                  className="w-full h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] font-departure text-xs outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="block font-departure text-[10px] uppercase text-neutral-600">
                  API Base URL
                </label>
                <input
                  dir="ltr"
                  value={baseUrlDraft}
                  onChange={(e) => setBaseUrlDraft(e.target.value)}
                  className="w-full h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] font-departure text-xs outline-none"
                />
              </div>
            </div>
          )}
        </div>

        <div>
          <GlyphButton type="submit" variant="reversed" className="h-10 px-6 text-xs">
            SAVE API SETTINGS
          </GlyphButton>
        </div>
      </form>

      {/* ================================================================= */}
      {/* 3. OPTIONAL USER PROFILE (AUTO-SYNCED WITH AI & CLOUD)            */}
      {/* ================================================================= */}
      <form onSubmit={handleSaveProfile} className="border-t-2 border-neutral-950 pt-5 space-y-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <User className="w-4 h-4 text-[#0052ff]" />
            <h2 className="font-departure text-xs uppercase tracking-widest text-neutral-700">
              USER PROFILE (OPTIONAL · AI &amp; CLOUD SYNCED)
            </h2>
          </div>
          <p className="text-xs text-neutral-500">
            All fields are optional. When filled, Trace includes them in dynamic context—and if you mention your name, gender, age, or birthday in chat, Trace updates these fields automatically.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <label
              htmlFor="profile-name"
              className="block font-departure text-[11px] uppercase tracking-wider text-neutral-700"
            >
              Full Name
            </label>
            <input
              id="profile-name"
              type="text"
              disabled={readOnlyOffline}
              value={fullNameDraft}
              onChange={(e) => setFullNameDraft(e.target.value)}
              placeholder="Optional"
              className="w-full h-11 px-3.5 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm outline-none disabled:bg-neutral-50"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="profile-gender"
              className="block font-departure text-[11px] uppercase tracking-wider text-neutral-700"
            >
              Gender
            </label>
            <select
              id="profile-gender"
              disabled={readOnlyOffline}
              value={genderDraft}
              onChange={(e) => setGenderDraft(e.target.value)}
              className="w-full h-11 px-3.5 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm outline-none disabled:bg-neutral-50"
            >
              <option value="">Not set</option>
              <option value="Male">Male</option>
              <option value="Female">Female</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <label
                htmlFor="profile-dob"
                className="block font-departure text-[11px] uppercase tracking-wider text-neutral-700"
              >
                Date of Birth
              </label>
              {dobDraft && dobDraft.length < 10 ? (
                <span className="font-departure text-[9px] uppercase px-1.5 py-0.5 bg-neutral-100 border border-neutral-200 text-neutral-700">
                  {dobDraft.length === 4 ? `YEAR: ${dobDraft}` : `SAVED: ${dobDraft}`}
                </span>
              ) : settings.profile.dobIsEstimated && settings.profile.dateOfBirth ? (
                <span className="font-departure text-[9px] uppercase px-1.5 py-0.5 bg-neutral-100 border border-neutral-200 text-neutral-600">
                  ESTIMATED
                </span>
              ) : null}
            </div>
            <div className="flex gap-1.5">
              <input
                id="profile-dob"
                type="date"
                dir="ltr"
                disabled={readOnlyOffline}
                value={/^\d{4}-\d{2}-\d{2}$/.test(dobDraft) ? dobDraft : ""}
                onChange={(e) => setDobDraft(e.target.value)}
                className="flex-1 h-11 px-3.5 bg-white border border-neutral-300 focus:border-[#0052ff] font-departure text-sm outline-none disabled:bg-neutral-50"
              />
              {dobDraft && !readOnlyOffline && (
                <button
                  type="button"
                  onClick={() => setDobDraft("")}
                  className="h-11 px-2.5 border border-neutral-200 hover:border-red-500 text-neutral-500 hover:text-red-600 font-departure text-[10px] uppercase cursor-pointer"
                  title="Clear saved date / birth year"
                >
                  CLEAR
                </button>
              )}
            </div>
            {dobDraft && dobDraft.length < 10 && (
              <p className="text-[10px] text-neutral-500 font-departure">
                Exact day unknown — saved as {dobDraft} without fabricating month/day. Pick a date above to set exact birthday.
              </p>
            )}
          </div>
        </div>

        <div>
          <GlyphButton
            type="submit"
            variant="standard"
            disabled={readOnlyOffline}
            className="h-10 px-6 text-xs"
          >
            SAVE PROFILE
          </GlyphButton>
        </div>
      </form>

      {/* ================================================================= */}
      {/* 4. BACKUP, RESTORE & STORAGE SAFETY                               */}
      {/* ================================================================= */}
      <section className="border-t-2 border-neutral-950 pt-5 space-y-5">
        <div className="flex items-center gap-2">
          <HardDrive className="w-4 h-4 text-[#0052ff]" />
          <h2 className="font-departure text-xs uppercase tracking-widest text-neutral-700">
            LOCAL BACKUP, RESTORE &amp; STORAGE
          </h2>
        </div>

        <dl className="grid grid-cols-3 divide-x divide-neutral-200 border border-neutral-200 bg-neutral-50/60">
          <div className="p-3">
            <dt className="font-departure text-[10px] uppercase text-neutral-500">SQLITE CACHE</dt>
            <dd className="font-departure text-sm font-bold text-neutral-950 mt-0.5">
              {formatBytes(storageStats.sqliteBytes)}
            </dd>
          </div>
          <div className="p-3">
            <dt className="font-departure text-[10px] uppercase text-neutral-500">UNDO SNAPSHOTS</dt>
            <dd className="font-departure text-sm font-bold text-neutral-950 mt-0.5">
              {storageStats.snapshotCount} / 50
            </dd>
          </div>
          <div className="p-3">
            <dt className="font-departure text-[10px] uppercase text-neutral-500">LAST CLOUD SYNC</dt>
            <dd className="font-departure text-xs font-bold text-neutral-950 mt-0.5">
              {cloudStatus.lastSyncedAt
                ? new Date(cloudStatus.lastSyncedAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : "—"}
            </dd>
          </div>
        </dl>

        <div className="flex flex-wrap items-center gap-3">
          <GlyphButton
            variant="reversed"
            onClick={handleExportSqlite}
            className="h-10 px-4 text-xs"
          >
            <Download className="w-3.5 h-3.5" />
            <span>EXPORT .SQLITE</span>
          </GlyphButton>

          <GlyphButton
            variant="standard"
            onClick={() => void handleExportJson()}
            className="h-10 px-4 text-xs"
          >
            <Download className="w-3.5 h-3.5" />
            <span>EXPORT .JSON</span>
          </GlyphButton>

          <input
            ref={fileInputRef}
            type="file"
            accept=".sqlite,.sqlite3,.db,.json"
            onChange={(e) => void handleImportFile(e)}
            className="hidden"
          />
          <button
            type="button"
            disabled={readOnlyOffline}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 h-10 px-4 border border-neutral-950 bg-white hover:bg-neutral-950 hover:text-white font-departure text-xs uppercase tracking-wider transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>IMPORT BACKUP</span>
          </button>
        </div>

        {/* Danger Zone */}
        {!readOnlyOffline && (
          <div className="pt-4 border-t border-neutral-200 space-y-3">
            <p className="font-departure text-[10px] uppercase tracking-widest text-red-600">
              RESET CONTROLS
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {confirmClearChat ? (
                <div className="inline-flex items-center gap-2 px-3 h-9 border border-red-500 bg-red-50 text-xs">
                  <span className="font-departure text-red-700">CLEAR ALL CHAT?</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await onClearChat()
                      setConfirmClearChat(false)
                      notify(true, "Chat history cleared.")
                    }}
                    className="font-departure font-bold text-red-700 hover:underline cursor-pointer"
                  >
                    CONFIRM
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearChat(false)}
                    className="font-departure text-neutral-600 hover:underline cursor-pointer"
                  >
                    CANCEL
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearChat(true)}
                  className="inline-flex items-center gap-1.5 h-9 px-3 border border-neutral-300 hover:border-red-500 text-neutral-600 hover:text-red-600 font-departure text-[11px] uppercase cursor-pointer transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>CLEAR CHAT HISTORY</span>
                </button>
              )}

              {confirmResetDb ? (
                <div className="inline-flex items-center gap-2 px-3 h-9 border border-red-600 bg-red-50 text-xs">
                  <span className="font-departure text-red-700">
                    {cloudStatus.enabled ? "WIPE LOCAL & CLOUD DB?" : "WIPE LOCAL SQLITE DB?"}
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      await engine.factoryResetDatabase()
                      await onDatabaseRestored()
                      setConfirmResetDb(false)
                      notify(true, "Database reset to clean initial schema.")
                    }}
                    className="font-departure font-bold text-red-700 hover:underline cursor-pointer"
                  >
                    WIPE NOW
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmResetDb(false)}
                    className="font-departure text-neutral-600 hover:underline cursor-pointer"
                  >
                    CANCEL
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmResetDb(true)}
                  className="inline-flex items-center gap-1.5 h-9 px-3 border border-red-200 hover:border-red-600 text-red-600 font-departure text-[11px] uppercase cursor-pointer transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>FACTORY RESET DATABASE</span>
                </button>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

export default SettingsView

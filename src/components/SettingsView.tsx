import React, { useEffect, useRef, useState } from "react"
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Loader2,
  ShieldCheck,
  Trash2,
  Upload,
  User,
} from "lucide-react"
import type { TraceSqliteEngine } from "@/db/sqliteEngine"
import { testDeepSeekConnection } from "@/ai/deepseekClient"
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
  onClearChat,
  onDatabaseRestored,
}) => {
  const [apiKeyDraft, setApiKeyDraft] = useState(settings.apiKey)
  const [showKey, setShowKey] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [modelDraft, setModelDraft] = useState(settings.model)
  const [baseUrlDraft, setBaseUrlDraft] = useState(settings.apiBaseUrl)
  const [currencyDraft, setCurrencyDraft] = useState(settings.defaultCurrency ?? "")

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

  // Keep form synced whenever AI updates profile or default currency directly!
  useEffect(() => {
    setApiKeyDraft(settings.apiKey)
    setModelDraft(settings.model)
    setBaseUrlDraft(settings.apiBaseUrl)
    setCurrencyDraft(settings.defaultCurrency ?? "")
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
  }, [engine, settings])

  const notify = (ok: boolean, text: string) => {
    setFeedback({ ok, text })
    setTimeout(() => setFeedback(null), 5000)
  }

  const handleSaveApiSettings = (e: React.FormEvent) => {
    e.preventDefault()
    try {
      const normalizedCur = currencyDraft.trim() ? normalizeCurrencyCode(currencyDraft) : null
      updateSettings({
        apiKey: apiKeyDraft.trim(),
        model: modelDraft.trim() || DEFAULT_MODEL_ID,
        apiBaseUrl: baseUrlDraft.trim() || DEFAULT_API_BASE_URL,
        defaultCurrency: normalizedCur,
      })
      notify(true, "API & currency settings saved on this device.")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "Invalid settings value.")
    }
  }

  const handleTestConnection = async () => {
    setTestingConn(true)
    setConnResult(null)
    // Save key first if typed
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

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault()
    try {
      const nextGender: GenderOption =
        genderDraft === "Male" || genderDraft === "Female" ? genderDraft : null
      const dobChanged = (dobDraft || null) !== settings.profile.dateOfBirth
      updateSettings({
        profile: {
          fullName: fullNameDraft.trim() || null,
          gender: nextGender,
          dateOfBirth: dobDraft.trim() || null,
          dobIsEstimated: dobChanged ? false : settings.profile.dobIsEstimated,
        },
      })
      notify(true, "Local profile saved. Trace will use it dynamically in chat.")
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
      notify(true, "Exported full JSON backup (API key excluded for safety).")
    } catch (err) {
      notify(false, err instanceof Error ? err.message : "JSON export failed.")
    }
  }

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return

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
    <div className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-8 py-6 space-y-8 pb-16">
      <div className="space-y-1 border-b border-neutral-200 pb-4">
        <p className="font-departure text-[11px] uppercase tracking-[0.14em] text-[#0052ff]">
          STRICTLY ON-DEVICE · ZERO SERVER STORAGE
        </p>
        <h1 className="font-display text-2xl sm:text-3xl font-black tracking-tight text-neutral-950">
          Settings &amp; Local Data
        </h1>
      </div>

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
      {/* 1. DEEPSEEK API & DEFAULT CURRENCY                                */}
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
              value={currencyDraft}
              onChange={(e) => setCurrencyDraft(e.target.value.toUpperCase())}
              placeholder="Not set (AI will ask)"
              className="h-10 w-48 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] font-departure text-sm uppercase outline-none"
            />
            {CURRENCY_PRESETS.map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setCurrencyDraft(code)}
                className={`h-10 px-2.5 border font-departure text-xs cursor-pointer transition-colors ${
                  currencyDraft === code
                    ? "bg-[#0052ff] border-[#0038b8] text-white"
                    : "bg-white border-neutral-300 text-neutral-700 hover:border-neutral-950"
                }`}
              >
                {code}
              </button>
            ))}
            {currencyDraft && (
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
      {/* 2. OPTIONAL USER PROFILE (AUTO-SYNCED WITH AI)                    */}
      {/* ================================================================= */}
      <form onSubmit={handleSaveProfile} className="border-t-2 border-neutral-950 pt-5 space-y-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <User className="w-4 h-4 text-[#0052ff]" />
            <h2 className="font-departure text-xs uppercase tracking-widest text-neutral-700">
              USER PROFILE (OPTIONAL · AI SYNCED)
            </h2>
          </div>
          <p className="text-xs text-neutral-500">
            All fields are optional and stored strictly on this device. When filled, Trace includes them in dynamic context—and if you mention your name, gender, age, or birthday in chat, Trace updates these fields automatically.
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
              value={fullNameDraft}
              onChange={(e) => setFullNameDraft(e.target.value)}
              placeholder="Optional"
              className="w-full h-11 px-3.5 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm outline-none"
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
              value={genderDraft}
              onChange={(e) => setGenderDraft(e.target.value)}
              className="w-full h-11 px-3.5 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm outline-none"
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
              {settings.profile.dobIsEstimated && settings.profile.dateOfBirth && (
                <span className="font-departure text-[9px] uppercase px-1.5 py-0.5 bg-neutral-100 border border-neutral-200 text-neutral-600">
                  EST. FROM AGE
                </span>
              )}
            </div>
            <input
              id="profile-dob"
              type="date"
              dir="ltr"
              value={dobDraft}
              onChange={(e) => setDobDraft(e.target.value)}
              className="w-full h-11 px-3.5 bg-white border border-neutral-300 focus:border-[#0052ff] font-departure text-sm outline-none"
            />
          </div>
        </div>

        <div>
          <GlyphButton type="submit" variant="standard" className="h-10 px-6 text-xs">
            SAVE PROFILE
          </GlyphButton>
        </div>
      </form>

      {/* ================================================================= */}
      {/* 3. BACKUP, RESTORE & STORAGE SAFETY                               */}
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
            <dt className="font-departure text-[10px] uppercase text-neutral-500">SQLITE SIZE</dt>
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
            <dt className="font-departure text-[10px] uppercase text-neutral-500">BROWSER USAGE</dt>
            <dd className="font-departure text-sm font-bold text-neutral-950 mt-0.5">
              {formatBytes(storageStats.usageBytes)}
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
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 h-10 px-4 border border-neutral-950 bg-white hover:bg-neutral-950 hover:text-white font-departure text-xs uppercase tracking-wider transition-colors cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>IMPORT BACKUP</span>
          </button>
        </div>

        {/* Danger Zone */}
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
                <span className="font-departure text-red-700">WIPE LOCAL SQLITE DB?</span>
                <button
                  type="button"
                  onClick={async () => {
                    await engine.factoryResetDatabase()
                    await onDatabaseRestored()
                    setConfirmResetDb(false)
                    notify(true, "Local database reset to clean initial schema.")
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
      </section>
    </div>
  )
}

export default SettingsView

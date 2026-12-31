import { useCallback, useEffect, useRef, useState } from "react"
import { motion } from "motion/react"
import {
  Cloud,
  CloudOff,
  Database,
  Loader2,
  Lock,
  MessageSquare,
  RefreshCw,
  Settings,
  ShieldCheck,
  WifiOff,
} from "lucide-react"
import { dbEngine, type CloudSyncStatusInfo } from "@/db/sqliteEngine"
import { loadSettings, subscribeSettings } from "@/lib/storage"
import type {
  AccountRow,
  AppSettings,
  AuditLogRow,
  ChatMessage,
  TableSchemaInfo,
  TransactionRow,
} from "@/types"
import TraceLogo from "@/components/TraceLogo"
import TopoBackground from "@/components/TopoBackground"
import ChatView from "@/components/ChatView"
import DatabaseView from "@/components/DatabaseView"
import SettingsView from "@/components/SettingsView"

type ActiveView = "chat" | "database" | "settings"

export default function App() {
  const [activeView, setActiveView] = useState<ActiveView>("chat")
  const [ready, setReady] = useState(false)
  const [bootError, setBootError] = useState<string | null>(null)
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true
  )

  const [settings, setSettings] = useState<AppSettings>(() => loadSettings())
  const [cloudStatus, setCloudStatus] = useState<CloudSyncStatusInfo>(() =>
    dbEngine.getCloudSyncStatus()
  )
  const [accounts, setAccounts] = useState<AccountRow[]>([])
  const [transactions, setTransactions] = useState<TransactionRow[]>([])
  const [schema, setSchema] = useState<TableSchemaInfo[]>([])
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([])
  const [balancesByCurrency, setBalancesByCurrency] = useState<
    Array<{ currency: string; total: number; accountCount: number }>
  >([])
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const isStreamingRef = useRef(false)

  const syncLedgerState = useCallback(() => {
    try {
      setAccounts(dbEngine.listAccounts(false))
      setTransactions(dbEngine.listTransactions({ limit: 300 }))
      setSchema(dbEngine.getSchemaInfo())
      setAuditLogs(dbEngine.listAuditLogs(150))
      setBalancesByCurrency(dbEngine.getBalancesByCurrency())
      setCloudStatus(dbEngine.getCloudSyncStatus())
    } catch {
      // ignore before boot
    }
  }, [])

  const runCloudSync = useCallback(
    async (mode: "auto" | "pull" | "push" = "auto") => {
      if (!dbEngine.isCloudEnabled()) return
      if (mode === "auto" && isStreamingRef.current) return
      try {
        const res = await dbEngine.syncWithCloud(mode)
        syncLedgerState()
        if (res.action === "pulled" && !isStreamingRef.current) {
          const reloaded = await dbEngine.getPersistence().loadChatMessages()
          setMessages(reloaded)
          setSettings(loadSettings())
        }
      } catch {
        setCloudStatus(dbEngine.getCloudSyncStatus())
      }
    },
    [syncLedgerState]
  )

  useEffect(() => {
    const unsubSettings = subscribeSettings((next) => {
      setSettings(next)
      dbEngine.refreshCloudStateForNetwork()
    })
    const unsubDb = dbEngine.subscribe(syncLedgerState)

    const onOnline = () => {
      setIsOnline(true)
      dbEngine.refreshCloudStateForNetwork()
      void runCloudSync("auto")
    }
    const onOffline = () => {
      setIsOnline(false)
      dbEngine.refreshCloudStateForNetwork()
    }
    const onVisibility = () => {
      if (document.visibilityState === "visible" && navigator.onLine && dbEngine.isCloudEnabled()) {
        void runCloudSync("auto")
      }
    }

    window.addEventListener("online", onOnline)
    window.addEventListener("offline", onOffline)
    document.addEventListener("visibilitychange", onVisibility)

    void (async () => {
      try {
        await dbEngine.init()
        syncLedgerState()
        const savedChat = await dbEngine.getPersistence().loadChatMessages()
        setMessages(savedChat)
        setReady(true)

        if (dbEngine.isCloudEnabled() && dbEngine.isOnline()) {
          await runCloudSync("auto")
        }
      } catch (err) {
        setBootError(err instanceof Error ? err.message : "Failed to initialize local SQLite.")
      }
    })()

    return () => {
      unsubSettings()
      unsubDb()
      window.removeEventListener("online", onOnline)
      window.removeEventListener("offline", onOffline)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [syncLedgerState, runCloudSync])

  const handleMessagesChange = useCallback(
    (next: ChatMessage[], options?: { skipCloudSync?: boolean }) => {
      setMessages(next)
      void (async () => {
        await dbEngine.getPersistence().saveChatMessages(next)
        if (!options?.skipCloudSync && dbEngine.isCloudEnabled() && dbEngine.isOnline()) {
          await dbEngine.syncChatMessagesToCloud(next)
        }
      })()
    },
    []
  )

  const handleStreamingChange = useCallback((streaming: boolean) => {
    isStreamingRef.current = streaming
  }, [])

  const handleClearChat = useCallback(async () => {
    dbEngine.assertWritable()
    setMessages([])
    await dbEngine.getPersistence().clearChatMessages()
    if (dbEngine.isCloudEnabled() && dbEngine.isOnline()) {
      await dbEngine.syncChatMessagesToCloud([])
    }
  }, [])

  const handleDatabaseRestored = useCallback(async () => {
    syncLedgerState()
    const reloadedChat = await dbEngine.getPersistence().loadChatMessages()
    setMessages(reloadedChat)
    setSettings(loadSettings())
  }, [syncLedgerState])

  const readOnlyOffline = cloudStatus.readOnlyOffline

  return (
    <div className="min-h-[100dvh] w-full bg-white text-neutral-950 flex flex-col relative">
      <TopoBackground />

      {/* Sticky Swiss-Architectural Header */}
      <header className="sticky top-0 z-40 w-full bg-white/95 backdrop-blur-md border-b border-neutral-200 safe-pt">
        <div className="max-w-5xl mx-auto px-4 sm:px-8 h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-3">
          <button
            type="button"
            onClick={() => setActiveView("chat")}
            className="focus:outline-none cursor-pointer shrink-0"
            aria-label="Trace Home"
          >
            <TraceLogo compact={false} />
          </button>

          {/* Segmented Navigation Switcher */}
          <nav
            aria-label="Main navigation"
            className="relative inline-flex items-center bg-neutral-100 p-1 border border-neutral-200 select-none"
          >
            {(
              [
                { id: "chat", label: "CHAT", short: "CHAT", icon: MessageSquare },
                { id: "database", label: "DATABASE", short: "DB", icon: Database },
                { id: "settings", label: "SETTINGS", short: "SET", icon: Settings },
              ] as const
            ).map((item) => {
              const Icon = item.icon
              const isSelected = activeView === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveView(item.id)}
                  className={`relative inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-1.5 font-departure text-[10px] sm:text-[11px] uppercase tracking-wider z-10 cursor-pointer transition-colors ${
                    isSelected ? "text-white font-bold" : "text-neutral-600 hover:text-neutral-950"
                  }`}
                >
                  {isSelected && (
                    <motion.div
                      layoutId="tracePrimaryNav"
                      className="absolute inset-0 bg-[#0052ff] z-[-1]"
                      transition={{ type: "spring", stiffness: 500, damping: 35 }}
                    />
                  )}
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline">{item.label}</span>
                  <span className="sm:hidden">{item.short}</span>
                </button>
              )
            })}
          </nav>

          {/* Live Local / Cloud Sync Status Indicator */}
          <div className="hidden md:flex items-center gap-2 font-departure text-[10px] uppercase tracking-wider">
            {cloudStatus.enabled ? (
              cloudStatus.state === "offline_readonly" ? (
                <span className="inline-flex items-center gap-1.5 px-2 py-1 border border-amber-500/60 bg-amber-50 text-amber-800">
                  <Lock className="w-3 h-3" />
                  <span>OFFLINE · READ-ONLY</span>
                </span>
              ) : cloudStatus.state === "syncing" ? (
                <span className="inline-flex items-center gap-1.5 text-[#0052ff]">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>SYNCING...</span>
                </span>
              ) : cloudStatus.state === "error" ? (
                <button
                  type="button"
                  onClick={() => setActiveView("settings")}
                  title={cloudStatus.error ?? "Cloud sync error — click to inspect Settings"}
                  className="inline-flex items-center gap-1.5 px-2 py-1 border border-red-400 bg-red-50 text-red-700 cursor-pointer"
                >
                  <CloudOff className="w-3 h-3" />
                  <span>SYNC ERROR</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void runCloudSync("auto")}
                  title={
                    cloudStatus.encrypted
                      ? "End-to-End Encrypted (AES-256-GCM) with Turso — click to sync"
                      : "Cloud synced with Turso — click to check for updates"
                  }
                  className="inline-flex items-center gap-1.5 text-neutral-600 hover:text-[#0052ff] transition-colors cursor-pointer"
                >
                  {cloudStatus.encrypted ? (
                    <ShieldCheck className="w-3.5 h-3.5 text-[#16a34a]" />
                  ) : (
                    <Cloud className="w-3.5 h-3.5 text-[#16a34a]" />
                  )}
                  <span>{cloudStatus.encrypted ? "E2EE SYNCED" : "TURSO SYNCED"}</span>
                  <RefreshCw className="w-3 h-3 text-neutral-400" />
                </button>
              )
            ) : !isOnline ? (
              <span className="inline-flex items-center gap-1.5 text-amber-700">
                <WifiOff className="w-3.5 h-3.5" />
                <span>OFFLINE</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-neutral-500">
                <span className="w-2 h-2 bg-[#16a34a] inline-block" aria-hidden="true" />
                <span>LOCAL DB</span>
              </span>
            )}
          </div>
        </div>

        {/* Mobile-visible slim offline read-only banner right under header */}
        {readOnlyOffline && (
          <div className="md:hidden border-t border-amber-300 bg-amber-50 px-4 py-1.5 flex items-center justify-center gap-1.5 font-departure text-[10px] uppercase tracking-wider text-amber-800">
            <Lock className="w-3 h-3 shrink-0" />
            <span>OFFLINE · READ-ONLY CACHE</span>
          </div>
        )}
      </header>

      {/* Main Content Area */}
      <main className="relative z-10 flex-1 flex flex-col min-h-0">
        {bootError ? (
          <div className="max-w-xl mx-auto my-16 px-6 space-y-3 border-s-2 border-red-600">
            <p className="font-departure text-xs uppercase text-red-600">SQLITE INITIALIZATION ERROR</p>
            <p className="text-sm text-neutral-700">{bootError}</p>
          </div>
        ) : !ready ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 py-20">
            <Loader2 className="w-5 h-5 text-[#0052ff] animate-spin" />
            <p className="font-departure text-xs uppercase tracking-widest text-neutral-500">
              MOUNTING LOCAL SQLITE ENGINE...
            </p>
          </div>
        ) : activeView === "chat" ? (
          <ChatView
            engine={dbEngine}
            settings={settings}
            accounts={accounts}
            balancesByCurrency={balancesByCurrency}
            messages={messages}
            readOnlyOffline={readOnlyOffline}
            onMessagesChange={handleMessagesChange}
            onStreamingChange={handleStreamingChange}
            onOpenSettings={() => setActiveView("settings")}
            onOpenDatabase={() => setActiveView("database")}
          />
        ) : activeView === "database" ? (
          <DatabaseView
            engine={dbEngine}
            settings={settings}
            accounts={accounts}
            transactions={transactions}
            schema={schema}
            auditLogs={auditLogs}
            readOnlyOffline={readOnlyOffline}
            cloudStatus={cloudStatus}
            onRefresh={syncLedgerState}
            onSyncNow={() => runCloudSync("auto")}
          />
        ) : (
          <SettingsView
            engine={dbEngine}
            settings={settings}
            cloudStatus={cloudStatus}
            readOnlyOffline={readOnlyOffline}
            onClearChat={handleClearChat}
            onDatabaseRestored={handleDatabaseRestored}
          />
        )}
      </main>
    </div>
  )
}

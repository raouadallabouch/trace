import { useCallback, useEffect, useState } from "react"
import { motion } from "motion/react"
import { Database, Loader2, MessageSquare, Settings, WifiOff } from "lucide-react"
import { dbEngine } from "@/db/sqliteEngine"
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
  const [accounts, setAccounts] = useState<AccountRow[]>([])
  const [transactions, setTransactions] = useState<TransactionRow[]>([])
  const [schema, setSchema] = useState<TableSchemaInfo[]>([])
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([])
  const [balancesByCurrency, setBalancesByCurrency] = useState<
    Array<{ currency: string; total: number; accountCount: number }>
  >([])
  const [messages, setMessages] = useState<ChatMessage[]>([])

  const syncLedgerState = useCallback(() => {
    try {
      setAccounts(dbEngine.listAccounts(false))
      setTransactions(dbEngine.listTransactions({ limit: 300 }))
      setSchema(dbEngine.getSchemaInfo())
      setAuditLogs(dbEngine.listAuditLogs(150))
      setBalancesByCurrency(dbEngine.getBalancesByCurrency())
    } catch {
      // ignore before boot
    }
  }, [])

  useEffect(() => {
    const unsubSettings = subscribeSettings(setSettings)
    const unsubDb = dbEngine.subscribe(syncLedgerState)

    const onOnline = () => setIsOnline(true)
    const onOffline = () => setIsOnline(false)
    window.addEventListener("online", onOnline)
    window.addEventListener("offline", onOffline)

    void (async () => {
      try {
        await dbEngine.init()
        syncLedgerState()
        const savedChat = await dbEngine.getPersistence().loadChatMessages()
        setMessages(savedChat)
        setReady(true)
      } catch (err) {
        setBootError(err instanceof Error ? err.message : "Failed to initialize local SQLite.")
      }
    })()

    return () => {
      unsubSettings()
      unsubDb()
      window.removeEventListener("online", onOnline)
      window.removeEventListener("offline", onOffline)
    }
  }, [syncLedgerState])

  const handleMessagesChange = useCallback((next: ChatMessage[]) => {
    setMessages(next)
    void dbEngine.getPersistence().saveChatMessages(next)
  }, [])

  const handleClearChat = useCallback(async () => {
    setMessages([])
    await dbEngine.getPersistence().clearChatMessages()
  }, [])

  const handleDatabaseRestored = useCallback(async () => {
    syncLedgerState()
    const reloadedChat = await dbEngine.getPersistence().loadChatMessages()
    setMessages(reloadedChat)
    setSettings(loadSettings())
  }, [syncLedgerState])

  return (
    <div className="min-h-[100dvh] w-full bg-white text-neutral-950 flex flex-col relative">
      <TopoBackground />

      {/* Sticky Swiss-Architectural Header */}
      <header className="sticky top-0 z-40 w-full bg-white/95 backdrop-blur-md border-b border-neutral-200 safe-pt">
        <div className="max-w-5xl mx-auto px-4 sm:px-8 h-14 sm:h-16 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setActiveView("chat")}
            className="focus:outline-none cursor-pointer"
            aria-label="Trace Home"
          >
            <TraceLogo compact={false} />
          </button>

          {/* Segmented Navigation Switcher (Desktop & Mobile unified, freeing bottom viewport for Chat composer) */}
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

          {/* Live Local DB Status Indicator (Desktop) */}
          <div className="hidden md:flex items-center gap-2 font-departure text-[10px] uppercase tracking-wider text-neutral-500">
            {!isOnline ? (
              <span className="inline-flex items-center gap-1.5 text-amber-700">
                <WifiOff className="w-3.5 h-3.5" />
                <span>OFFLINE</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 bg-[#16a34a] inline-block" aria-hidden="true" />
                <span>LOCAL DB</span>
              </span>
            )}
          </div>
        </div>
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
            onMessagesChange={handleMessagesChange}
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
            onRefresh={syncLedgerState}
          />
        ) : (
          <SettingsView
            engine={dbEngine}
            settings={settings}
            onClearChat={handleClearChat}
            onDatabaseRestored={handleDatabaseRestored}
          />
        )}
      </main>
    </div>
  )
}

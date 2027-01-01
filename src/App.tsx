import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Loader2 } from "lucide-react"
import { dbEngine, type CloudSyncStatusInfo } from "@/db/sqliteEngine"
import { getMessageChannelId, TRACE_CHANNELS } from "@/ai/channels"
import { loadSettings, subscribeSettings } from "@/lib/storage"
import type {
  AccountRow,
  AppSettings,
  AuditLogRow,
  ChatChannelId,
  ChatMessage,
  DebtRow,
  TableSchemaInfo,
  TransactionRow,
} from "@/types"
import ChannelSidebar, {
  WhatsAppTabBar,
  type WorkspaceView,
} from "@/components/ChannelSidebar"
import ChatView from "@/components/ChatView"
import CalculatorView from "@/components/CalculatorView"
import DatabaseView from "@/components/DatabaseView"
import SettingsView from "@/components/SettingsView"

export default function App() {
  const [activeView, setActiveView] = useState<WorkspaceView>("chat")
  const [activeChannel, setActiveChannel] = useState<ChatChannelId>("accountant")
  // Mobile opens straight inside Accountant; tapping `< Chats` opens Chats List + Bottom Tab Bar
  const [mobileShowList, setMobileShowList] = useState(false)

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
  const [debts, setDebts] = useState<DebtRow[]>([])
  const [schema, setSchema] = useState<TableSchemaInfo[]>([])
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([])
  const [balancesByCurrency, setBalancesByCurrency] = useState<
    Array<{ currency: string; total: number; accountCount: number }>
  >([])
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const messagesRef = useRef<ChatMessage[]>([])
  const [streamingChannels, setStreamingChannels] = useState<Set<ChatChannelId>>(() => new Set())
  const streamingCountRef = useRef(0)

  const updateAllMessagesState = useCallback((next: ChatMessage[]) => {
    messagesRef.current = next
    setMessages(next)
  }, [])

  const syncLedgerState = useCallback(() => {
    try {
      setAccounts(dbEngine.listAccounts(false))
      setTransactions(dbEngine.listTransactions({ limit: 300 }))
      setDebts(dbEngine.listDebts())
      setSchema(dbEngine.getSchemaInfo())
      setAuditLogs(dbEngine.listAuditLogs(150))
      setBalancesByCurrency(dbEngine.getBalancesByCurrency())
      setCloudStatus(dbEngine.getCloudSyncStatus())
    } catch {
      // ignore before boot
    }
  }, [])

  const reloadMessagesAndSettings = useCallback(async () => {
    syncLedgerState()
    const reloaded = await dbEngine.getPersistence().loadChatMessages()
    updateAllMessagesState(reloaded)
    setSettings(loadSettings())
  }, [syncLedgerState, updateAllMessagesState])

  const runCloudSync = useCallback(
    async (mode: "auto" | "pull" | "push" = "auto") => {
      if (!dbEngine.isCloudEnabled()) return
      if (mode === "auto" && streamingCountRef.current > 0) return
      try {
        const res = await dbEngine.syncWithCloud(mode)
        syncLedgerState()
        if (res.action === "pulled" && streamingCountRef.current === 0) {
          const reloaded = await dbEngine.getPersistence().loadChatMessages()
          updateAllMessagesState(reloaded)
          setSettings(loadSettings())
        }
      } catch {
        setCloudStatus(dbEngine.getCloudSyncStatus())
      }
    },
    [syncLedgerState, updateAllMessagesState]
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
        updateAllMessagesState(savedChat)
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
  }, [syncLedgerState, runCloudSync, updateAllMessagesState])

  const handleChannelMessagesChange = useCallback(
    (
      channelId: ChatChannelId,
      nextChannelMessages: ChatMessage[],
      options?: { skipCloudSync?: boolean; localOnly?: boolean }
    ) => {
      const others = messagesRef.current.filter((m) => getMessageChannelId(m) !== channelId)
      const merged = [...others, ...nextChannelMessages].sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt)
      )
      updateAllMessagesState(merged)

      if (options?.localOnly) return

      void (async () => {
        await dbEngine.getPersistence().saveChatMessages(merged)
        if (!options?.skipCloudSync && dbEngine.isCloudEnabled() && dbEngine.isOnline()) {
          await dbEngine.syncChatMessagesToCloud(merged)
        }
      })()
    },
    [updateAllMessagesState]
  )

  const handleAppendCalculatorEntries = useCallback(
    (entries: ChatMessage[], options?: { localOnly?: boolean }) => {
      const currentCalc = messagesRef.current.filter(
        (m) => getMessageChannelId(m) === "calculator"
      )
      handleChannelMessagesChange("calculator", [...currentCalc, ...entries], {
        localOnly: options?.localOnly,
      })
    },
    [handleChannelMessagesChange]
  )

  const handleStreamingChange = useCallback((channelId: ChatChannelId, streaming: boolean) => {
    setStreamingChannels((prev) => {
      const next = new Set(prev)
      if (streaming) next.add(channelId)
      else next.delete(channelId)
      streamingCountRef.current = next.size
      return next
    })
  }, [])

  const handleClearChat = useCallback(async () => {
    dbEngine.assertWritable()
    updateAllMessagesState([])
    await dbEngine.getPersistence().clearChatMessages()
    if (dbEngine.isCloudEnabled() && dbEngine.isOnline()) {
      await dbEngine.syncChatMessagesToCloud([])
    }
  }, [updateAllMessagesState])

  const handleDatabaseRestored = useCallback(async () => {
    await reloadMessagesAndSettings()
  }, [reloadMessagesAndSettings])

  const handleSelectChannel = useCallback((channelId: ChatChannelId) => {
    setActiveChannel(channelId)
    setActiveView("chat")
    setMobileShowList(false)
  }, [])

  const handleSelectWorkspaceView = useCallback((view: WorkspaceView) => {
    setActiveView(view)
    if (view === "chat") {
      setMobileShowList(true)
    }
  }, [])

  const messagesByChannel = useMemo(() => {
    const map: Record<ChatChannelId, ChatMessage[]> = {
      accountant: [],
      calculator: [],
      analyst: [],
      advisor: [],
    }
    for (const msg of messages) {
      map[getMessageChannelId(msg)].push(msg)
    }
    return map
  }, [messages])

  const openDebtsCount = useMemo(
    () => debts.filter((d) => d.status === "open").length,
    [debts]
  )

  const readOnlyOffline = cloudStatus.readOnlyOffline
  const missingApiKey = !settings.apiKey.trim()
  // On mobile, show the WhatsApp bottom tab bar on Chats List, Database, and Settings (hide inside active chat)
  const showMobileTabBar = activeView !== "chat" || mobileShowList

  // Keep meta[name="theme-color"] and html/body background strictly synced to solid #f4f2fa
  useEffect(() => {
    const solidBg = "#f4f2fa"
    document.documentElement.style.backgroundColor = solidBg
    document.body.style.backgroundColor = solidBg
    const meta = document.getElementById("metaThemeColor")
    if (meta) meta.setAttribute("content", solidBg)
  }, [])

  return (
    <div className="min-h-[100dvh] md:h-[100dvh] w-full bg-[#f4f2fa] text-[#333034] flex flex-col md:overflow-hidden">
      <main className="flex-1 flex min-h-0 w-full md:overflow-hidden">
        {bootError ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="max-w-md w-full p-5 rounded-[12px] bg-white border border-[#e7e4e8] space-y-2">
              <p className="text-[14px] font-semibold text-[#f12634]">
                Local Database Initialization Error
              </p>
              <p className="text-[14px] text-[#333034]">{bootError}</p>
            </div>
          </div>
        ) : !ready ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 bg-white">
            <Loader2 className="w-6 h-6 text-[#0e7ef8] animate-spin" />
            <p className="text-[14px] text-[#838189]">Opening Trace...</p>
          </div>
        ) : (
          <>
            {/* Desktop Left Sidebar (WhatsApp Desktop split view with bottom tab bar) */}
            <ChannelSidebar
              mode="desktop-sidebar"
              activeView={activeView}
              activeChannel={activeChannel}
              messages={messages}
              streamingChannels={streamingChannels}
              balancesByCurrency={balancesByCurrency}
              openDebtsCount={openDebtsCount}
              missingApiKey={missingApiKey}
              isOnline={isOnline}
              cloudStatus={cloudStatus}
              onSelectChannel={handleSelectChannel}
              onSelectWorkspaceView={handleSelectWorkspaceView}
              onSyncNow={() => void runCloudSync("auto")}
            />

            {/* Main Right Pane (Full-screen on Mobile, Right column on Desktop) */}
            <div className="flex-1 min-w-0 flex flex-col min-h-0 bg-white">
              {/* Mobile-Only Fixed-Order Chats List (shown when user taps `< Chats` or Chats tab) */}
              {activeView === "chat" && mobileShowList && (
                <div className="md:hidden flex-1 flex flex-col min-h-0">
                  <ChannelSidebar
                    mode="mobile-list"
                    activeView={activeView}
                    activeChannel={activeChannel}
                    messages={messages}
                    streamingChannels={streamingChannels}
                    balancesByCurrency={balancesByCurrency}
                    openDebtsCount={openDebtsCount}
                    missingApiKey={missingApiKey}
                    isOnline={isOnline}
                    cloudStatus={cloudStatus}
                    onSelectChannel={handleSelectChannel}
                    onSelectWorkspaceView={handleSelectWorkspaceView}
                    onSyncNow={() => void runCloudSync("auto")}
                  />
                </div>
              )}

              {/* Persistent Mounted Channels so switching never aborts an active AI reply */}
              {TRACE_CHANNELS.map((channel) => {
                const isSelectedChannel = activeView === "chat" && activeChannel === channel.id
                const channelVisibilityClass = !isSelectedChannel
                  ? "hidden"
                  : mobileShowList
                    ? "hidden md:flex md:flex-col flex-1 min-h-0"
                    : "flex flex-col flex-1 min-h-0"

                if (channel.kind === "calculator") {
                  return (
                    <div key={channel.id} className={channelVisibilityClass}>
                      <CalculatorView
                        settings={settings}
                        accounts={accounts}
                        balancesByCurrency={balancesByCurrency}
                        messages={messagesByChannel.calculator}
                        readOnlyOffline={readOnlyOffline}
                        onAppendEntries={handleAppendCalculatorEntries}
                        onClearChannel={() => handleChannelMessagesChange("calculator", [])}
                        onMobileBack={() => setMobileShowList(true)}
                      />
                    </div>
                  )
                }

                return (
                  <div key={channel.id} className={channelVisibilityClass}>
                    <ChatView
                      channel={channel}
                      isVisible={isSelectedChannel}
                      engine={dbEngine}
                      settings={settings}
                      accounts={accounts}
                      balancesByCurrency={balancesByCurrency}
                      cloudStatus={cloudStatus}
                      messages={messagesByChannel[channel.id]}
                      readOnlyOffline={readOnlyOffline}
                      onChannelMessagesChange={handleChannelMessagesChange}
                      onCloudPulled={reloadMessagesAndSettings}
                      onStreamingChange={handleStreamingChange}
                      onOpenSettings={() => setActiveView("settings")}
                      onOpenDatabase={() => setActiveView("database")}
                      onMobileBack={() => setMobileShowList(true)}
                    />
                  </div>
                )
              })}

              {/* Database View */}
              {activeView === "database" && (
                <div className="flex-1 md:overflow-y-auto min-h-0 bg-[#f4f2fa]">
                  <DatabaseView
                    engine={dbEngine}
                    settings={settings}
                    accounts={accounts}
                    transactions={transactions}
                    debts={debts}
                    schema={schema}
                    auditLogs={auditLogs}
                    readOnlyOffline={readOnlyOffline}
                    cloudStatus={cloudStatus}
                    onRefresh={syncLedgerState}
                    onSyncNow={() => runCloudSync("auto")}
                  />
                </div>
              )}

              {/* Settings View */}
              {activeView === "settings" && (
                <div className="flex-1 md:overflow-y-auto min-h-0 bg-[#f4f2fa]">
                  <SettingsView
                    engine={dbEngine}
                    settings={settings}
                    cloudStatus={cloudStatus}
                    readOnlyOffline={readOnlyOffline}
                    onClearChat={handleClearChat}
                    onDatabaseRestored={handleDatabaseRestored}
                  />
                </div>
              )}

              {/* Mobile-Only WhatsApp iOS Bottom Tab Bar (Chats | Database | Settings) */}
              {showMobileTabBar && (
                <WhatsAppTabBar
                  activeView={activeView}
                  openDebtsCount={openDebtsCount}
                  missingApiKey={missingApiKey}
                  onSelectView={handleSelectWorkspaceView}
                  className="md:hidden fixed bottom-0 left-0 right-0 z-40"
                />
              )}
            </div>
          </>
        )}
      </main>
    </div>
  )
}

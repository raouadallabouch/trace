import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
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

const TAB_ORDER: readonly WorkspaceView[] = ["chat", "database", "settings"]
const IOS_SPRING_CURVE = "cubic-bezier(0.32, 0.72, 0, 1)"

interface ChatOverlayState {
  phase: "dragging" | "animating"
  x: number
  closing: boolean
}

interface TabSlideState {
  phase: "dragging" | "animating"
  from: WorkspaceView
  to: WorkspaceView | null
  x: number
  /** +1 when target tab is to the right (e.g. Chats -> Database), -1 when target tab is to the left */
  dir: 1 | -1
}

function getViewportWidth(): number {
  return typeof window !== "undefined" && window.innerWidth > 0 ? window.innerWidth : 390
}

function isMobileViewport(): boolean {
  return typeof window !== "undefined" && window.innerWidth < 768
}

function isInsideNoSwipe(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return Boolean(target.closest('[data-no-swipe="true"]'))
}

export default function App() {
  const [activeView, setActiveView] = useState<WorkspaceView>("chat")
  const [activeChannel, setActiveChannel] = useState<ChatChannelId>("accountant")
  // Mobile opens straight inside Accountant; tapping `< Chats` or swiping right slides chat away to reveal Chats List + Bottom Tab Bar
  const [mobileShowList, setMobileShowList] = useState(false)
  const [settingsInSubPage, setSettingsInSubPage] = useState(false)

  // Real GPU translate3d gesture/animation states (zero transform when idle -> preserves iOS 26 no-blur fixed header!)
  const [chatOverlay, setChatOverlay] = useState<ChatOverlayState | null>(null)
  const [tabSlide, setTabSlide] = useState<TabSlideState | null>(null)

  const chatAnimTimerRef = useRef<number | null>(null)
  const tabAnimTimerRef = useRef<number | null>(null)

  const chatTouchRef = useRef<{
    startX: number
    startY: number
    lastX: number
    lastT: number
    vx: number
    locked: "none" | "horizontal" | "vertical"
  } | null>(null)

  const tabTouchRef = useRef<{
    startX: number
    startY: number
    lastX: number
    lastT: number
    vx: number
    from: WorkspaceView
    locked: "none" | "horizontal" | "vertical"
  } | null>(null)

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

  const clearChatTimer = useCallback(() => {
    if (chatAnimTimerRef.current !== null) {
      window.clearTimeout(chatAnimTimerRef.current)
      chatAnimTimerRef.current = null
    }
  }, [])

  const clearTabTimer = useCallback(() => {
    if (tabAnimTimerRef.current !== null) {
      window.clearTimeout(tabAnimTimerRef.current)
      tabAnimTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      clearChatTimer()
      clearTabTimer()
    }
  }, [clearChatTimer, clearTabTimer])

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

  // =========================================================================
  // 1. WhatsApp iOS Push / Pop Chat Navigation + Interactive Finger Swipe-Back
  // =========================================================================
  const handleSelectChannel = useCallback(
    (channelId: ChatChannelId) => {
      clearChatTimer()
      clearTabTimer()
      setTabSlide(null)
      setActiveChannel(channelId)
      setActiveView("chat")

      if (isMobileViewport() && mobileShowList) {
        const vw = getViewportWidth()
        setChatOverlay({ phase: "dragging", x: vw, closing: false })
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            setChatOverlay({ phase: "animating", x: 0, closing: false })
          })
        })
        chatAnimTimerRef.current = window.setTimeout(() => {
          setMobileShowList(false)
          setChatOverlay(null)
          chatAnimTimerRef.current = null
        }, 300)
      } else {
        setMobileShowList(false)
        setChatOverlay(null)
      }
    },
    [mobileShowList, clearChatTimer, clearTabTimer]
  )

  const handleMobileBackToChats = useCallback(() => {
    clearChatTimer()
    clearTabTimer()
    setTabSlide(null)
    if (!isMobileViewport()) {
      setMobileShowList(true)
      setChatOverlay(null)
      return
    }
    const vw = getViewportWidth()
    setChatOverlay({ phase: "dragging", x: 0, closing: true })
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setChatOverlay({ phase: "animating", x: vw, closing: true })
      })
    })
    chatAnimTimerRef.current = window.setTimeout(() => {
      setMobileShowList(true)
      setChatOverlay(null)
      chatAnimTimerRef.current = null
    }, 300)
  }, [clearChatTimer, clearTabTimer])

  const handleChatTouchStart = (e: React.TouchEvent) => {
    if (!isMobileViewport() || activeView !== "chat" || mobileShowList || e.touches.length !== 1) {
      return
    }
    if (isInsideNoSwipe(e.target)) return
    const t = e.touches[0]
    chatTouchRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      lastX: t.clientX,
      lastT: performance.now(),
      vx: 0,
      locked: "none",
    }
  }

  const handleChatTouchMove = (e: React.TouchEvent) => {
    const st = chatTouchRef.current
    if (!st || e.touches.length !== 1) return
    const t = e.touches[0]
    const dx = t.clientX - st.startX
    const dy = t.clientY - st.startY

    if (st.locked === "none") {
      if (dx > 10 && dx > Math.abs(dy) * 1.25) {
        st.locked = "horizontal"
        clearChatTimer()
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
      const clamped = Math.max(0, Math.min(getViewportWidth(), dx))
      setChatOverlay({ phase: "dragging", x: clamped, closing: false })
    }
  }

  const handleChatTouchEnd = () => {
    const st = chatTouchRef.current
    chatTouchRef.current = null
    if (!st || st.locked !== "horizontal" || !chatOverlay) return
    const vw = getViewportWidth()
    const shouldCollapse = chatOverlay.x > vw * 0.28 || st.vx > 0.35

    if (shouldCollapse) {
      setChatOverlay({ phase: "animating", x: vw, closing: true })
      chatAnimTimerRef.current = window.setTimeout(() => {
        setMobileShowList(true)
        setChatOverlay(null)
        chatAnimTimerRef.current = null
      }, 290)
    } else {
      setChatOverlay({ phase: "animating", x: 0, closing: false })
      chatAnimTimerRef.current = window.setTimeout(() => {
        setChatOverlay(null)
        chatAnimTimerRef.current = null
      }, 260)
    }
  }

  // =========================================================================
  // 2. Bottom Tab Bar Horizontal Slide + Interactive Finger Swipe (Chats <-> DB <-> Settings)
  // =========================================================================
  const handleSelectWorkspaceView = useCallback(
    (target: WorkspaceView) => {
      clearChatTimer()
      clearTabTimer()
      setChatOverlay(null)

      const isCurrentlyTopLevelTab = activeView !== "chat" || mobileShowList
      if (isMobileViewport() && isCurrentlyTopLevelTab && target !== activeView) {
        const fromIdx = TAB_ORDER.indexOf(activeView)
        const toIdx = TAB_ORDER.indexOf(target)
        const dir: 1 | -1 = toIdx > fromIdx ? 1 : -1
        const vw = getViewportWidth()

        setTabSlide({ phase: "dragging", from: activeView, to: target, x: 0, dir })
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            setTabSlide({ phase: "animating", from: activeView, to: target, x: -dir * vw, dir })
          })
        })
        tabAnimTimerRef.current = window.setTimeout(() => {
          setActiveView(target)
          if (target === "chat") setMobileShowList(true)
          setTabSlide(null)
          tabAnimTimerRef.current = null
        }, 280)
        return
      }

      setTabSlide(null)
      setActiveView(target)
      if (target === "chat") {
        setMobileShowList(true)
      }
    },
    [activeView, mobileShowList, clearChatTimer, clearTabTimer]
  )

  const canSwipeTabs =
    (activeView !== "chat" || mobileShowList) &&
    !(activeView === "settings" && settingsInSubPage) &&
    chatOverlay === null

  const handleTabAreaTouchStart = (e: React.TouchEvent) => {
    if (!isMobileViewport() || !canSwipeTabs || e.touches.length !== 1) return
    if (isInsideNoSwipe(e.target)) return
    const t = e.touches[0]
    tabTouchRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      lastX: t.clientX,
      lastT: performance.now(),
      vx: 0,
      from: activeView,
      locked: "none",
    }
  }

  const handleTabAreaTouchMove = (e: React.TouchEvent) => {
    const st = tabTouchRef.current
    if (!st || e.touches.length !== 1) return
    const t = e.touches[0]
    const dx = t.clientX - st.startX
    const dy = t.clientY - st.startY

    if (st.locked === "none") {
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        st.locked = "horizontal"
        clearTabTimer()
      } else if (Math.abs(dy) > 12) {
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

      const fromIdx = TAB_ORDER.indexOf(st.from)
      // Swiping left (dx < 0) goes to next tab (dir = +1); swiping right (dx > 0) goes to prev tab (dir = -1)
      const dir: 1 | -1 = dx < 0 ? 1 : -1
      const targetIdx = fromIdx + dir
      const to = targetIdx >= 0 && targetIdx < TAB_ORDER.length ? TAB_ORDER[targetIdx] : null

      // Gentle rubber-band resistance at edges (Chats left edge, Settings right edge)
      const effectiveX = to ? dx : dx * 0.22
      setTabSlide({ phase: "dragging", from: st.from, to, x: effectiveX, dir })
    }
  }

  const handleTabAreaTouchEnd = () => {
    const st = tabTouchRef.current
    tabTouchRef.current = null
    if (!st || st.locked !== "horizontal" || !tabSlide) return
    const vw = getViewportWidth()
    const shouldSwitch =
      tabSlide.to !== null &&
      (Math.abs(tabSlide.x) > vw * 0.22 ||
        (tabSlide.dir === 1 && st.vx < -0.35) ||
        (tabSlide.dir === -1 && st.vx > 0.35))

    if (shouldSwitch && tabSlide.to) {
      const target = tabSlide.to
      setTabSlide({
        phase: "animating",
        from: tabSlide.from,
        to: target,
        x: -tabSlide.dir * vw,
        dir: tabSlide.dir,
      })
      tabAnimTimerRef.current = window.setTimeout(() => {
        setActiveView(target)
        if (target === "chat") setMobileShowList(true)
        setTabSlide(null)
        tabAnimTimerRef.current = null
      }, 270)
    } else {
      setTabSlide({
        phase: "animating",
        from: tabSlide.from,
        to: tabSlide.to,
        x: 0,
        dir: tabSlide.dir,
      })
      tabAnimTimerRef.current = window.setTimeout(() => {
        setTabSlide(null)
        tabAnimTimerRef.current = null
      }, 240)
    }
  }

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
  const isChatOverlayActive = chatOverlay !== null
  const isTabSliding = tabSlide !== null

  // Highlight destination tab immediately during slide animation
  const tabBarActiveView: WorkspaceView =
    tabSlide && tabSlide.phase === "animating" && tabSlide.x !== 0 && tabSlide.to
      ? tabSlide.to
      : activeView

  const showMobileTabBar = activeView !== "chat" || mobileShowList || isChatOverlayActive || isTabSliding

  // Keep meta[name="theme-color"] and html/body background strictly synced to solid #f4f2fa
  useEffect(() => {
    const solidBg = "#f4f2fa"
    document.documentElement.style.backgroundColor = solidBg
    document.body.style.backgroundColor = solidBg
    const meta = document.getElementById("metaThemeColor")
    if (meta) meta.setAttribute("content", solidBg)
  }, [])

  // Compute real GPU translate3d styles for mobile chat swipe/push/pop
  const vw = getViewportWidth()
  const chatProgress = chatOverlay ? Math.min(1, Math.max(0, chatOverlay.x / vw)) : 0

  const mobileListStyle: React.CSSProperties | undefined = isChatOverlayActive
    ? {
        transform: `translate3d(${-26 * (1 - chatProgress)}%, 0, 0)`,
        transition:
          chatOverlay.phase === "animating" ? `transform 280ms ${IOS_SPRING_CURVE}` : "none",
      }
    : undefined

  const chatOverlayStyle: React.CSSProperties | undefined = isChatOverlayActive
    ? {
        transform: `translate3d(${chatOverlay.x}px, 0, 0)`,
        transition:
          chatOverlay.phase === "animating" ? `transform 280ms ${IOS_SPRING_CURVE}` : "none",
      }
    : undefined

  // Helper to get inline translate3d style for any top-level tab screen during horizontal tab drag/slide
  const getTabLayerProps = (
    tab: WorkspaceView
  ): { visible: boolean; className: string; style?: React.CSSProperties } => {
    if (!tabSlide) {
      const isCurrent = tab === "chat" ? activeView === "chat" && mobileShowList : activeView === tab
      return {
        visible: isCurrent,
        className:
          tab === "chat"
            ? "md:hidden flex-1 flex flex-col min-h-0"
            : "flex-1 md:overflow-y-auto min-h-0 bg-[#f4f2fa]",
      }
    }

    const isFrom = tabSlide.from === tab
    const isTo = tabSlide.to === tab
    if (!isFrom && !isTo) {
      return { visible: false, className: "hidden" }
    }

    const offsetPx = isFrom ? tabSlide.x : tabSlide.x + tabSlide.dir * vw
    return {
      visible: true,
      className:
        "fixed inset-0 z-30 md:static md:inset-auto md:z-auto flex flex-col overflow-hidden bg-[#f4f2fa]",
      style: {
        transform: `translate3d(${offsetPx}px, 0, 0)`,
        transition:
          tabSlide.phase === "animating" ? `transform 270ms ${IOS_SPRING_CURVE}` : "none",
      },
    }
  }

  const chatListTabLayer = getTabLayerProps("chat")
  const dbTabLayer = getTabLayerProps("database")
  const settingsTabLayer = getTabLayerProps("settings")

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
            <div
              className="flex-1 min-w-0 flex flex-col min-h-0 bg-white"
              onTouchStart={handleTabAreaTouchStart}
              onTouchMove={handleTabAreaTouchMove}
              onTouchEnd={handleTabAreaTouchEnd}
              onTouchCancel={handleTabAreaTouchEnd}
            >
              {/* Mobile-Only Fixed-Order Chats List (revealed behind sliding chat OR sliding between tabs) */}
              {(isChatOverlayActive || chatListTabLayer.visible) && (
                <div
                  className={
                    isChatOverlayActive
                      ? "md:hidden fixed inset-0 z-30 flex flex-col bg-white overflow-hidden"
                      : `md:hidden ${chatListTabLayer.className}`
                  }
                  style={isChatOverlayActive ? mobileListStyle : chatListTabLayer.style}
                >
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
                  {/* Subtle iOS parallax dim overlay fading out as chat glides right */}
                  {isChatOverlayActive && (
                    <div
                      className="pointer-events-none absolute inset-0 bg-black z-40"
                      style={{
                        opacity: 0.16 * (1 - chatProgress),
                        transition:
                          chatOverlay.phase === "animating"
                            ? `opacity 280ms ${IOS_SPRING_CURVE}`
                            : "none",
                      }}
                    />
                  )}
                  {isChatOverlayActive && (
                    <WhatsAppTabBar
                      activeView="chat"
                      openDebtsCount={openDebtsCount}
                      missingApiKey={missingApiKey}
                      onSelectView={handleSelectWorkspaceView}
                      className="fixed bottom-0 left-0 right-0 z-40"
                    />
                  )}
                </div>
              )}

              {/* Persistent Mounted Channels (with interactive finger-following swipe-right gesture on mobile) */}
              {TRACE_CHANNELS.map((channel) => {
                const isSelectedChannel = activeView === "chat" && activeChannel === channel.id
                const showInOverlay = isSelectedChannel && isChatOverlayActive
                const isHiddenOnMobile =
                  !isSelectedChannel || (mobileShowList && !isChatOverlayActive) || isTabSliding

                const wrapperClass = !isSelectedChannel
                  ? "hidden"
                  : showInOverlay
                    ? "fixed inset-0 z-50 md:static md:inset-auto md:z-auto flex flex-col flex-1 min-h-0 overflow-hidden bg-[#efeae2] shadow-[-10px_0_28px_rgba(0,0,0,0.18)]"
                    : isHiddenOnMobile
                      ? "hidden md:flex md:flex-col flex-1 min-h-0"
                      : "flex flex-col flex-1 min-h-0"

                if (channel.kind === "calculator") {
                  return (
                    <div
                      key={channel.id}
                      className={wrapperClass}
                      style={showInOverlay ? chatOverlayStyle : undefined}
                      onTouchStart={handleChatTouchStart}
                      onTouchMove={handleChatTouchMove}
                      onTouchEnd={handleChatTouchEnd}
                      onTouchCancel={handleChatTouchEnd}
                    >
                      <CalculatorView
                        settings={settings}
                        accounts={accounts}
                        balancesByCurrency={balancesByCurrency}
                        messages={messagesByChannel.calculator}
                        readOnlyOffline={readOnlyOffline}
                        onAppendEntries={handleAppendCalculatorEntries}
                        onClearChannel={() => handleChannelMessagesChange("calculator", [])}
                        onMobileBack={handleMobileBackToChats}
                      />
                    </div>
                  )
                }

                return (
                  <div
                    key={channel.id}
                    className={wrapperClass}
                    style={showInOverlay ? chatOverlayStyle : undefined}
                    onTouchStart={handleChatTouchStart}
                    onTouchMove={handleChatTouchMove}
                    onTouchEnd={handleChatTouchEnd}
                    onTouchCancel={handleChatTouchEnd}
                  >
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
                      onOpenSettings={() => handleSelectWorkspaceView("settings")}
                      onOpenDatabase={() => handleSelectWorkspaceView("database")}
                      onMobileBack={handleMobileBackToChats}
                    />
                  </div>
                )
              })}

              {/* Database View (participates in horizontal tab drag/slide on mobile) */}
              {dbTabLayer.visible && (
                <div className={dbTabLayer.className} style={dbTabLayer.style}>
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

              {/* Settings View (participates in horizontal tab drag/slide on mobile) */}
              {settingsTabLayer.visible && (
                <div className={settingsTabLayer.className} style={settingsTabLayer.style}>
                  <SettingsView
                    engine={dbEngine}
                    settings={settings}
                    cloudStatus={cloudStatus}
                    readOnlyOffline={readOnlyOffline}
                    onClearChat={handleClearChat}
                    onDatabaseRestored={handleDatabaseRestored}
                    onSubPageChange={setSettingsInSubPage}
                  />
                </div>
              )}

              {/* Mobile-Only WhatsApp iOS Bottom Tab Bar (stays rock-solid pinned at z-50 during tab slides) */}
              {showMobileTabBar && !isChatOverlayActive && (
                <WhatsAppTabBar
                  activeView={tabBarActiveView}
                  openDebtsCount={openDebtsCount}
                  missingApiKey={missingApiKey}
                  onSelectView={handleSelectWorkspaceView}
                  className="md:hidden fixed bottom-0 left-0 right-0 z-50"
                />
              )}
            </div>
          </>
        )}
      </main>
    </div>
  )
}

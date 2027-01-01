import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Fingerprint, Loader2, Lock } from "lucide-react"
import { dbEngine, type CloudSyncStatusInfo } from "@/db/sqliteEngine"
import { getMessageChannelId, TRACE_CHANNELS } from "@/ai/channels"
import {
  getDeviceBiometricLabel,
  isSessionUnlocked,
  loadBiometricConfig,
  verifyBiometricLock,
} from "@/lib/biometrics"
import { loadSettings, subscribeSettings } from "@/lib/storage"
import { applyThemeMode } from "@/lib/theme"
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
const TAB_SPRING_CURVE = "cubic-bezier(0.28, 0.78, 0.2, 1)"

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

const BiometricLockScreen: React.FC<{ onUnlocked: () => void }> = ({ onUnlocked }) => {
  const [busy, setBusy] = useState(false)
  const [errMsg, setErrMsg] = useState<string | null>(null)
  const autoTriedRef = useRef(false)
  const label = getDeviceBiometricLabel()

  const triggerUnlock = useCallback(
    async (isAuto: boolean) => {
      setBusy(true)
      setErrMsg(null)
      try {
        const ok = await verifyBiometricLock()
        if (ok) {
          onUnlocked()
          return
        }
        if (!isAuto) setErrMsg(`${label} verification did not complete.`)
      } catch (err) {
        // On Safari/iOS, automatic non-gesture WebAuthn may reject with NotAllowedError; stay calm and let user tap
        if (!isAuto) {
          setErrMsg(
            err instanceof Error ? err.message : `${label} verification failed. Tap to try again.`
          )
        }
      } finally {
        setBusy(false)
      }
    },
    [label, onUnlocked]
  )

  useEffect(() => {
    if (autoTriedRef.current) return
    autoTriedRef.current = true
    void triggerUnlock(true)
  }, [triggerUnlock])

  return (
    <div className="fixed inset-0 z-[100] bg-[var(--wa-chrome)] text-[var(--wa-ink)] flex flex-col items-center justify-center px-6 select-none">
      <div className="w-full max-w-xs flex flex-col items-center text-center space-y-5">
        <div className="w-16 h-16 rounded-[18px] bg-[var(--wa-blue)]/15 text-[var(--wa-blue)] flex items-center justify-center">
          <Lock className="w-8 h-8" />
        </div>

        <div className="space-y-1.5">
          <h1 className="text-[24px] font-bold tracking-[-0.4px] text-[var(--wa-ink-strong)]">
            Trace is Locked
          </h1>
          <p className="text-[14.5px] text-[var(--wa-muted)]">
            Use {label} to view your accounts and chats.
          </p>
        </div>

        {errMsg && (
          <p className="text-[13px] text-[var(--wa-red)] leading-snug px-2">{errMsg}</p>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={() => void triggerUnlock(false)}
          className="w-full h-12 rounded-full bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] disabled:opacity-60 text-white text-[16px] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
        >
          {busy ? (
            <Loader2 className="w-5 h-5 animate-spin" />
          ) : (
            <Fingerprint className="w-5 h-5" />
          )}
          <span>{busy ? `Checking ${label}...` : `Unlock with ${label}`}</span>
        </button>
      </div>
    </div>
  )
}

export default function App() {
  const [biometricLocked, setBiometricLocked] = useState<boolean>(() => !isSessionUnlocked())

  const [activeView, setActiveView] = useState<WorkspaceView>("chat")
  const activeViewRef = useRef<WorkspaceView>("chat")
  const [activeChannel, setActiveChannel] = useState<ChatChannelId>("accountant")
  // Mobile opens straight inside Accountant; tapping `< Chats` or swiping right slides chat away to reveal Chats List + Bottom Tab Bar
  const [mobileShowList, setMobileShowList] = useState(false)
  const mobileShowListRef = useRef(false)
  const [settingsInSubPage, setSettingsInSubPage] = useState(false)

  // Real GPU translate3d gesture/animation states (zero transform when idle -> preserves iOS 26 no-blur fixed header!)
  const [chatOverlay, setChatOverlay] = useState<ChatOverlayState | null>(null)
  const chatOverlayRef = useRef<ChatOverlayState | null>(null)
  const [tabSlide, setTabSlide] = useState<TabSlideState | null>(null)
  const tabSlideRef = useRef<TabSlideState | null>(null)

  const chatAnimTimerRef = useRef<number | null>(null)
  const tabAnimTimerRef = useRef<number | null>(null)
  const chatAnimGenRef = useRef(0)
  const tabAnimGenRef = useRef(0)
  // Synchronous pending target refs so rapid swiping NEVER drops a transition or swipes a page with itself!
  const pendingTabTargetRef = useRef<WorkspaceView | null>(null)
  const pendingChatCloseRef = useRef<boolean | null>(null)

  const updateChatOverlay = useCallback((next: ChatOverlayState | null) => {
    chatOverlayRef.current = next
    setChatOverlay(next)
  }, [])

  const updateTabSlide = useCallback((next: TabSlideState | null) => {
    tabSlideRef.current = next
    setTabSlide(next)
  }, [])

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

  const commitActiveView = useCallback((view: WorkspaceView) => {
    activeViewRef.current = view
    setActiveView(view)
  }, [])

  const commitMobileShowList = useCallback((show: boolean) => {
    mobileShowListRef.current = show
    setMobileShowList(show)
  }, [])

  const clearChatTimer = useCallback(() => {
    chatAnimGenRef.current += 1
    if (chatAnimTimerRef.current !== null) {
      window.clearTimeout(chatAnimTimerRef.current)
      chatAnimTimerRef.current = null
    }
  }, [])

  const clearTabTimer = useCallback(() => {
    tabAnimGenRef.current += 1
    if (tabAnimTimerRef.current !== null) {
      window.clearTimeout(tabAnimTimerRef.current)
      tabAnimTimerRef.current = null
    }
  }, [])

  /** Synchronously commits any mid-flight tab animation so fast consecutive swipes ALWAYS start from the real new tab */
  const flushPendingTabSlide = useCallback((): WorkspaceView => {
    clearTabTimer()
    const pending = pendingTabTargetRef.current
    pendingTabTargetRef.current = null
    if (pending !== null) {
      commitActiveView(pending)
      if (pending === "chat") commitMobileShowList(true)
      updateTabSlide(null)
      return pending
    }
    updateTabSlide(null)
    return activeViewRef.current
  }, [clearTabTimer, commitActiveView, commitMobileShowList, updateTabSlide])

  const flushPendingChatOverlay = useCallback((): boolean => {
    clearChatTimer()
    const pendingClose = pendingChatCloseRef.current
    pendingChatCloseRef.current = null
    if (pendingClose !== null) {
      commitMobileShowList(pendingClose)
      updateChatOverlay(null)
      return pendingClose
    }
    updateChatOverlay(null)
    return mobileShowListRef.current
  }, [clearChatTimer, commitMobileShowList, updateChatOverlay])

  useEffect(() => {
    return () => {
      clearChatTimer()
      clearTabTimer()
    }
  }, [clearChatTimer, clearTabTimer])

  // Sync themeMode (Automatic / Light / Dark) + live OS color-scheme changes with html/body & #metaThemeColor
  useEffect(() => {
    applyThemeMode(settings.themeMode)
    if (settings.themeMode !== "system" || typeof window === "undefined" || !window.matchMedia) {
      return
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)")
    const onSystemChange = () => applyThemeMode("system")
    mq.addEventListener("change", onSystemChange)
    return () => mq.removeEventListener("change", onSystemChange)
  }, [settings.themeMode])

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
    async (mode: "auto" | "pull" | "push" = "auto", options?: { silent?: boolean }) => {
      if (!dbEngine.isCloudEnabled()) return
      if (mode === "auto" && streamingCountRef.current > 0) return
      try {
        const res = await dbEngine.syncWithCloud(mode, options)
        if (!options?.silent || res.action === "pulled" || res.action === "pushed") {
          syncLedgerState()
        }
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

  // Live background sync every 3 seconds while app is open & visible
  useEffect(() => {
    if (!ready || biometricLocked || !isOnline || !cloudStatus.enabled) return
    const timer = window.setInterval(() => {
      if (
        document.visibilityState === "visible" &&
        navigator.onLine &&
        dbEngine.isCloudEnabled() &&
        streamingCountRef.current === 0
      ) {
        void runCloudSync("auto", { silent: true })
      }
    }, 3000)
    return () => window.clearInterval(timer)
  }, [ready, biometricLocked, isOnline, cloudStatus.enabled, runCloudSync])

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
      flushPendingTabSlide()
      const wasShowingList = flushPendingChatOverlay()
      setActiveChannel(channelId)
      commitActiveView("chat")

      if (isMobileViewport() && wasShowingList) {
        const vw = getViewportWidth()
        const gen = chatAnimGenRef.current
        pendingChatCloseRef.current = false
        updateChatOverlay({ phase: "dragging", x: vw, closing: false })
        requestAnimationFrame(() => {
          if (gen !== chatAnimGenRef.current) return
          requestAnimationFrame(() => {
            if (gen !== chatAnimGenRef.current) return
            updateChatOverlay({ phase: "animating", x: 0, closing: false })
          })
        })
        chatAnimTimerRef.current = window.setTimeout(() => {
          if (gen !== chatAnimGenRef.current) return
          pendingChatCloseRef.current = null
          commitMobileShowList(false)
          updateChatOverlay(null)
          chatAnimTimerRef.current = null
        }, 290)
      } else {
        commitMobileShowList(false)
        updateChatOverlay(null)
      }
    },
    [
      flushPendingTabSlide,
      flushPendingChatOverlay,
      commitActiveView,
      commitMobileShowList,
      updateChatOverlay,
    ]
  )

  const handleMobileBackToChats = useCallback(() => {
    flushPendingTabSlide()
    clearChatTimer()
    if (!isMobileViewport()) {
      commitMobileShowList(true)
      updateChatOverlay(null)
      return
    }
    const vw = getViewportWidth()
    const gen = chatAnimGenRef.current
    pendingChatCloseRef.current = true
    updateChatOverlay({ phase: "dragging", x: 0, closing: true })
    requestAnimationFrame(() => {
      if (gen !== chatAnimGenRef.current) return
      requestAnimationFrame(() => {
        if (gen !== chatAnimGenRef.current) return
        updateChatOverlay({ phase: "animating", x: vw, closing: true })
      })
    })
    chatAnimTimerRef.current = window.setTimeout(() => {
      if (gen !== chatAnimGenRef.current) return
      pendingChatCloseRef.current = null
      commitMobileShowList(true)
      updateChatOverlay(null)
      chatAnimTimerRef.current = null
    }, 290)
  }, [flushPendingTabSlide, clearChatTimer, commitMobileShowList, updateChatOverlay])

  const handleChatTouchStart = (e: React.TouchEvent) => {
    if (!isMobileViewport() || activeViewRef.current !== "chat" || e.touches.length !== 1) {
      return
    }
    if (isInsideNoSwipe(e.target)) return
    const isListNow = flushPendingChatOverlay()
    if (isListNow) return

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
      updateChatOverlay({ phase: "dragging", x: clamped, closing: false })
    }
  }

  const handleChatTouchEnd = () => {
    const st = chatTouchRef.current
    chatTouchRef.current = null
    const liveOverlay = chatOverlayRef.current
    if (!st || st.locked !== "horizontal" || !liveOverlay) return
    const vw = getViewportWidth()
    const shouldCollapse = liveOverlay.x > vw * 0.28 || st.vx > 0.35
    const gen = chatAnimGenRef.current

    if (shouldCollapse) {
      pendingChatCloseRef.current = true
      updateChatOverlay({ phase: "animating", x: vw, closing: true })
      chatAnimTimerRef.current = window.setTimeout(() => {
        if (gen !== chatAnimGenRef.current) return
        pendingChatCloseRef.current = null
        commitMobileShowList(true)
        updateChatOverlay(null)
        chatAnimTimerRef.current = null
      }, 280)
    } else {
      pendingChatCloseRef.current = false
      updateChatOverlay({ phase: "animating", x: 0, closing: false })
      chatAnimTimerRef.current = window.setTimeout(() => {
        if (gen !== chatAnimGenRef.current) return
        pendingChatCloseRef.current = null
        updateChatOverlay(null)
        chatAnimTimerRef.current = null
      }, 240)
    }
  }

  // =========================================================================
  // 2. Bulletproof Bottom Tab Bar Slide + Fast-Swipe Gesture (Chats <-> DB <-> Settings)
  // =========================================================================
  const handleSelectWorkspaceView = useCallback(
    (target: WorkspaceView) => {
      flushPendingChatOverlay()
      const currentTab = flushPendingTabSlide()

      const isCurrentlyTopLevelTab = currentTab !== "chat" || mobileShowListRef.current
      if (isMobileViewport() && isCurrentlyTopLevelTab && target !== currentTab) {
        const fromIdx = TAB_ORDER.indexOf(currentTab)
        const toIdx = TAB_ORDER.indexOf(target)
        const dir: 1 | -1 = toIdx > fromIdx ? 1 : -1
        const vw = getViewportWidth()
        const gen = tabAnimGenRef.current

        pendingTabTargetRef.current = target
        updateTabSlide({ phase: "dragging", from: currentTab, to: target, x: 0, dir })
        requestAnimationFrame(() => {
          if (gen !== tabAnimGenRef.current) return
          requestAnimationFrame(() => {
            if (gen !== tabAnimGenRef.current) return
            updateTabSlide({ phase: "animating", from: currentTab, to: target, x: -dir * vw, dir })
          })
        })
        tabAnimTimerRef.current = window.setTimeout(() => {
          if (gen !== tabAnimGenRef.current) return
          pendingTabTargetRef.current = null
          commitActiveView(target)
          if (target === "chat") commitMobileShowList(true)
          updateTabSlide(null)
          tabAnimTimerRef.current = null
        }, 230)
        return
      }

      commitActiveView(target)
      if (target === "chat") {
        commitMobileShowList(true)
      }
    },
    [
      flushPendingChatOverlay,
      flushPendingTabSlide,
      commitActiveView,
      commitMobileShowList,
      updateTabSlide,
    ]
  )

  const handleTabAreaTouchStart = (e: React.TouchEvent) => {
    if (!isMobileViewport() || e.touches.length !== 1) return
    if (chatOverlayRef.current !== null) return
    if (isInsideNoSwipe(e.target)) return

    // Synchronously flush any mid-flight tab animation so fast consecutive swipes ALWAYS begin cleanly from the true destination!
    const currentTab = flushPendingTabSlide()
    const isTopLevel = currentTab !== "chat" || mobileShowListRef.current
    if (!isTopLevel) return
    if (currentTab === "settings" && settingsInSubPage) return

    const t = e.touches[0]
    tabTouchRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      lastX: t.clientX,
      lastT: performance.now(),
      vx: 0,
      from: currentTab,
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
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        st.locked = "horizontal"
        clearTabTimer()
      } else if (Math.abs(dy) > 10) {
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

      const vw = getViewportWidth()
      const fromIdx = TAB_ORDER.indexOf(st.from)
      const dir: 1 | -1 = dx < 0 ? 1 : -1
      const targetIdx = fromIdx + dir
      const to =
        targetIdx >= 0 && targetIdx < TAB_ORDER.length && TAB_ORDER[targetIdx] !== st.from
          ? TAB_ORDER[targetIdx]
          : null

      // Clamp strictly within [-vw, +vw] so a wide swipe never overshoots or duplicates pages
      const clampedDx = Math.max(-vw, Math.min(vw, dx))
      const effectiveX = to ? clampedDx : clampedDx * 0.2
      updateTabSlide({ phase: "dragging", from: st.from, to, x: effectiveX, dir })
    }
  }

  const handleTabAreaTouchEnd = () => {
    const st = tabTouchRef.current
    tabTouchRef.current = null
    const liveSlide = tabSlideRef.current
    if (!st || st.locked !== "horizontal" || !liveSlide) return
    const vw = getViewportWidth()
    const target = liveSlide.to
    const shouldSwitch =
      target !== null &&
      target !== liveSlide.from &&
      (Math.abs(liveSlide.x) > vw * 0.2 ||
        (liveSlide.dir === 1 && st.vx < -0.3) ||
        (liveSlide.dir === -1 && st.vx > 0.3))
    const gen = tabAnimGenRef.current

    if (shouldSwitch && target) {
      pendingTabTargetRef.current = target
      updateTabSlide({
        phase: "animating",
        from: liveSlide.from,
        to: target,
        x: -liveSlide.dir * vw,
        dir: liveSlide.dir,
      })
      tabAnimTimerRef.current = window.setTimeout(() => {
        if (gen !== tabAnimGenRef.current) return
        pendingTabTargetRef.current = null
        commitActiveView(target)
        if (target === "chat") commitMobileShowList(true)
        updateTabSlide(null)
        tabAnimTimerRef.current = null
      }, 220)
    } else {
      pendingTabTargetRef.current = liveSlide.from
      updateTabSlide({
        phase: "animating",
        from: liveSlide.from,
        to: liveSlide.to,
        x: 0,
        dir: liveSlide.dir,
      })
      tabAnimTimerRef.current = window.setTimeout(() => {
        if (gen !== tabAnimGenRef.current) return
        pendingTabTargetRef.current = null
        updateTabSlide(null)
        tabAnimTimerRef.current = null
      }, 200)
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

  const tabBarActiveView: WorkspaceView =
    tabSlide && tabSlide.phase === "animating" && tabSlide.x !== 0 && tabSlide.to
      ? tabSlide.to
      : activeView

  const showMobileTabBar =
    activeView !== "chat" || mobileShowList || isChatOverlayActive || isTabSliding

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

  const getTabLayerProps = (
    tab: WorkspaceView
  ): { visible: boolean; className: string; style?: React.CSSProperties } => {
    if (!tabSlide) {
      const isCurrent =
        tab === "chat" ? activeView === "chat" && mobileShowList : activeView === tab
      return {
        visible: isCurrent,
        className:
          tab === "chat"
            ? "md:hidden flex-1 flex flex-col min-h-0"
            : "flex-1 md:overflow-y-auto min-h-0 bg-[var(--wa-chrome)]",
      }
    }

    const isFrom = tabSlide.from === tab
    const isTo = tabSlide.to === tab && tabSlide.to !== tabSlide.from
    if (!isFrom && !isTo) {
      return { visible: false, className: "hidden" }
    }

    const offsetPx = isFrom ? tabSlide.x : tabSlide.x + tabSlide.dir * vw
    return {
      visible: true,
      className:
        "fixed inset-0 z-30 md:static md:inset-auto md:z-auto flex flex-col overflow-hidden bg-[var(--wa-chrome)]",
      style: {
        transform: `translate3d(${offsetPx}px, 0, 0)`,
        transition:
          tabSlide.phase === "animating" ? `transform 210ms ${TAB_SPRING_CURVE}` : "none",
      },
    }
  }

  const chatListTabLayer = getTabLayerProps("chat")
  const dbTabLayer = getTabLayerProps("database")
  const settingsTabLayer = getTabLayerProps("settings")

  // Show Biometric Lock Screen BEFORE mounting any financial data when enrolled and freshly opened
  if (biometricLocked && loadBiometricConfig()?.enabled) {
    return <BiometricLockScreen onUnlocked={() => setBiometricLocked(false)} />
  }

  return (
    <div className="min-h-[100dvh] md:h-[100dvh] w-full bg-[var(--wa-chrome)] text-[var(--wa-ink)] flex flex-col md:overflow-hidden">
      <main className="flex-1 flex min-h-0 w-full md:overflow-hidden">
        {bootError ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="max-w-md w-full p-5 rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] space-y-2">
              <p className="text-[14px] font-semibold text-[var(--wa-red)]">
                Local Database Initialization Error
              </p>
              <p className="text-[14px] text-[var(--wa-ink)]">{bootError}</p>
            </div>
          </div>
        ) : !ready ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 bg-[var(--wa-chrome)]">
            <Loader2 className="w-6 h-6 text-[var(--wa-blue)] animate-spin" />
            <p className="text-[14px] text-[var(--wa-muted)]">Opening Trace...</p>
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
              onSyncNow={() => runCloudSync("auto", { silent: false })}
            />

            {/* Main Right Pane (Full-screen on Mobile, Right column on Desktop) */}
            <div
              className="flex-1 min-w-0 flex flex-col min-h-0 bg-[var(--wa-chrome)]"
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
                      ? "md:hidden fixed inset-0 z-30 flex flex-col bg-[var(--wa-list-bg)] overflow-hidden"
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
                    onSyncNow={() => runCloudSync("auto", { silent: false })}
                  />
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
                    ? "fixed inset-0 z-50 md:static md:inset-auto md:z-auto flex flex-col flex-1 min-h-0 overflow-hidden bg-[var(--wa-wallpaper)] shadow-[-10px_0_28px_rgba(0,0,0,0.22)]"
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
                        isVisible={isSelectedChannel}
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

              {/* Database View */}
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

              {/* Settings View */}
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
                    onLockAppNow={() => setBiometricLocked(true)}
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

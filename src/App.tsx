import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { Fingerprint, Loader2 } from "lucide-react"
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
const IOS_SPRING_CURVE = "cubic-bezier(0.28, 0.78, 0.18, 1)"
const TAB_SPRING_CURVE = "cubic-bezier(0.26, 0.8, 0.2, 1)"

interface TabGesturePair {
  from: WorkspaceView
  to: WorkspaceView | null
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
  const isMacChromeStandalone =
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    /Mac/i.test(navigator.userAgent) &&
    /Chrome/i.test(navigator.userAgent) &&
    window.matchMedia?.("(display-mode: standalone)").matches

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
        if (!isAuto) {
          const baseMsg =
            err instanceof Error ? err.message : `${label} verification failed. Tap to try again.`
          setErrMsg(
            isMacChromeStandalone
              ? `${baseMsg} If Chrome Dock says "No passkeys available", open Trace once in a regular Chrome tab -> Settings -> Touch ID Lock -> Turn Off and Turn On again (or add Trace to Dock from Safari).`
              : baseMsg
          )
        }
      } finally {
        setBusy(false)
      }
    },
    [label, isMacChromeStandalone, onUnlocked]
  )

  useEffect(() => {
    if (autoTriedRef.current) return
    autoTriedRef.current = true
    void triggerUnlock(true)
  }, [triggerUnlock])

  return (
    <div className="fixed inset-0 z-[100] bg-[var(--wa-chrome)] text-[var(--wa-ink)] flex flex-col items-center justify-center px-6 select-none">
      <div className="w-full max-w-xs flex flex-col items-center text-center space-y-5">
        <img
          src="./icons/icon-192.png"
          alt="Trace"
          className="w-[72px] h-[72px] rounded-[18px] shadow-[0_4px_16px_rgba(0,0,0,0.22)]"
        />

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
          className="w-full min-h-[50px] px-4 py-3 rounded-[14px] bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] disabled:opacity-60 text-white text-[16px] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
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
  const [hasUnlockedOnce, setHasUnlockedOnce] = useState<boolean>(() => isSessionUnlocked())

  const [activeView, setActiveView] = useState<WorkspaceView>("chat")
  const activeViewRef = useRef<WorkspaceView>("chat")
  const [activeChannel, setActiveChannel] = useState<ChatChannelId>("accountant")
  const activeChannelRef = useRef<ChatChannelId>("accountant")
  // Mobile opens straight inside Accountant; tapping `< Chats` or swiping right slides chat away to reveal Chats List + Bottom Tab Bar
  const [mobileShowList, setMobileShowList] = useState(false)
  const mobileShowListRef = useRef(false)
  const [settingsInSubPage, setSettingsInSubPage] = useState(false)

  // Minimal gesture mount state: 0 React re-renders during finger drag or release animation!
  const [chatGestureActive, setChatGestureActive] = useState(false)
  const chatGestureActiveRef = useRef(false)
  const [tabGesture, setTabGesture] = useState<TabGesturePair | null>(null)
  const tabGestureRef = useRef<TabGesturePair | null>(null)
  const [tabBarPreview, setTabBarPreview] = useState<WorkspaceView | null>(null)

  // Direct DOM refs updated at native 120Hz via translate3d
  const chatPaneRefs = useRef<Record<ChatChannelId, HTMLDivElement | null>>({
    accountant: null,
    calculator: null,
    analyst: null,
    advisor: null,
  })
  const tabPaneRefs = useRef<Record<WorkspaceView, HTMLDivElement | null>>({
    chat: null,
    database: null,
    settings: null,
  })
  const mobileScrimRef = useRef<HTMLDivElement | null>(null)

  const chatSettleCleanupRef = useRef<(() => void) | null>(null)
  const tabSettleCleanupRef = useRef<(() => void) | null>(null)
  const pendingChatCloseRef = useRef<boolean | null>(null)
  const pendingTabTargetRef = useRef<WorkspaceView | null>(null)
  const savedChatScrollYRef = useRef<number>(0)

  const chatTouchRef = useRef<{
    startX: number
    startY: number
    lastX: number
    lastT: number
    lastClampedX: number
    vx: number
    locked: "none" | "horizontal" | "vertical"
  } | null>(null)

  const tabTouchRef = useRef<{
    startX: number
    startY: number
    lastX: number
    lastT: number
    lastEffectiveX: number
    vx: number
    from: WorkspaceView
    activeTo: WorkspaceView | null
    activeDir: 1 | -1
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

  const freezeChatScrollPosition = useCallback((channelId: ChatChannelId, scrollY: number) => {
    const paneEl = chatPaneRefs.current[channelId]
    const scroller = paneEl?.querySelector<HTMLElement>('[data-chat-scroll="true"]')
    if (scroller && scrollY > 0) {
      scroller.style.overflowY = "auto"
      scroller.scrollTop = scrollY
    }
  }, [])

  const clearChatDomStyles = useCallback(() => {
    for (const id of Object.keys(chatPaneRefs.current) as ChatChannelId[]) {
      const el = chatPaneRefs.current[id]
      if (el) {
        el.style.transition = ""
        el.style.transform = ""
        const scroller = el.querySelector<HTMLElement>('[data-chat-scroll="true"]')
        if (scroller) scroller.style.overflowY = ""
      }
    }
    const listEl = tabPaneRefs.current.chat
    if (listEl) {
      listEl.style.transition = ""
      listEl.style.transform = ""
    }
    if (mobileScrimRef.current) {
      mobileScrimRef.current.style.transition = ""
      mobileScrimRef.current.style.opacity = ""
    }
  }, [])

  const clearTabDomStyles = useCallback(() => {
    for (const tab of TAB_ORDER) {
      const el = tabPaneRefs.current[tab]
      if (el) {
        el.style.transition = ""
        el.style.transform = ""
      }
    }
  }, [])

  const cancelChatSettle = useCallback(() => {
    if (chatSettleCleanupRef.current) {
      chatSettleCleanupRef.current()
      chatSettleCleanupRef.current = null
    }
  }, [])

  const cancelTabSettle = useCallback(() => {
    if (tabSettleCleanupRef.current) {
      tabSettleCleanupRef.current()
      tabSettleCleanupRef.current = null
    }
  }, [])

  const applyChatFrame = useCallback((x: number, animateMs: number) => {
    const vw = getViewportWidth()
    const progress = Math.min(1, Math.max(0, x / vw))
    const trans = animateMs > 0 ? `transform ${animateMs}ms ${IOS_SPRING_CURVE}` : "none"
    const opTrans = animateMs > 0 ? `opacity ${animateMs}ms ${IOS_SPRING_CURVE}` : "none"

    const paneEl = chatPaneRefs.current[activeChannelRef.current]
    if (paneEl) {
      paneEl.style.transition = trans
      paneEl.style.transform = `translate3d(${x}px, 0, 0)`
    }
    const listEl = tabPaneRefs.current.chat
    if (listEl) {
      listEl.style.transition = trans
      listEl.style.transform = `translate3d(${-24 * (1 - progress)}%, 0, 0)`
    }
    if (mobileScrimRef.current) {
      mobileScrimRef.current.style.transition = opTrans
      mobileScrimRef.current.style.opacity = String(0.18 * (1 - progress))
    }
  }, [])

  const applyTabFrame = useCallback(
    (from: WorkspaceView, to: WorkspaceView | null, dir: 1 | -1, x: number, animateMs: number) => {
      const vw = getViewportWidth()
      const trans = animateMs > 0 ? `transform ${animateMs}ms ${TAB_SPRING_CURVE}` : "none"

      const fromEl = tabPaneRefs.current[from]
      if (fromEl) {
        fromEl.style.transition = trans
        fromEl.style.transform = `translate3d(${x}px, 0, 0)`
      }
      if (to && to !== from) {
        const toEl = tabPaneRefs.current[to]
        if (toEl) {
          toEl.style.transition = trans
          toEl.style.transform = `translate3d(${x + dir * vw}px, 0, 0)`
        }
      }
    },
    []
  )

  const scheduleTransitionSettle = useCallback(
    (
      el: HTMLElement | null,
      fallbackMs: number,
      onFinish: () => void,
      cleanupSlot: React.MutableRefObject<(() => void) | null>
    ) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        cleanup()
        cleanupSlot.current = null
        onFinish()
      }
      const onEnd = (e: TransitionEvent) => {
        if (e.target === el && e.propertyName === "transform") {
          finish()
        }
      }
      const timer = window.setTimeout(finish, fallbackMs)
      el?.addEventListener("transitionend", onEnd)
      const cleanup = () => {
        window.clearTimeout(timer)
        el?.removeEventListener("transitionend", onEnd)
      }
      cleanupSlot.current = cleanup
    },
    []
  )

  /** Synchronously commits any mid-flight tab animation so fast consecutive swipes start cleanly from the real destination */
  const flushPendingTabGesture = useCallback((): WorkspaceView => {
    cancelTabSettle()
    const pending = pendingTabTargetRef.current
    pendingTabTargetRef.current = null
    clearTabDomStyles()

    if (pending !== null) {
      activeViewRef.current = pending
      if (pending === "chat") mobileShowListRef.current = true
      tabGestureRef.current = null
      flushSync(() => {
        setActiveView(pending)
        if (pending === "chat") setMobileShowList(true)
        setTabGesture(null)
        setTabBarPreview(null)
      })
      return pending
    }

    if (tabGestureRef.current !== null) {
      tabGestureRef.current = null
      flushSync(() => {
        setTabGesture(null)
        setTabBarPreview(null)
      })
    }
    return activeViewRef.current
  }, [cancelTabSettle, clearTabDomStyles])

  const flushPendingChatGesture = useCallback((): boolean => {
    cancelChatSettle()
    const pendingClose = pendingChatCloseRef.current
    pendingChatCloseRef.current = null
    clearChatDomStyles()

    if (pendingClose !== null) {
      mobileShowListRef.current = pendingClose
      chatGestureActiveRef.current = false
      flushSync(() => {
        setMobileShowList(pendingClose)
        setChatGestureActive(false)
      })
      return pendingClose
    }

    if (chatGestureActiveRef.current) {
      chatGestureActiveRef.current = false
      flushSync(() => {
        setChatGestureActive(false)
      })
    }
    return mobileShowListRef.current
  }, [cancelChatSettle, clearChatDomStyles])

  useEffect(() => {
    return () => {
      cancelChatSettle()
      cancelTabSettle()
    }
  }, [cancelChatSettle, cancelTabSettle])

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

  // Enforce 5-minute biometric re-lock while inside the app AND on returning from background / BFCache
  useEffect(() => {
    const checkLockTimeout = () => {
      if (loadBiometricConfig()?.enabled && !isSessionUnlocked()) {
        setBiometricLocked(true)
      }
    }

    const intervalId = window.setInterval(checkLockTimeout, 5000)
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        checkLockTimeout()
      }
    }
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        // Restored from iOS/Safari BFCache: check/enforce lock immediately
        checkLockTimeout()
      }
    }

    document.addEventListener("visibilitychange", onVisibility)
    window.addEventListener("focus", checkLockTimeout)
    window.addEventListener("pageshow", onPageShow)

    return () => {
      window.clearInterval(intervalId)
      document.removeEventListener("visibilitychange", onVisibility)
      window.removeEventListener("focus", checkLockTimeout)
      window.removeEventListener("pageshow", onPageShow)
    }
  }, [])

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

  const handleClearCalculator = useCallback(() => {
    handleChannelMessagesChange("calculator", [])
  }, [handleChannelMessagesChange])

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

  const handleManualSyncNow = useCallback(
    () => runCloudSync("auto", { silent: false }),
    [runCloudSync]
  )

  const handleLockAppNow = useCallback(() => {
    setBiometricLocked(true)
  }, [])

  // =========================================================================
  // 1. Native 120Hz Chat Push / Pop + Zero-Re-Render Interactive Swipe-Back
  // =========================================================================
  const handleSelectChannel = useCallback(
    (channelId: ChatChannelId) => {
      flushPendingTabGesture()
      const wasShowingList = flushPendingChatGesture()

      if (isMobileViewport() && wasShowingList) {
        const vw = getViewportWidth()
        pendingChatCloseRef.current = false
        activeChannelRef.current = channelId
        activeViewRef.current = "chat"
        chatGestureActiveRef.current = true
        flushSync(() => {
          setActiveChannel(channelId)
          setActiveView("chat")
          setChatGestureActive(true)
        })
        applyChatFrame(vw, 0)
        // Force 1 synchronous style flush so GPU starts exactly at x=vw before transitioning to 0
        void chatPaneRefs.current[channelId]?.offsetWidth
        applyChatFrame(0, 260)

        scheduleTransitionSettle(
          chatPaneRefs.current[channelId],
          310,
          () => {
            pendingChatCloseRef.current = null
            chatGestureActiveRef.current = false
            clearChatDomStyles()
            commitMobileShowList(false)
            setChatGestureActive(false)
          },
          chatSettleCleanupRef
        )
      } else {
        activeChannelRef.current = channelId
        setActiveChannel(channelId)
        commitActiveView("chat")
        commitMobileShowList(false)
      }
    },
    [
      flushPendingTabGesture,
      flushPendingChatGesture,
      applyChatFrame,
      scheduleTransitionSettle,
      clearChatDomStyles,
      commitActiveView,
      commitMobileShowList,
    ]
  )

  const handleMobileBackToChats = useCallback(() => {
    flushPendingTabGesture()
    flushPendingChatGesture()

    if (!isMobileViewport()) {
      commitMobileShowList(true)
      return
    }

    const vw = getViewportWidth()
    const savedY = typeof window !== "undefined" ? window.scrollY : 0
    savedChatScrollYRef.current = savedY
    pendingChatCloseRef.current = true
    chatGestureActiveRef.current = true
    flushSync(() => {
      setChatGestureActive(true)
    })
    freezeChatScrollPosition(activeChannelRef.current, savedY)
    applyChatFrame(0, 0)
    const paneEl = chatPaneRefs.current[activeChannelRef.current]
    void paneEl?.offsetWidth
    applyChatFrame(vw, 260)

    scheduleTransitionSettle(
      paneEl,
      310,
      () => {
        pendingChatCloseRef.current = null
        chatGestureActiveRef.current = false
        clearChatDomStyles()
        commitMobileShowList(true)
        setChatGestureActive(false)
      },
      chatSettleCleanupRef
    )
  }, [
    flushPendingTabGesture,
    flushPendingChatGesture,
    freezeChatScrollPosition,
    applyChatFrame,
    scheduleTransitionSettle,
    clearChatDomStyles,
    commitMobileShowList,
  ])

  const handleChatTouchStart = (e: React.TouchEvent) => {
    if (!isMobileViewport() || activeViewRef.current !== "chat" || e.touches.length !== 1) {
      return
    }
    if (isInsideNoSwipe(e.target)) return
    const isListNow = flushPendingChatGesture()
    if (isListNow) return

    const t = e.touches[0]
    chatTouchRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      lastX: t.clientX,
      lastT: performance.now(),
      lastClampedX: 0,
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
      if (dx > 8 && dx > Math.abs(dy) * 1.2) {
        st.locked = "horizontal"
        cancelChatSettle()
        if (!chatGestureActiveRef.current) {
          const savedY = typeof window !== "undefined" ? window.scrollY : 0
          savedChatScrollYRef.current = savedY
          chatGestureActiveRef.current = true
          flushSync(() => {
            setChatGestureActive(true)
          })
          freezeChatScrollPosition(activeChannelRef.current, savedY)
        }
      } else if (Math.abs(dy) > 8 || dx < -8) {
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
      st.lastClampedX = clamped
      // Pure GPU DOM mutation: 0 React re-renders at 120Hz!
      applyChatFrame(clamped, 0)
    }
  }

  const handleChatTouchEnd = () => {
    const st = chatTouchRef.current
    chatTouchRef.current = null
    if (!st || st.locked !== "horizontal" || !chatGestureActiveRef.current) return

    const vw = getViewportWidth()
    const shouldCollapse = st.lastClampedX > vw * 0.24 || st.vx > 0.3
    pendingChatCloseRef.current = shouldCollapse
    applyChatFrame(shouldCollapse ? vw : 0, shouldCollapse ? 250 : 220)

    const paneEl = chatPaneRefs.current[activeChannelRef.current]
    scheduleTransitionSettle(
      paneEl,
      300,
      () => {
        pendingChatCloseRef.current = null
        chatGestureActiveRef.current = false
        clearChatDomStyles()
        if (shouldCollapse) {
          commitMobileShowList(true)
        } else if (savedChatScrollYRef.current > 0) {
          window.scrollTo(0, savedChatScrollYRef.current)
        }
        setChatGestureActive(false)
      },
      chatSettleCleanupRef
    )
  }

  // =========================================================================
  // 2. Native 120Hz Bottom Tab Bar Slide + Zero-Re-Render Fast-Swipe Gesture
  // =========================================================================
  const handleSelectWorkspaceView = useCallback(
    (target: WorkspaceView) => {
      flushPendingChatGesture()
      const currentTab = flushPendingTabGesture()

      const isCurrentlyTopLevelTab = currentTab !== "chat" || mobileShowListRef.current
      if (isMobileViewport() && isCurrentlyTopLevelTab && target !== currentTab) {
        const fromIdx = TAB_ORDER.indexOf(currentTab)
        const toIdx = TAB_ORDER.indexOf(target)
        const dir: 1 | -1 = toIdx > fromIdx ? 1 : -1
        const vw = getViewportWidth()
        const pair: TabGesturePair = { from: currentTab, to: target, dir }

        pendingTabTargetRef.current = target
        tabGestureRef.current = pair
        flushSync(() => {
          setTabGesture(pair)
          setTabBarPreview(target)
        })
        applyTabFrame(currentTab, target, dir, 0, 0)
        const fromEl = tabPaneRefs.current[currentTab]
        void fromEl?.offsetWidth
        applyTabFrame(currentTab, target, dir, -dir * vw, 225)

        scheduleTransitionSettle(
          fromEl,
          270,
          () => {
            pendingTabTargetRef.current = null
            tabGestureRef.current = null
            clearTabDomStyles()
            commitActiveView(target)
            if (target === "chat") commitMobileShowList(true)
            setTabGesture(null)
            setTabBarPreview(null)
          },
          tabSettleCleanupRef
        )
        return
      }

      commitActiveView(target)
      if (target === "chat") {
        commitMobileShowList(true)
      }
    },
    [
      flushPendingChatGesture,
      flushPendingTabGesture,
      applyTabFrame,
      scheduleTransitionSettle,
      clearTabDomStyles,
      commitActiveView,
      commitMobileShowList,
    ]
  )

  const handleOpenSettings = useCallback(
    () => handleSelectWorkspaceView("settings"),
    [handleSelectWorkspaceView]
  )

  const handleOpenDatabase = useCallback(
    () => handleSelectWorkspaceView("database"),
    [handleSelectWorkspaceView]
  )

  const handleTabAreaTouchStart = (e: React.TouchEvent) => {
    if (!isMobileViewport() || e.touches.length !== 1) return
    if (chatGestureActiveRef.current) return
    if (isInsideNoSwipe(e.target)) return

    const currentTab = flushPendingTabGesture()
    const isTopLevel = currentTab !== "chat" || mobileShowListRef.current
    if (!isTopLevel) return
    if (currentTab === "settings" && settingsInSubPage) return

    const t = e.touches[0]
    tabTouchRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      lastX: t.clientX,
      lastT: performance.now(),
      lastEffectiveX: 0,
      vx: 0,
      from: currentTab,
      activeTo: null,
      activeDir: 1,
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
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        st.locked = "horizontal"
        cancelTabSettle()
      } else if (Math.abs(dy) > 8) {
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

      // Only notify React ONCE when the gesture begins or if the user reverses across 0 to the opposite neighbor
      const currentPair = tabGestureRef.current
      if (
        !currentPair ||
        currentPair.from !== st.from ||
        currentPair.to !== to ||
        currentPair.dir !== dir
      ) {
        if (currentPair?.to && currentPair.to !== to) {
          const oldEl = tabPaneRefs.current[currentPair.to]
          if (oldEl) {
            oldEl.style.transition = ""
            oldEl.style.transform = ""
          }
        }
        const nextPair: TabGesturePair = { from: st.from, to, dir }
        tabGestureRef.current = nextPair
        flushSync(() => {
          setTabGesture(nextPair)
        })
      }

      st.activeTo = to
      st.activeDir = dir
      const clampedDx = Math.max(-vw, Math.min(vw, dx))
      const effectiveX = to ? clampedDx : clampedDx * 0.2
      st.lastEffectiveX = effectiveX

      // Pure GPU DOM mutation: 0 React re-renders at 120Hz!
      applyTabFrame(st.from, to, dir, effectiveX, 0)
    }
  }

  const handleTabAreaTouchEnd = () => {
    const st = tabTouchRef.current
    tabTouchRef.current = null
    const livePair = tabGestureRef.current
    if (!st || st.locked !== "horizontal" || !livePair) return

    const vw = getViewportWidth()
    const target = st.activeTo
    const dir = st.activeDir
    const shouldSwitch =
      target !== null &&
      target !== st.from &&
      (Math.abs(st.lastEffectiveX) > vw * 0.2 ||
        (dir === 1 && st.vx < -0.28) ||
        (dir === -1 && st.vx > 0.28))

    const fromEl = tabPaneRefs.current[st.from]

    if (shouldSwitch && target) {
      pendingTabTargetRef.current = target
      applyTabFrame(st.from, target, dir, -dir * vw, 210)
      setTabBarPreview(target)
      scheduleTransitionSettle(
        fromEl,
        255,
        () => {
          pendingTabTargetRef.current = null
          tabGestureRef.current = null
          clearTabDomStyles()
          commitActiveView(target)
          if (target === "chat") commitMobileShowList(true)
          setTabGesture(null)
          setTabBarPreview(null)
        },
        tabSettleCleanupRef
      )
    } else {
      pendingTabTargetRef.current = st.from
      applyTabFrame(st.from, target, dir, 0, 195)
      scheduleTransitionSettle(
        fromEl,
        240,
        () => {
          pendingTabTargetRef.current = null
          tabGestureRef.current = null
          clearTabDomStyles()
          setTabGesture(null)
          setTabBarPreview(null)
        },
        tabSettleCleanupRef
      )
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
  const isTabSliding = tabGesture !== null
  const tabBarActiveView: WorkspaceView = tabBarPreview ?? activeView
  const showMobileTabBar =
    activeView !== "chat" || mobileShowList || chatGestureActive || isTabSliding

  const getTabContainerClass = (tab: WorkspaceView): string => {
    if (tab === "chat" && chatGestureActive) {
      return "md:hidden fixed inset-0 z-30 flex flex-col bg-[var(--wa-list-bg)] overflow-hidden gpu-layer"
    }
    if (tabGesture) {
      const isFrom = tabGesture.from === tab
      const isTo = tabGesture.to === tab && tabGesture.to !== tabGesture.from
      if (isFrom || isTo) {
        return "fixed inset-0 z-30 md:static md:inset-auto md:z-auto flex flex-col overflow-hidden bg-[var(--wa-chrome)] gpu-layer"
      }
      if (tab === "chat") return "hidden"
      return activeView === tab
        ? "hidden md:flex md:flex-col flex-1 md:overflow-y-auto min-h-0 bg-[var(--wa-chrome)]"
        : "hidden"
    }
    if (tab === "chat") {
      return activeView === "chat" && mobileShowList
        ? "md:hidden flex-1 flex flex-col min-h-0"
        : "hidden"
    }
    return activeView === tab
      ? "flex-1 md:overflow-y-auto min-h-0 bg-[var(--wa-chrome)]"
      : "hidden"
  }

  const isLockOverlayActive = biometricLocked && Boolean(loadBiometricConfig()?.enabled)

  const handleBiometricUnlocked = useCallback(() => {
    setHasUnlockedOnce(true)
    setBiometricLocked(false)
  }, [])

  // On cold launch (before first unlock), do NOT mount any financial data until verified
  if (isLockOverlayActive && !hasUnlockedOnce) {
    return <BiometricLockScreen onUnlocked={handleBiometricUnlocked} />
  }

  return (
    <div className="min-h-[100dvh] md:h-[100dvh] w-full bg-[var(--wa-chrome)] text-[var(--wa-ink)] flex flex-col md:overflow-hidden">
      {isLockOverlayActive && <BiometricLockScreen onUnlocked={handleBiometricUnlocked} />}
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
              onSyncNow={handleManualSyncNow}
            />

            {/* Main Right Pane (Full-screen on Mobile, Right column on Desktop) */}
            <div
              className="flex-1 min-w-0 flex flex-col min-h-0 bg-[var(--wa-chrome)]"
              onTouchStart={handleTabAreaTouchStart}
              onTouchMove={handleTabAreaTouchMove}
              onTouchEnd={handleTabAreaTouchEnd}
              onTouchCancel={handleTabAreaTouchEnd}
            >
              {/* Mobile-Only Fixed-Order Chats List (pre-mounted so 120Hz gestures have 0 mount jank) */}
              <div
                ref={(el) => {
                  tabPaneRefs.current.chat = el
                }}
                className={getTabContainerClass("chat")}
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
                  onSyncNow={handleManualSyncNow}
                />
                {chatGestureActive && (
                  <>
                    <div
                      ref={mobileScrimRef}
                      className="pointer-events-none absolute inset-0 bg-black z-40"
                      style={{ opacity: 0.18 }}
                    />
                    <WhatsAppTabBar
                      activeView="chat"
                      openDebtsCount={openDebtsCount}
                      missingApiKey={missingApiKey}
                      onSelectView={handleSelectWorkspaceView}
                      className="fixed bottom-0 left-0 right-0 z-40"
                    />
                  </>
                )}
              </div>

              {/* Persistent Mounted Channels (120Hz GPU translate3d swipe-back on mobile) */}
              {TRACE_CHANNELS.map((channel) => {
                const isSelectedChannel = activeView === "chat" && activeChannel === channel.id
                const showInOverlay = isSelectedChannel && chatGestureActive
                const isHiddenOnMobile =
                  !isSelectedChannel || (mobileShowList && !chatGestureActive) || isTabSliding

                const wrapperClass = !isSelectedChannel
                  ? "hidden"
                  : showInOverlay
                    ? "fixed inset-0 z-50 md:static md:inset-auto md:z-auto flex flex-col flex-1 min-h-0 overflow-hidden bg-[var(--wa-wallpaper)] border-s border-[var(--wa-divider)] gpu-layer"
                    : isHiddenOnMobile
                      ? "hidden md:flex md:flex-col flex-1 min-h-0"
                      : "flex flex-col flex-1 min-h-0"

                if (channel.kind === "calculator") {
                  return (
                    <div
                      key={channel.id}
                      ref={(el) => {
                        chatPaneRefs.current[channel.id] = el
                      }}
                      className={wrapperClass}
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
                        onClearChannel={handleClearCalculator}
                        onMobileBack={handleMobileBackToChats}
                      />
                    </div>
                  )
                }

                return (
                  <div
                    key={channel.id}
                    ref={(el) => {
                      chatPaneRefs.current[channel.id] = el
                    }}
                    className={wrapperClass}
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
                      onOpenSettings={handleOpenSettings}
                      onOpenDatabase={handleOpenDatabase}
                      onMobileBack={handleMobileBackToChats}
                    />
                  </div>
                )
              })}

              {/* Pre-mounted Database View (0 mount jank on 120Hz tab swipe!) */}
              <div
                ref={(el) => {
                  tabPaneRefs.current.database = el
                }}
                className={getTabContainerClass("database")}
              >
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
                  onSyncNow={handleManualSyncNow}
                />
              </div>

              {/* Pre-mounted Settings View (0 mount jank on 120Hz tab swipe!) */}
              <div
                ref={(el) => {
                  tabPaneRefs.current.settings = el
                }}
                className={getTabContainerClass("settings")}
              >
                <SettingsView
                  engine={dbEngine}
                  settings={settings}
                  cloudStatus={cloudStatus}
                  readOnlyOffline={readOnlyOffline}
                  onClearChat={handleClearChat}
                  onDatabaseRestored={handleDatabaseRestored}
                  onSubPageChange={setSettingsInSubPage}
                  onLockAppNow={handleLockAppNow}
                />
              </div>

              {/* Mobile-Only WhatsApp iOS Bottom Tab Bar (pinned at z-50 during tab slides) */}
              {showMobileTabBar && !chatGestureActive && (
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

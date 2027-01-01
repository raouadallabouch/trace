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

  // Direct DOM refs updated at native GPU frame rate via translate3d & Web Animations API
  const mainPaneRef = useRef<HTMLDivElement | null>(null)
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

  const chatAnimationsRef = useRef<Animation[]>([])
  const tabAnimationsRef = useRef<Animation[]>([])
  const chatDragRafRef = useRef<number>(0)
  const tabDragRafRef = useRef<number>(0)
  const chatSettleGenRef = useRef(0)
  const tabSettleGenRef = useRef(0)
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

  const cancelChatAnimations = useCallback(() => {
    chatSettleGenRef.current += 1
    if (chatDragRafRef.current) {
      cancelAnimationFrame(chatDragRafRef.current)
      chatDragRafRef.current = 0
    }
    for (const anim of chatAnimationsRef.current) {
      try {
        anim.cancel()
      } catch {
        // ignore
      }
    }
    chatAnimationsRef.current = []
  }, [])

  const cancelTabAnimations = useCallback(() => {
    tabSettleGenRef.current += 1
    if (tabDragRafRef.current) {
      cancelAnimationFrame(tabDragRafRef.current)
      tabDragRafRef.current = 0
    }
    for (const anim of tabAnimationsRef.current) {
      try {
        anim.cancel()
      } catch {
        // ignore
      }
    }
    tabAnimationsRef.current = []
  }, [])

  const applyChatDragFrame = useCallback((x: number) => {
    const vw = getViewportWidth()
    const progress = Math.min(1, Math.max(0, x / vw))

    const paneEl = chatPaneRefs.current[activeChannelRef.current]
    if (paneEl) {
      paneEl.style.transform = `translate3d(${x}px, 0, 0)`
    }
    const listEl = tabPaneRefs.current.chat
    if (listEl) {
      listEl.style.transform = `translate3d(${-24 * (1 - progress)}%, 0, 0)`
    }
    if (mobileScrimRef.current) {
      mobileScrimRef.current.style.opacity = String(0.18 * (1 - progress))
    }
  }, [])

  const applyTabDragFrame = useCallback(
    (from: WorkspaceView, to: WorkspaceView | null, dir: 1 | -1, x: number) => {
      const vw = getViewportWidth()
      const fromEl = tabPaneRefs.current[from]
      if (fromEl) {
        fromEl.style.transform = `translate3d(${x}px, 0, 0)`
      }
      if (to && to !== from) {
        const toEl = tabPaneRefs.current[to]
        if (toEl) {
          toEl.style.transform = `translate3d(${x + dir * vw}px, 0, 0)`
        }
      }
    },
    []
  )

  const animateChatMotion = useCallback(
    (fromX: number, toX: number, durationMs: number, onFinish: () => void) => {
      cancelChatAnimations()
      const gen = chatSettleGenRef.current
      const vw = getViewportWidth()
      const fromProgress = Math.min(1, Math.max(0, fromX / vw))
      const toProgress = Math.min(1, Math.max(0, toX / vw))

      const paneEl = chatPaneRefs.current[activeChannelRef.current]
      const listEl = tabPaneRefs.current.chat
      const scrimEl = mobileScrimRef.current

      const opts: KeyframeAnimationOptions = {
        duration: durationMs,
        easing: IOS_SPRING_CURVE,
        fill: "forwards",
      }

      const anims: Animation[] = []
      if (paneEl && typeof paneEl.animate === "function") {
        anims.push(
          paneEl.animate(
            [
              { transform: `translate3d(${fromX}px, 0, 0)` },
              { transform: `translate3d(${toX}px, 0, 0)` },
            ],
            opts
          )
        )
      }
      if (listEl && typeof listEl.animate === "function") {
        anims.push(
          listEl.animate(
            [
              { transform: `translate3d(${-24 * (1 - fromProgress)}%, 0, 0)` },
              { transform: `translate3d(${-24 * (1 - toProgress)}%, 0, 0)` },
            ],
            opts
          )
        )
      }
      if (scrimEl && typeof scrimEl.animate === "function") {
        anims.push(
          scrimEl.animate(
            [
              { opacity: 0.18 * (1 - fromProgress) },
              { opacity: 0.18 * (1 - toProgress) },
            ],
            opts
          )
        )
      }

      chatAnimationsRef.current = anims
      if (anims.length === 0) {
        onFinish()
        return
      }

      void anims[0].finished
        .then(() => {
          if (gen !== chatSettleGenRef.current) return
          onFinish()
        })
        .catch(() => {
          // cancelled by newer gesture
        })
    },
    [cancelChatAnimations]
  )

  const animateTabMotion = useCallback(
    (
      from: WorkspaceView,
      to: WorkspaceView | null,
      dir: 1 | -1,
      fromX: number,
      toX: number,
      durationMs: number,
      onFinish: () => void
    ) => {
      cancelTabAnimations()
      const gen = tabSettleGenRef.current
      const vw = getViewportWidth()

      const fromEl = tabPaneRefs.current[from]
      const toEl = to && to !== from ? tabPaneRefs.current[to] : null

      const opts: KeyframeAnimationOptions = {
        duration: durationMs,
        easing: TAB_SPRING_CURVE,
        fill: "forwards",
      }

      const anims: Animation[] = []
      if (fromEl && typeof fromEl.animate === "function") {
        anims.push(
          fromEl.animate(
            [
              { transform: `translate3d(${fromX}px, 0, 0)` },
              { transform: `translate3d(${toX}px, 0, 0)` },
            ],
            opts
          )
        )
      }
      if (toEl && typeof toEl.animate === "function") {
        anims.push(
          toEl.animate(
            [
              { transform: `translate3d(${fromX + dir * vw}px, 0, 0)` },
              { transform: `translate3d(${toX + dir * vw}px, 0, 0)` },
            ],
            opts
          )
        )
      }

      tabAnimationsRef.current = anims
      if (anims.length === 0) {
        onFinish()
        return
      }

      void anims[0].finished
        .then(() => {
          if (gen !== tabSettleGenRef.current) return
          onFinish()
        })
        .catch(() => {
          // cancelled by newer gesture
        })
    },
    [cancelTabAnimations]
  )

  /** Synchronously commits any mid-flight tab animation so fast consecutive swipes start cleanly from the real destination */
  const flushPendingTabGesture = useCallback((): WorkspaceView => {
    const pending = pendingTabTargetRef.current
    pendingTabTargetRef.current = null
    const target = pending ?? activeViewRef.current

    if (pending !== null || tabGestureRef.current !== null) {
      activeViewRef.current = target
      if (target === "chat") mobileShowListRef.current = true
      tabGestureRef.current = null
      // Commit final DOM visibility FIRST inside flushSync, THEN cancel animations & clear inline styles -> ZERO 1-frame flicker!
      flushSync(() => {
        setActiveView(target)
        if (target === "chat") setMobileShowList(true)
        setTabGesture(null)
        setTabBarPreview(null)
      })
    }

    cancelTabAnimations()
    clearTabDomStyles()
    return activeViewRef.current
  }, [cancelTabAnimations, clearTabDomStyles])

  const flushPendingChatGesture = useCallback((): boolean => {
    const pendingClose = pendingChatCloseRef.current
    pendingChatCloseRef.current = null

    if (pendingClose !== null || chatGestureActiveRef.current) {
      const nextShowList = pendingClose ?? mobileShowListRef.current
      mobileShowListRef.current = nextShowList
      chatGestureActiveRef.current = false
      flushSync(() => {
        setMobileShowList(nextShowList)
        setChatGestureActive(false)
      })
    }

    cancelChatAnimations()
    clearChatDomStyles()
    return mobileShowListRef.current
  }, [cancelChatAnimations, clearChatDomStyles])

  useEffect(() => {
    return () => {
      cancelChatAnimations()
      cancelTabAnimations()
    }
  }, [cancelChatAnimations, cancelTabAnimations])

  // Non-passive native touchmove listener: prevents iOS Safari vertical bounce/scroll recognizer
  // from competing once a horizontal swipe locks, keeping gestures locked smoothly to GPU framerate.
  useEffect(() => {
    const el = mainPaneRef.current
    if (!el) return
    const onNativeTouchMove = (e: TouchEvent) => {
      if (
        chatTouchRef.current?.locked === "horizontal" ||
        tabTouchRef.current?.locked === "horizontal"
      ) {
        if (e.cancelable) e.preventDefault()
      }
    }
    el.addEventListener("touchmove", onNativeTouchMove, { passive: false })
    return () => el.removeEventListener("touchmove", onNativeTouchMove)
  }, [ready])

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
    await dbEngine.clearAllVoiceAudio().catch(() => {})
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
  // 1. Native Core-Animation Chat Push / Pop + Zero-Flicker Swipe-Back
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

        animateChatMotion(vw, 0, 260, () => {
          pendingChatCloseRef.current = null
          chatGestureActiveRef.current = false
          mobileShowListRef.current = false
          flushSync(() => {
            setMobileShowList(false)
            setChatGestureActive(false)
          })
          cancelChatAnimations()
          clearChatDomStyles()
        })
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
      animateChatMotion,
      cancelChatAnimations,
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

    animateChatMotion(0, vw, 260, () => {
      pendingChatCloseRef.current = null
      chatGestureActiveRef.current = false
      mobileShowListRef.current = true
      flushSync(() => {
        setMobileShowList(true)
        setChatGestureActive(false)
      })
      cancelChatAnimations()
      clearChatDomStyles()
    })
  }, [
    flushPendingTabGesture,
    flushPendingChatGesture,
    freezeChatScrollPosition,
    animateChatMotion,
    cancelChatAnimations,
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
        cancelChatAnimations()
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
      // Coalesce GPU transform to VSync with 0 React re-renders!
      if (!chatDragRafRef.current) {
        chatDragRafRef.current = requestAnimationFrame(() => {
          chatDragRafRef.current = 0
          const live = chatTouchRef.current
          if (live && live.locked === "horizontal") {
            applyChatDragFrame(live.lastClampedX)
          }
        })
      }
    }
  }

  const handleChatTouchEnd = () => {
    const st = chatTouchRef.current
    chatTouchRef.current = null
    if (chatDragRafRef.current) {
      cancelAnimationFrame(chatDragRafRef.current)
      chatDragRafRef.current = 0
    }
    if (!st || st.locked !== "horizontal" || !chatGestureActiveRef.current) return

    const vw = getViewportWidth()
    const shouldCollapse = st.lastClampedX > vw * 0.24 || st.vx > 0.3
    pendingChatCloseRef.current = shouldCollapse

    animateChatMotion(st.lastClampedX, shouldCollapse ? vw : 0, shouldCollapse ? 240 : 210, () => {
      pendingChatCloseRef.current = null
      chatGestureActiveRef.current = false
      if (shouldCollapse) {
        mobileShowListRef.current = true
      }
      flushSync(() => {
        if (shouldCollapse) setMobileShowList(true)
        setChatGestureActive(false)
      })
      cancelChatAnimations()
      clearChatDomStyles()
      if (!shouldCollapse && savedChatScrollYRef.current > 0) {
        window.scrollTo(0, savedChatScrollYRef.current)
      }
    })
  }

  // =========================================================================
  // 2. Native Core-Animation Bottom Tab Slide + Zero-Flicker Fast-Swipe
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

        animateTabMotion(currentTab, target, dir, 0, -dir * vw, 225, () => {
          pendingTabTargetRef.current = null
          tabGestureRef.current = null
          activeViewRef.current = target
          if (target === "chat") mobileShowListRef.current = true
          flushSync(() => {
            setActiveView(target)
            if (target === "chat") setMobileShowList(true)
            setTabGesture(null)
            setTabBarPreview(null)
          })
          cancelTabAnimations()
          clearTabDomStyles()
        })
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
      animateTabMotion,
      cancelTabAnimations,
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
        cancelTabAnimations()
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

      // Coalesce GPU transform to VSync with 0 React re-renders!
      if (!tabDragRafRef.current) {
        tabDragRafRef.current = requestAnimationFrame(() => {
          tabDragRafRef.current = 0
          const live = tabTouchRef.current
          if (live && live.locked === "horizontal") {
            applyTabDragFrame(live.from, live.activeTo, live.activeDir, live.lastEffectiveX)
          }
        })
      }
    }
  }

  const handleTabAreaTouchEnd = () => {
    const st = tabTouchRef.current
    tabTouchRef.current = null
    if (tabDragRafRef.current) {
      cancelAnimationFrame(tabDragRafRef.current)
      tabDragRafRef.current = 0
    }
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

    if (shouldSwitch && target) {
      pendingTabTargetRef.current = target
      setTabBarPreview(target)
      animateTabMotion(st.from, target, dir, st.lastEffectiveX, -dir * vw, 205, () => {
        pendingTabTargetRef.current = null
        tabGestureRef.current = null
        activeViewRef.current = target
        if (target === "chat") mobileShowListRef.current = true
        flushSync(() => {
          setActiveView(target)
          if (target === "chat") setMobileShowList(true)
          setTabGesture(null)
          setTabBarPreview(null)
        })
        cancelTabAnimations()
        clearTabDomStyles()
      })
    } else {
      pendingTabTargetRef.current = st.from
      animateTabMotion(st.from, target, dir, st.lastEffectiveX, 0, 190, () => {
        pendingTabTargetRef.current = null
        tabGestureRef.current = null
        flushSync(() => {
          setTabGesture(null)
          setTabBarPreview(null)
        })
        cancelTabAnimations()
        clearTabDomStyles()
      })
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
              ref={mainPaneRef}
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

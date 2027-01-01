import React, { useMemo, useRef, useState } from "react"
import {
  BarChart3,
  BookOpen,
  Calculator,
  CheckCheck,
  CloudOff,
  Compass,
  Database,
  Lock,
  MessageCircle,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  WifiOff,
  X,
} from "lucide-react"
import { getMessageChannelId, TRACE_CHANNELS, type TraceChannelConfig } from "@/ai/channels"
import type { CloudSyncStatusInfo } from "@/db/sqliteEngine"
import { formatVoiceDuration } from "@/lib/audioRecorder"
import { formatMoney, hasArabic } from "@/lib/rtl"
import type { ChatChannelId, ChatMessage } from "@/types"

export type WorkspaceView = "chat" | "database" | "settings"

interface ChannelSidebarProps {
  mode: "desktop-sidebar" | "mobile-list"
  activeView: WorkspaceView
  activeChannel: ChatChannelId
  messages: ChatMessage[]
  streamingChannels: Set<ChatChannelId>
  balancesByCurrency: Array<{ currency: string; total: number; accountCount: number }>
  openDebtsCount: number
  missingApiKey: boolean
  isOnline: boolean
  cloudStatus: CloudSyncStatusInfo
  onSelectChannel: (channelId: ChatChannelId) => void
  onSelectWorkspaceView: (view: WorkspaceView) => void
  onSyncNow: () => Promise<void> | void
}

const CHANNEL_AVATAR_STYLES: Record<ChatChannelId, string> = {
  accountant: "bg-[var(--wa-blue)] text-white",
  calculator: "bg-[#40dc5d] text-white",
  analyst: "bg-[#5856d6] text-white",
  advisor: "bg-[#ff9500] text-white",
}

export function ChannelAvatar({
  channelId,
  size = "md",
}: {
  channelId: ChatChannelId
  size?: "sm" | "md" | "lg"
}) {
  const box =
    size === "sm"
      ? "w-9 h-9"
      : size === "lg"
        ? "w-[52px] h-[52px]"
        : "w-11 h-11"
  const iconSize = size === "sm" ? "w-[18px] h-[18px]" : size === "lg" ? "w-6 h-6" : "w-5 h-5"

  const icon =
    channelId === "accountant" ? (
      <BookOpen className={iconSize} strokeWidth={2} />
    ) : channelId === "calculator" ? (
      <Calculator className={iconSize} strokeWidth={2} />
    ) : channelId === "analyst" ? (
      <BarChart3 className={iconSize} strokeWidth={2} />
    ) : (
      <Compass className={iconSize} strokeWidth={2} />
    )

  return (
    <div
      className={`${box} rounded-full flex items-center justify-center shrink-0 ${CHANNEL_AVATAR_STYLES[channelId]}`}
    >
      {icon}
    </div>
  )
}

export const WhatsAppTabBar: React.FC<{
  activeView: WorkspaceView
  openDebtsCount: number
  missingApiKey: boolean
  onSelectView: (view: WorkspaceView) => void
  className?: string
}> = ({ activeView, missingApiKey, onSelectView, className = "" }) => {
  const tabs: Array<{
    id: WorkspaceView
    label: string
    icon: React.FC<{ className?: string; strokeWidth?: number; fill?: string }>
    badge?: number | null
    badgeTone?: "red" | "blue"
  }> = [
    {
      id: "chat",
      label: "Chats",
      icon: MessageCircle,
    },
    {
      id: "database",
      label: "Database",
      icon: Database,
    },
    {
      id: "settings",
      label: "Settings",
      icon: Settings,
      badge: missingApiKey ? 1 : null,
      badgeTone: "red",
    },
  ]

  return (
    <nav
      aria-label="Primary navigation"
      className={`bg-[var(--wa-tabbar)] md:bg-[var(--wa-chrome)] border-t-[0.5px] border-[var(--wa-bar-border)] safe-pb-tab md:pb-0 md:h-[58px] shrink-0 select-none ${className}`}
    >
      <div className="grid grid-cols-3 h-[48px] pt-1 md:h-full md:pt-0">
        {tabs.map((tab) => {
          const Icon = tab.icon
          const active = activeView === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectView(tab.id)}
              className="flex flex-col items-center justify-center gap-0.5 cursor-pointer transition-colors"
            >
              <span className="relative inline-flex items-center justify-center">
                <Icon
                  className={`w-[23px] h-[23px] ${active ? "text-[var(--wa-blue)]" : "text-[var(--wa-muted)]"}`}
                  strokeWidth={active ? 2.1 : 1.75}
                  fill={active && tab.id === "chat" ? "currentColor" : "none"}
                />
                {tab.badge ? (
                  <span
                    className={`absolute -top-1 -right-2.5 min-w-[17px] h-[17px] px-1 rounded-full text-[11px] font-medium text-white flex items-center justify-center leading-none ${
                      tab.badgeTone === "red" ? "bg-[var(--wa-red)]" : "bg-[var(--wa-blue)]"
                    }`}
                  >
                    {tab.badge > 99 ? "99+" : tab.badge}
                  </span>
                ) : null}
              </span>
              <span
                className={`text-[11px] font-medium tracking-[-0.1px] leading-tight ${
                  active ? "text-[var(--wa-blue)]" : "text-[var(--wa-muted)]"
                }`}
              >
                {tab.label}
              </span>
            </button>
          )
        })}
      </div>
    </nav>
  )
}

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso)
    const now = new Date()
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    if (sameDay) {
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })
    }
    const yesterday = new Date(now)
    yesterday.setDate(now.getDate() - 1)
    if (
      d.getFullYear() === yesterday.getFullYear() &&
      d.getMonth() === yesterday.getMonth() &&
      d.getDate() === yesterday.getDate()
    ) {
      return "Yesterday"
    }
    return d.toLocaleDateString([], { day: "2-digit", month: "2-digit", year: "numeric" })
  } catch {
    return ""
  }
}

function getLastMessageForChannel(
  messages: ChatMessage[],
  channelId: ChatChannelId
): ChatMessage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (getMessageChannelId(messages[i]) === channelId) {
      return messages[i]
    }
  }
  return null
}

function getPreviewText(channel: TraceChannelConfig, lastMsg: ChatMessage | null): string {
  if (!lastMsg) return channel.shortSubtitle
  if (lastMsg.voiceMeta) {
    return `Voice message (${formatVoiceDuration(lastMsg.voiceMeta.durationSec)})`
  }
  if (channel.id === "calculator" && lastMsg.calcMeta) {
    return `${lastMsg.calcMeta.rawExpression} = ${lastMsg.calcMeta.formattedResult}`
  }
  const clean = lastMsg.content.replace(/\s+/g, " ").trim()
  if (!clean) return lastMsg.error ? lastMsg.error : channel.shortSubtitle
  return clean
}

export const ChannelSidebar: React.FC<ChannelSidebarProps> = ({
  mode,
  activeView,
  activeChannel,
  messages,
  streamingChannels,
  balancesByCurrency,
  openDebtsCount,
  missingApiKey,
  isOnline,
  cloudStatus,
  onSelectChannel,
  onSelectWorkspaceView,
  onSyncNow,
}) => {
  const [search, setSearch] = useState("")
  const [pullPx, setPullPx] = useState(0)
  const [pullRefreshing, setPullRefreshing] = useState(false)
  const listScrollRef = useRef<HTMLDivElement | null>(null)
  const pullTouchRef = useRef<{
    startX: number
    startY: number
    active: boolean
    locked: "none" | "pull" | "ignore"
  } | null>(null)
  const pullPxRef = useRef(0)
  const isMobileList = mode === "mobile-list"

  const updatePullPx = (next: number) => {
    pullPxRef.current = next
    setPullPx(next)
  }

  const handlePullTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1 || pullRefreshing) return
    const atTop = isMobileList
      ? typeof window !== "undefined" && window.scrollY <= 1
      : (listScrollRef.current?.scrollTop ?? 0) <= 1
    if (!atTop) return
    const t = e.touches[0]
    pullTouchRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      active: true,
      locked: "none",
    }
  }

  const handlePullTouchMove = (e: React.TouchEvent) => {
    const st = pullTouchRef.current
    if (!st || !st.active || e.touches.length !== 1) return
    const t = e.touches[0]
    const dx = t.clientX - st.startX
    const dy = t.clientY - st.startY

    if (st.locked === "none") {
      if (dy > 10 && dy > Math.abs(dx) * 1.35) {
        const atTop = isMobileList
          ? typeof window !== "undefined" && window.scrollY <= 1
          : (listScrollRef.current?.scrollTop ?? 0) <= 1
        if (atTop) {
          st.locked = "pull"
        } else {
          st.locked = "ignore"
          return
        }
      } else if (Math.abs(dx) > 10 || dy < -6) {
        st.locked = "ignore"
        return
      } else {
        return
      }
    }

    if (st.locked === "pull") {
      const clamped = Math.max(0, Math.min(82, (dy - 10) * 0.48))
      updatePullPx(clamped)
    }
  }

  const handlePullTouchEnd = () => {
    const st = pullTouchRef.current
    pullTouchRef.current = null
    const distance = pullPxRef.current
    if (!st || st.locked !== "pull") {
      if (distance > 0) updatePullPx(0)
      return
    }
    if (distance >= 50) {
      setPullRefreshing(true)
      updatePullPx(46)
      const started = Date.now()
      void Promise.resolve(onSyncNow()).finally(() => {
        const wait = Math.max(0, 420 - (Date.now() - started))
        window.setTimeout(() => {
          setPullRefreshing(false)
          updatePullPx(0)
        }, wait)
      })
    } else {
      updatePullPx(0)
    }
  }

  // Always preserve fixed order (Accountant #1); search filters by name, subtitle, or message content
  const visibleChannels = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return TRACE_CHANNELS
    return TRACE_CHANNELS.filter((ch) => {
      if (ch.name.toLowerCase().includes(q) || ch.shortSubtitle.toLowerCase().includes(q)) {
        return true
      }
      return messages.some(
        (m) => getMessageChannelId(m) === ch.id && m.content.toLowerCase().includes(q)
      )
    })
  }, [search, messages])

  const renderSyncPill = () => {
    if (cloudStatus.enabled) {
      if (cloudStatus.state === "offline_readonly") {
        return (
          <span className="inline-flex items-center gap-1 text-[14px] text-[#b45309] font-medium">
            <Lock className="w-3.5 h-3.5" />
            <span>Offline</span>
          </span>
        )
      }
      if (cloudStatus.state === "syncing") {
        return (
          <span className="inline-flex items-center gap-1 text-[14px] text-[var(--wa-blue)]">
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            <span>Syncing...</span>
          </span>
        )
      }
      if (cloudStatus.state === "error") {
        return (
          <button
            type="button"
            onClick={() => onSelectWorkspaceView("settings")}
            className="inline-flex items-center gap-1 text-[14px] text-[var(--wa-red)] cursor-pointer"
          >
            <CloudOff className="w-3.5 h-3.5" />
            <span>Sync Error</span>
          </button>
        )
      }
      return (
        <button
          type="button"
          onClick={() => void onSyncNow()}
          title={cloudStatus.encrypted ? "Encrypted cloud sync — tap to refresh" : "Tap to sync"}
          className="inline-flex items-center gap-1 text-[15px] text-[var(--wa-blue)] hover:opacity-80 cursor-pointer"
        >
          {cloudStatus.encrypted && <ShieldCheck className="w-4 h-4" />}
          <span>{cloudStatus.encrypted ? "Synced" : "Sync"}</span>
        </button>
      )
    }

    if (!isOnline) {
      return (
        <span className="inline-flex items-center gap-1 text-[14px] text-[var(--wa-muted)]">
          <WifiOff className="w-3.5 h-3.5" />
          <span>Offline</span>
        </span>
      )
    }

    return (
      <span className="text-[15px] text-[var(--wa-blue)] font-medium">Trace</span>
    )
  }

  return (
    <aside
      aria-label="Chats"
      onTouchStart={handlePullTouchStart}
      onTouchMove={handlePullTouchMove}
      onTouchEnd={handlePullTouchEnd}
      onTouchCancel={handlePullTouchEnd}
      className={
        isMobileList
          ? "flex-1 flex flex-col min-h-0 w-full bg-[var(--wa-list-bg)]"
          : "hidden md:flex md:flex-col w-[340px] lg:w-[380px] shrink-0 border-e border-[var(--wa-divider)] bg-[var(--wa-list-bg)] min-h-0 select-none"
      }
    >
      {/* Mobile Fixed Opaque Top Bar (iOS 26 no-blur rule) */}
      {isMobileList && (
        <header className="ios-fixed-header bg-[var(--wa-chrome)] border-b border-[var(--wa-divider)]">
          <div className="w-full px-4 flex items-center justify-between gap-2">
            {renderSyncPill()}

            {balancesByCurrency.length > 0 ? (
              <button
                type="button"
                onClick={() => onSelectWorkspaceView("database")}
                className="text-[14px] font-medium text-[var(--wa-blue)] hover:opacity-80 tabular-nums cursor-pointer truncate max-w-[60%]"
                dir="ltr"
                title="Open Database ledger"
              >
                {formatMoney(balancesByCurrency[0].total, balancesByCurrency[0].currency)}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onSelectWorkspaceView("database")}
                className="text-[15px] text-[var(--wa-blue)] hover:opacity-80 cursor-pointer"
              >
                Ledger
              </button>
            )}
          </div>
        </header>
      )}

      {/* WhatsApp iOS Large 'Chats' Title + Search + Pull-to-Refresh Indicator */}
      <div className={`bg-[var(--wa-list-bg)] shrink-0 ${isMobileList ? "ios-header-offset" : ""}`}>
        {(pullPx > 0 || pullRefreshing) && (
          <div
            className="flex items-center justify-center gap-2 overflow-hidden text-[13px] font-medium text-[var(--wa-muted)]"
            style={{
              height: `${pullRefreshing ? 46 : pullPx}px`,
              transition: pullTouchRef.current?.locked === "pull" ? "none" : "height 200ms ease-out",
            }}
          >
            <RefreshCw
              className={`w-4 h-4 text-[var(--wa-blue)] ${pullRefreshing ? "animate-spin" : ""}`}
              style={
                !pullRefreshing
                  ? { transform: `rotate(${Math.min(360, pullPx * 5.2)}deg)` }
                  : undefined
              }
            />
            <span>
              {pullRefreshing
                ? "Syncing..."
                : pullPx >= 50
                  ? "Release to sync"
                  : "Pull to sync"}
            </span>
          </div>
        )}
        {!isMobileList && (
          <div className="px-4 pt-2.5 pb-1 flex items-center justify-between gap-2 min-h-[38px]">
            {renderSyncPill()}

            {balancesByCurrency.length > 0 ? (
              <button
                type="button"
                onClick={() => onSelectWorkspaceView("database")}
                className="text-[14px] font-medium text-[var(--wa-blue)] hover:opacity-80 tabular-nums cursor-pointer truncate max-w-[60%]"
                dir="ltr"
                title="Open Database ledger"
              >
                {formatMoney(balancesByCurrency[0].total, balancesByCurrency[0].currency)}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onSelectWorkspaceView("database")}
                className="text-[15px] text-[var(--wa-blue)] hover:opacity-80 cursor-pointer"
              >
                Ledger
              </button>
            )}
          </div>
        )}

        <div className={`px-4 pb-2 ${isMobileList ? "pt-3" : ""}`}>
          <h1 className="text-[32px] sm:text-[34px] font-bold tracking-[-0.5px] leading-[1.1] text-[var(--wa-ink)]">
            Chats
          </h1>
        </div>

        {/* Exact Figma Search Pill (#F0EDF1, radius 9px) */}
        <div className="px-4 pb-3">
          <div className="flex items-center gap-2 bg-[var(--wa-search)] rounded-[9px] px-2.5 py-[6px]">
            <Search className="w-4 h-4 text-[var(--wa-muted)] shrink-0" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search"
              className="flex-1 min-w-0 bg-transparent text-[16px] text-[var(--wa-ink)] placeholder:text-[var(--wa-muted)] outline-none leading-[1.3]"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="text-[var(--wa-muted)] hover:text-[var(--wa-ink)] cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Fixed-Order Chats List (Accountant ALWAYS stays #1) */}
      <div
        ref={listScrollRef}
        className={`flex-1 md:overflow-y-auto border-t border-[var(--wa-divider)] ${isMobileList ? "pb-[76px]" : ""}`}
      >
        {visibleChannels.length === 0 ? (
          <div className="px-6 py-10 text-center text-[15px] text-[var(--wa-muted)]">
            No chats match "{search}".
          </div>
        ) : (
          visibleChannels.map((channel) => {
            const isSelected = activeView === "chat" && activeChannel === channel.id && !isMobileList
            const isStreaming = streamingChannels.has(channel.id)
            const lastMsg = getLastMessageForChannel(messages, channel.id)
            const preview = isStreaming ? "typing..." : getPreviewText(channel, lastMsg)
            const lastFromUser = !isStreaming && lastMsg?.role === "user"

            return (
              <button
                key={channel.id}
                type="button"
                onClick={() => onSelectChannel(channel.id)}
                className={`w-full ps-4 flex items-center gap-3 text-left transition-colors cursor-pointer ${
                  isSelected ? "bg-[var(--wa-surface-active)]" : "bg-[var(--wa-list-bg)] hover:bg-[var(--wa-surface-hover)] active:bg-[var(--wa-search)]"
                }`}
              >
                <ChannelAvatar channelId={channel.id} size="lg" />

                {/* Inset divider aligned under text — classic WhatsApp iOS */}
                <div className="flex-1 min-w-0 py-3 pe-4 border-b border-[var(--wa-divider)] min-h-[76px] flex flex-col justify-center gap-0.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[17px] font-semibold tracking-[-0.35px] text-[var(--wa-ink)] truncate">
                        {channel.name}
                      </span>
                      {channel.badge && (
                        <span className="text-[11px] font-medium px-1.5 py-[1px] rounded-full bg-[var(--wa-search)] text-[var(--wa-muted)] shrink-0">
                          {channel.id === "calculator" ? "Local" : "Read-only"}
                        </span>
                      )}
                    </div>

                    {isStreaming ? (
                      <span className="text-[13px] font-medium text-[var(--wa-blue)] shrink-0">
                        now
                      </span>
                    ) : lastMsg ? (
                      <span
                        className={`text-[14px] tracking-[-0.2px] shrink-0 tabular-nums ${
                          isSelected ? "text-[var(--wa-blue)]" : "text-[var(--wa-muted)]"
                        }`}
                      >
                        {formatShortTime(lastMsg.createdAt)}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex items-start gap-1 min-w-0">
                    {lastFromUser && (
                      <CheckCheck className="w-[15px] h-[15px] text-[var(--wa-blue)] shrink-0 mt-[3px]" />
                    )}
                    <p
                      dir="auto"
                      lang={hasArabic(preview) ? "ar" : undefined}
                      className={`text-[15px] leading-[1.3] line-clamp-2 break-words flex-1 min-w-0 ${
                        hasArabic(preview) ? "font-arabic" : ""
                      } ${isStreaming ? "text-[var(--wa-blue)] font-medium" : "text-[var(--wa-muted)]"}`}
                    >
                      {preview}
                    </p>
                  </div>
                </div>
              </button>
            )
          })
        )}
      </div>

      {/* Desktop Left Sidebar Bottom Tab Bar (Mobile tab bar is rendered by App.tsx) */}
      {!isMobileList && (
        <WhatsAppTabBar
          activeView={activeView}
          openDebtsCount={openDebtsCount}
          missingApiKey={missingApiKey}
          onSelectView={onSelectWorkspaceView}
        />
      )}
    </aside>
  )
}

export default React.memo(ChannelSidebar)

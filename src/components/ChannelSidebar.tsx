import React from "react"
import {
  BarChart3,
  BookOpen,
  Calculator,
  ChevronRight,
  Compass,
  Database,
  Loader2,
  Settings,
} from "lucide-react"
import { getMessageChannelId, TRACE_CHANNELS, type TraceChannelConfig } from "@/ai/channels"
import { formatMoney } from "@/lib/rtl"
import type { ChatChannelId, ChatMessage } from "@/types"

export type WorkspaceView = "chat" | "database" | "settings"

interface ChannelSidebarProps {
  mode: "desktop-sidebar" | "mobile-list"
  activeView: WorkspaceView
  activeChannel: ChatChannelId
  messages: ChatMessage[]
  streamingChannels: Set<ChatChannelId>
  balancesByCurrency: Array<{ currency: string; total: number; accountCount: number }>
  accountCount: number
  openDebtsCount: number
  defaultCurrency: string | null
  onSelectChannel: (channelId: ChatChannelId) => void
  onSelectWorkspaceView?: (view: "database" | "settings") => void
}

export function ChannelIcon({
  channelId,
  className = "w-4 h-4",
}: {
  channelId: ChatChannelId
  className?: string
}) {
  switch (channelId) {
    case "accountant":
      return <BookOpen className={className} />
    case "calculator":
      return <Calculator className={className} />
    case "analyst":
      return <BarChart3 className={className} />
    case "advisor":
      return <Compass className={className} />
  }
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
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    }
    return d.toLocaleDateString([], { month: "short", day: "numeric" })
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
  if (channel.id === "calculator" && lastMsg.calcMeta) {
    return `${lastMsg.calcMeta.rawExpression} = ${lastMsg.calcMeta.formattedResult}`
  }
  const clean = lastMsg.content.replace(/\s+/g, " ").trim()
  if (!clean) return lastMsg.error ? lastMsg.error : channel.shortSubtitle
  return clean.length > 56 ? `${clean.slice(0, 56)}...` : clean
}

export const ChannelSidebar: React.FC<ChannelSidebarProps> = ({
  mode,
  activeView,
  activeChannel,
  messages,
  streamingChannels,
  balancesByCurrency,
  accountCount,
  openDebtsCount,
  defaultCurrency,
  onSelectChannel,
  onSelectWorkspaceView,
}) => {
  const isMobileList = mode === "mobile-list"

  return (
    <aside
      aria-label="Trace chats and workspace"
      className={
        isMobileList
          ? "flex-1 flex flex-col min-h-0 w-full bg-white"
          : "hidden md:flex md:flex-col w-72 lg:w-80 shrink-0 border-e border-neutral-200 bg-neutral-50/50 min-h-0 select-none"
      }
    >
      {/* Compact Net Worth Strip */}
      <div className="px-4 py-3 border-b border-neutral-200 bg-white space-y-1 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <span className="font-departure text-[10px] uppercase tracking-[0.14em] text-neutral-400">
            NET LEDGER
          </span>
          <span className="font-departure text-[10px] uppercase tracking-wider text-neutral-500">
            CUR: <strong className="text-neutral-900">{defaultCurrency ?? "UNSET"}</strong>
          </span>
        </div>
        {balancesByCurrency.length === 0 ? (
          <p className="font-departure text-xs text-neutral-500">0 ACCOUNTS</p>
        ) : (
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            {balancesByCurrency.map((item) => (
              <span
                key={item.currency}
                className="font-departure text-sm font-bold text-neutral-950 tabular-nums"
                dir="ltr"
              >
                {formatMoney(item.total, item.currency)}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Fixed-Order Chats List (Accountant ALWAYS pinned #1) */}
      <div className="flex-1 overflow-y-auto">
        <div className="px-4 pt-3 pb-1.5 flex items-center justify-between">
          <span className="font-departure text-[10px] uppercase tracking-[0.14em] text-neutral-400">
            CHATS
          </span>
          <span className="font-departure text-[9px] uppercase tracking-wider text-neutral-400">
            FIXED ORDER
          </span>
        </div>

        <div className="divide-y divide-neutral-200/70 border-t border-b border-neutral-200/70">
          {TRACE_CHANNELS.map((channel) => {
            const isSelected = activeView === "chat" && activeChannel === channel.id && !isMobileList
            const isStreaming = streamingChannels.has(channel.id)
            const lastMsg = getLastMessageForChannel(messages, channel.id)
            const preview = isStreaming ? "Replying..." : getPreviewText(channel, lastMsg)

            return (
              <button
                key={channel.id}
                type="button"
                onClick={() => onSelectChannel(channel.id)}
                className={`w-full px-3.5 py-3 flex items-start gap-3 text-left transition-colors cursor-pointer ${
                  isSelected
                    ? "bg-white border-s-2 border-[#0052ff]"
                    : "bg-transparent hover:bg-white/90 border-s-2 border-transparent"
                }`}
              >
                <div
                  className={`w-9 h-9 border flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                    isSelected
                      ? "bg-[#0052ff] border-[#0038b8] text-white"
                      : channel.id === "accountant"
                        ? "bg-neutral-950 border-neutral-950 text-white"
                        : "bg-white border-neutral-300 text-neutral-700"
                  }`}
                >
                  <ChannelIcon channelId={channel.id} className="w-4 h-4" />
                </div>

                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`font-display text-sm font-bold truncate ${
                          isSelected ? "text-[#0052ff]" : "text-neutral-950"
                        }`}
                      >
                        {channel.name}
                      </span>
                      {channel.badge && (
                        <span className="font-departure text-[8px] uppercase tracking-wider px-1 py-0.5 bg-neutral-100 border border-neutral-200 text-neutral-500 shrink-0">
                          {channel.badge}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {isStreaming ? (
                        <Loader2 className="w-3 h-3 text-[#0052ff] animate-spin" />
                      ) : lastMsg ? (
                        <span className="font-departure text-[9px] text-neutral-400">
                          {formatShortTime(lastMsg.createdAt)}
                        </span>
                      ) : null}
                      {isMobileList && <ChevronRight className="w-3.5 h-3.5 text-neutral-400" />}
                    </div>
                  </div>

                  <p
                    className={`text-xs truncate ${
                      isStreaming ? "text-[#0052ff] font-medium" : "text-neutral-500"
                    }`}
                  >
                    {preview}
                  </p>
                </div>
              </button>
            )
          })}
        </div>
      </div>

      {/* Desktop-Only Workspace Navigation pinned at bottom of sidebar (Database + Settings) */}
      {!isMobileList && onSelectWorkspaceView && (
        <div className="border-t border-neutral-200 bg-white p-2 space-y-1 shrink-0">
          <p className="px-2 pt-1 pb-0.5 font-departure text-[9px] uppercase tracking-[0.14em] text-neutral-400">
            WORKSPACE
          </p>

          <button
            type="button"
            onClick={() => onSelectWorkspaceView("database")}
            className={`w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer border ${
              activeView === "database"
                ? "bg-[#0052ff] border-[#0038b8] text-white"
                : "bg-white border-transparent hover:border-neutral-200 hover:bg-neutral-50 text-neutral-800"
            }`}
          >
            <span className="inline-flex items-center gap-2 font-departure text-[11px] uppercase tracking-wider font-bold">
              <Database className="w-3.5 h-3.5 shrink-0" />
              <span>DATABASE</span>
            </span>
            <span
              className={`font-departure text-[9px] uppercase tracking-wider ${
                activeView === "database" ? "text-white/85" : "text-neutral-400"
              }`}
            >
              {accountCount} ACC{openDebtsCount > 0 ? ` · ${openDebtsCount} DEBT` : ""}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onSelectWorkspaceView("settings")}
            className={`w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer border ${
              activeView === "settings"
                ? "bg-[#0052ff] border-[#0038b8] text-white"
                : "bg-white border-transparent hover:border-neutral-200 hover:bg-neutral-50 text-neutral-800"
            }`}
          >
            <span className="inline-flex items-center gap-2 font-departure text-[11px] uppercase tracking-wider font-bold">
              <Settings className="w-3.5 h-3.5 shrink-0" />
              <span>SETTINGS</span>
            </span>
          </button>
        </div>
      )}
    </aside>
  )
}

export default ChannelSidebar

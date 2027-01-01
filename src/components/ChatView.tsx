import React, { useEffect, useRef, useState } from "react"
import {
  AlertCircle,
  Brain,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Lock,
  RotateCcw,
  Send,
  Settings,
  Square,
  Terminal,
  Trash2,
  UserCheck,
} from "lucide-react"
import type { CloudSyncStatusInfo, TraceSqliteEngine } from "@/db/sqliteEngine"
import { getMessageChannelId, type TraceChannelConfig } from "@/ai/channels"
import { runAccountantTurn } from "@/ai/deepseekClient"
import { detectDirection, formatMoney, hasArabic } from "@/lib/rtl"
import { loadSettings, updateSettings } from "@/lib/storage"
import type { AccountRow, AppSettings, ChatChannelId, ChatMessage, ToolExecutionReceipt } from "@/types"
import { ChannelAvatar } from "./ChannelSidebar"
import MarkdownContent from "./MarkdownContent"

interface ChatViewProps {
  channel: TraceChannelConfig
  isVisible: boolean
  engine: TraceSqliteEngine
  settings: AppSettings
  accounts: AccountRow[]
  balancesByCurrency: Array<{ currency: string; total: number; accountCount: number }>
  cloudStatus: CloudSyncStatusInfo
  messages: ChatMessage[]
  readOnlyOffline?: boolean
  onChannelMessagesChange: (
    channelId: ChatChannelId,
    nextChannelMessages: ChatMessage[],
    options?: { skipCloudSync?: boolean }
  ) => void
  onCloudPulled?: () => Promise<void>
  onStreamingChange?: (channelId: ChatChannelId, streaming: boolean) => void
  onOpenSettings: () => void
  onOpenDatabase: () => void
  onMobileBack?: () => void
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
  } catch {
    return ""
  }
}

function formatDayLabel(iso: string): string {
  try {
    const d = new Date(iso)
    const now = new Date()
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    const startOfMsg = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    const diffDays = Math.round((startOfToday - startOfMsg) / 86400000)
    if (diffDays === 0) return "Today"
    if (diffDays === 1) return "Yesterday"
    return d.toLocaleDateString([], {
      weekday: "short",
      month: "short",
      day: "numeric",
      ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
    })
  } catch {
    return "Today"
  }
}

function getDayKey(iso: string): string {
  try {
    const d = new Date(iso)
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
  } catch {
    return iso.slice(0, 10)
  }
}

const ToolReceiptCard: React.FC<{
  receipt: ToolExecutionReceipt
  onUndo?: (snapshotId: string, receiptId: string) => Promise<void>
  undoingId: string | null
}> = ({ receipt, onUndo, undoingId }) => {
  const [expanded, setExpanded] = useState(false)
  const isError = receipt.status === "error"
  const isProfile = receipt.toolName === "update_user_profile"

  return (
    <div
      className={`rounded-[8px] border text-[12px] ${
        isError
          ? "border-[#f12634]/30 bg-[#f12634]/[0.05]"
          : receipt.mutatedDb
            ? "border-[#e7e4e8] bg-white"
            : isProfile
              ? "border-[#0e7ef8]/30 bg-[#0e7ef8]/[0.04]"
              : "border-[#e7e4e8] bg-white"
      }`}
    >
      <div className="px-2.5 py-2 flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-start gap-1.5 text-left min-w-0 flex-1 cursor-pointer"
        >
          <span className="pt-0.5 shrink-0 text-[#838189]">
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </span>
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-[5px] ${
                  isError
                    ? "bg-[#f12634] text-white"
                    : receipt.mutatedDb
                      ? "bg-[#333034] text-white"
                      : isProfile
                        ? "bg-[#0e7ef8] text-white"
                        : "bg-[#f0edf1] text-[#333034]"
                }`}
              >
                {receipt.toolName.replace(/_/g, " ")}
              </span>
              {receipt.mutatedDb && !isError && (
                <span className="text-[10px] font-medium text-[#1b8f3a] inline-flex items-center gap-0.5">
                  <Check className="w-3 h-3" />
                  {receipt.undone ? "Reverted" : "Saved"}
                </span>
              )}
              {isProfile && !isError && (
                <span className="text-[10px] font-medium text-[#0e7ef8] inline-flex items-center gap-0.5">
                  <UserCheck className="w-3 h-3" />
                  Settings updated
                </span>
              )}
            </div>
            <p className={`text-[12.5px] leading-snug ${isError ? "text-[#d91e2b]" : "text-[#333034]"}`}>
              {receipt.summary}
            </p>
            {receipt.balanceChange && (
              <p className="text-[11.5px] text-[#838189] tabular-nums" dir="ltr">
                {formatMoney(receipt.balanceChange.before, receipt.balanceChange.currency)} →{" "}
                <span className="text-[#333034] font-semibold">
                  {formatMoney(receipt.balanceChange.after, receipt.balanceChange.currency)}
                </span>{" "}
                <span
                  className={
                    receipt.balanceChange.delta >= 0 ? "text-[#1b8f3a]" : "text-[#333034]"
                  }
                >
                  ({formatMoney(receipt.balanceChange.delta, receipt.balanceChange.currency, true)})
                </span>
              </p>
            )}
            {receipt.reason && (
              <p className="text-[11.5px] text-[#838189] leading-snug">{receipt.reason}</p>
            )}
          </div>
        </button>

        {receipt.mutatedDb && receipt.snapshotId && !receipt.undone && onUndo && (
          <button
            type="button"
            disabled={undoingId === receipt.id}
            onClick={() => onUndo(receipt.snapshotId!, receipt.id)}
            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-full border border-[#0e7ef8]/40 bg-[#0e7ef8]/[0.06] hover:bg-[#0e7ef8] hover:text-white text-[11px] font-medium text-[#0e7ef8] transition-colors cursor-pointer disabled:opacity-50"
            title="Undo this change"
          >
            {undoingId === receipt.id ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <RotateCcw className="w-3 h-3" />
            )}
            <span>Undo</span>
          </button>
        )}
      </div>

      {expanded && (
        <div
          className="px-2.5 py-2 border-t border-[#e7e4e8] bg-[#f7f4f8]/60 rounded-b-[8px] space-y-1.5 text-[11px]"
          dir="ltr"
        >
          {receipt.errorMessage && <p className="text-[#d91e2b]">{receipt.errorMessage}</p>}
          {receipt.sql && (
            <pre className="p-2 rounded-[6px] bg-white border border-[#e7e4e8] font-mono text-[11px] overflow-x-auto whitespace-pre-wrap text-[#333034]">
              {receipt.sql}
            </pre>
          )}
          {receipt.rawArgs && (
            <pre className="p-2 rounded-[6px] bg-white border border-[#e7e4e8] font-mono text-[10.5px] overflow-x-auto whitespace-pre-wrap text-[#838189]">
              {JSON.stringify(receipt.rawArgs, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

const ThinkingTraceBlock: React.FC<{
  toolReceipts?: ToolExecutionReceipt[]
  isLive?: boolean
  liveToolStatus?: string | null
  onUndo?: (snapshotId: string, receiptId: string) => Promise<void>
  undoingId?: string | null
}> = ({
  toolReceipts = [],
  isLive = false,
  liveToolStatus = null,
  onUndo,
  undoingId = null,
}) => {
  const [open, setOpen] = useState(false)
  const hasTools = toolReceipts.length > 0

  if (!hasTools && !liveToolStatus) return null

  const writeCount = toolReceipts.filter((r) => r.mutatedDb && r.status === "success" && !r.undone).length
  const errorCount = toolReceipts.filter((r) => r.status === "error").length
  const profileUpdated = toolReceipts.some(
    (r) => r.toolName === "update_user_profile" && r.status === "success"
  )

  return (
    <div className="mb-1.5 rounded-[9px] bg-[#f4f2fa] border border-[#e7e4e8] overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left cursor-pointer hover:bg-[#ece8f6]/70 transition-colors"
      >
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0 text-[11.5px]">
          <span className="inline-flex items-center gap-1 font-medium text-[#333034]">
            <Brain className="w-3.5 h-3.5 text-[#0e7ef8] shrink-0" />
            <span>{isLive ? "Working..." : "Thinking"}</span>
          </span>

          {hasTools && (
            <span className="text-[#838189]">
              · {toolReceipts.length} {toolReceipts.length === 1 ? "action" : "actions"}
            </span>
          )}

          {writeCount > 0 && (
            <span className="text-[#1b8f3a] font-medium inline-flex items-center gap-0.5">
              <Check className="w-3 h-3" />
              {writeCount} saved
            </span>
          )}

          {profileUpdated && (
            <span className="text-[#0e7ef8] font-medium inline-flex items-center gap-0.5">
              <UserCheck className="w-3 h-3" />
              synced
            </span>
          )}

          {errorCount > 0 && (
            <span className="text-[#f12634] font-medium">
              · {errorCount} {errorCount === 1 ? "error" : "errors"}
            </span>
          )}

          {isLive && liveToolStatus && (
            <span className="text-[#0e7ef8] inline-flex items-center gap-1">
              <Terminal className="w-3 h-3" />
              {liveToolStatus}
            </span>
          )}
        </div>

        {open ? (
          <ChevronDown className="w-3.5 h-3.5 text-[#838189] shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-[#838189] shrink-0" />
        )}
      </button>

      {open && (
        <div className="p-2 border-t border-[#e7e4e8] space-y-1.5">
          {hasTools &&
            toolReceipts.map((rcpt) => (
              <ToolReceiptCard
                key={rcpt.id}
                receipt={rcpt}
                onUndo={onUndo}
                undoingId={undoingId}
              />
            ))}

          {isLive && liveToolStatus && (
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#0e7ef8] px-1 pt-0.5">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>{liveToolStatus}</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export const ChatView: React.FC<ChatViewProps> = ({
  channel,
  isVisible,
  engine,
  settings,
  balancesByCurrency,
  cloudStatus,
  messages,
  readOnlyOffline = false,
  onChannelMessagesChange,
  onCloudPulled,
  onStreamingChange,
  onOpenSettings,
  onOpenDatabase,
  onMobileBack,
}) => {
  const [input, setInput] = useState("")
  const [isStreaming, setIsStreaming] = useState(false)
  const [liveContent, setLiveContent] = useState("")
  const [liveToolStatus, setLiveToolStatus] = useState<string | null>(null)
  const [liveReceipts, setLiveReceipts] = useState<ToolExecutionReceipt[]>([])
  const [undoingId, setUndoingId] = useState<string | null>(null)
  const [undoBanner, setUndoBanner] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)

  const abortRef = useRef<AbortController | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const inputHasArabic = hasArabic(input)

  useEffect(() => {
    if (!isVisible) return
    bottomRef.current?.scrollIntoView({ behavior: "smooth" })
  }, [isVisible, messages.length, liveContent, liveReceipts.length, liveToolStatus])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.min(el.scrollHeight, 130)}px`
  }, [input])

  const handleToggleThink = () => {
    updateSettings({ thinkingEnabled: !settings.thinkingEnabled })
  }

  const handleUndoReceipt = async (snapshotId: string, receiptId: string) => {
    setUndoingId(receiptId)
    setUndoBanner(null)
    try {
      const res = await engine.undoSnapshot(snapshotId)
      const updated = messages.map((msg) => {
        if (!msg.toolReceipts) return msg
        return {
          ...msg,
          toolReceipts: msg.toolReceipts.map((r) =>
            r.id === receiptId ? { ...r, undone: true } : r
          ),
        }
      })
      onChannelMessagesChange(channel.id, updated)
      setUndoBanner(`Reverted: ${res.restoredSummary}`)
      setTimeout(() => setUndoBanner(null), 4000)
    } catch (err) {
      setUndoBanner(err instanceof Error ? err.message : "Failed to revert snapshot.")
    } finally {
      setUndoingId(null)
    }
  }

  const sendMessage = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim()
    if (!text || isStreaming || readOnlyOffline) return

    const userMsg: ChatMessage = {
      id: `msg_${Date.now().toString(36)}_${channel.id}_u`,
      channelId: channel.id,
      role: "user",
      content: text,
      createdAt: new Date().toISOString(),
    }

    // Immediate 0ms display & composer clear before any cloud sync or AI network call
    const optimisticMessages = [...messages, userMsg]
    if (!overrideText) setInput("")
    onChannelMessagesChange(channel.id, optimisticMessages, { skipCloudSync: true })

    setIsStreaming(true)
    onStreamingChange?.(channel.id, true)
    setLiveContent("")
    setLiveToolStatus(null)
    setLiveReceipts([])

    const controller = new AbortController()
    abortRef.current = controller

    const accumulatedReceipts: ToolExecutionReceipt[] = []
    let streamedContent = ""
    let streamedReasoning = ""
    let basePriorMessages = messages
    let currentMessages = optimisticMessages
    let effectiveSettings = settings

    try {
      if (engine.isCloudEnabled() && engine.isOnline()) {
        try {
          const syncRes = await engine.syncWithCloud("auto")
          if (syncRes.action === "pulled") {
            const pulledAll = await engine.getPersistence().loadChatMessages()
            const pulledForChannel = pulledAll.filter(
              (m) => getMessageChannelId(m) === channel.id && m.id !== userMsg.id
            )
            basePriorMessages = pulledForChannel
            currentMessages = [...pulledForChannel, userMsg]
            if (onCloudPulled) {
              await onCloudPulled()
            }
            onChannelMessagesChange(channel.id, currentMessages, { skipCloudSync: true })
            effectiveSettings = loadSettings()
          }
        } catch {
          // Let write guard surface cloud errors if needed
        }
      }

      const result = await runAccountantTurn({
        channelId: channel.id,
        userInput: text,
        priorMessages: basePriorMessages,
        settings: effectiveSettings,
        engine,
        signal: controller.signal,
        callbacks: {
          onReasoningDelta: (full) => {
            streamedReasoning = full
          },
          onContentDelta: (full) => {
            streamedContent = full
            setLiveContent(full)
          },
          onToolStart: (toolName) =>
            setLiveToolStatus(`Running ${toolName.replace(/_/g, " ")}...`),
          onToolReceipt: (receipt) => {
            accumulatedReceipts.push(receipt)
            setLiveReceipts([...accumulatedReceipts])
            setLiveToolStatus(null)
          },
        },
      })

      const assistantMsg: ChatMessage = {
        id: `msg_${Date.now().toString(36)}_${channel.id}_a`,
        channelId: channel.id,
        role: "assistant",
        content: result.content,
        reasoningContent: result.reasoningContent || undefined,
        toolReceipts: result.toolReceipts.length > 0 ? result.toolReceipts : undefined,
        apiTurnMessages: result.apiTurnMessages,
        createdAt: new Date().toISOString(),
      }
      onChannelMessagesChange(channel.id, [...currentMessages, assistantMsg])
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError"
      const errText = isAbort
        ? "Stopped."
        : err instanceof Error
          ? err.message
          : "Unexpected error reaching DeepSeek."

      const errorMsg: ChatMessage = {
        id: `msg_${Date.now().toString(36)}_${channel.id}_err`,
        channelId: channel.id,
        role: "assistant",
        content: streamedContent,
        reasoningContent: streamedReasoning || undefined,
        toolReceipts: accumulatedReceipts.length > 0 ? accumulatedReceipts : undefined,
        error: errText,
        createdAt: new Date().toISOString(),
      }
      onChannelMessagesChange(channel.id, [...currentMessages, errorMsg])
    } finally {
      abortRef.current = null
      setIsStreaming(false)
      onStreamingChange?.(channel.id, false)
      setLiveContent("")
      setLiveToolStatus(null)
      setLiveReceipts([])
    }
  }

  const handleStop = () => {
    abortRef.current?.abort()
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      void sendMessage()
    }
  }

  const statusLine = isStreaming
    ? "typing..."
    : readOnlyOffline
      ? "offline · read-only"
      : channel.readOnlyAi
        ? "read-only"
        : "online"

  const privacyNoticeText = cloudStatus.enabled
    ? cloudStatus.encrypted
      ? "Your finances and chats are end-to-end encrypted with your personal key before syncing. Only your devices can read them."
      : "Synced with your private Turso cloud database. Enable end-to-end encryption anytime in Settings."
    : "Your finances stay strictly on this device with no backend server. Only messages you send go directly to DeepSeek."

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full">
      {/* WhatsApp iOS Contact Header (100% Solid #F4F2FA, fixed on mobile, zero blur) */}
      <header className="ios-fixed-header bg-[#f4f2fa] border-b border-[#e7e4e8] shrink-0">
        <div className="w-full px-2 sm:px-4 md:h-[54px] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
            {onMobileBack && (
              <button
                type="button"
                onClick={onMobileBack}
                className="md:hidden inline-flex items-center text-[#0e7ef8] hover:opacity-75 py-1 pe-1 cursor-pointer shrink-0"
                aria-label="Back to Chats"
              >
                <ChevronLeft className="w-7 h-7 -ms-1" strokeWidth={2.2} />
                <span className="text-[16px] -ms-1">Chats</span>
              </button>
            )}

            <ChannelAvatar channelId={channel.id} size="sm" />

            <div className="min-w-0">
              <h2 className="text-[16px] sm:text-[17px] font-semibold tracking-[-0.35px] text-[#333034] leading-tight truncate">
                {channel.name}
              </h2>
              <p
                className={`text-[12px] leading-tight truncate ${
                  isStreaming ? "text-[#0e7ef8] font-medium" : "text-[#838189]"
                }`}
              >
                {statusLine}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {balancesByCurrency.length > 0 && (
              <button
                type="button"
                onClick={onOpenDatabase}
                className="px-2.5 py-1 rounded-full bg-white border border-[#e7e4e8] hover:border-[#0e7ef8] text-[12.5px] font-semibold text-[#333034] hover:text-[#0e7ef8] transition-colors cursor-pointer tabular-nums"
                dir="ltr"
                title="Open Database"
              >
                {formatMoney(balancesByCurrency[0].total, balancesByCurrency[0].currency)}
              </button>
            )}

            {messages.length > 0 && !isStreaming && !readOnlyOffline && (
              confirmClear ? (
                <div className="inline-flex items-center gap-1.5 rounded-full bg-white border border-[#f12634]/40 px-2.5 py-1 text-[12px]">
                  <span className="text-[#f12634] font-medium">Clear?</span>
                  <button
                    type="button"
                    onClick={() => {
                      onChannelMessagesChange(channel.id, [])
                      setConfirmClear(false)
                    }}
                    className="font-semibold text-[#f12634] cursor-pointer"
                  >
                    Yes
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="text-[#838189] cursor-pointer"
                  >
                    No
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="w-8 h-8 rounded-full flex items-center justify-center text-[#0e7ef8] hover:bg-black/[0.05] transition-colors cursor-pointer"
                  title={`Clear ${channel.name} messages`}
                  aria-label={`Clear ${channel.name} messages`}
                >
                  <Trash2 className="w-[18px] h-[18px]" strokeWidth={1.9} />
                </button>
              )
            )}
          </div>
        </div>
      </header>

      {/* Warm WhatsApp Wallpaper Message Canvas (#EFEAE2) — native scroll on mobile */}
      <div className="flex-1 md:overflow-y-auto wa-wallpaper ios-header-offset px-3 sm:px-6 pb-[88px] md:pb-4">
        <div className="max-w-3xl mx-auto pt-3 md:pt-4 space-y-2.5">
          {/* Today pill + Yellow WhatsApp-style Privacy/Encryption Notice (#FFF7BF) */}
          {messages.length === 0 && (
            <div className="flex justify-center">
              <span className="px-3 py-1 rounded-full bg-[#f7f1ec]/95 text-[12px] font-semibold text-[#333034] shadow-[0_1px_1px_rgba(0,0,0,0.08)]">
                Today
              </span>
            </div>
          )}

          <div className="flex justify-center py-1">
            <div className="max-w-[330px] sm:max-w-[400px] px-3.5 py-2 rounded-[10px] bg-[#fff7bf] text-[#333034] text-[12px] leading-[1.4] text-center shadow-[0_1px_1px_rgba(0,0,0,0.09)]">
              <Lock className="w-3 h-3 inline-block -mt-0.5 mr-1 text-[#333034]" />
              <span>{privacyNoticeText}</span>
            </div>
          </div>

          {/* Undo feedback pill */}
          {undoBanner && (
            <div className="flex justify-center">
              <div className="px-3.5 py-1.5 rounded-full bg-white text-[#333034] text-[12.5px] shadow-[0_1px_2px_rgba(0,0,0,0.12)] inline-flex items-center gap-2">
                <span>{undoBanner}</span>
                <button
                  type="button"
                  onClick={() => setUndoBanner(null)}
                  className="text-[#0e7ef8] font-medium cursor-pointer"
                >
                  OK
                </button>
              </div>
            </div>
          )}

          {/* Setup API key banner */}
          {!settings.apiKey && (
            <div className="flex justify-center py-1">
              <div className="w-full max-w-md p-3.5 rounded-[12px] bg-white wa-bubble-shadow flex items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <p className="text-[14px] font-semibold text-[#333034]">Add DeepSeek API Key</p>
                  <p className="text-[12.5px] text-[#838189] leading-snug">
                    Paste your key in Settings to start chatting with {channel.name}.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#0e7ef8] hover:bg-[#0067da] text-white text-[13px] font-medium shrink-0 cursor-pointer transition-colors"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>Settings</span>
                </button>
              </div>
            </div>
          )}

          {/* Empty state floating quick-starter chips */}
          {messages.length === 0 && !isStreaming && channel.starters.length > 0 && (
            <div className="pt-3 space-y-2 max-w-md mx-auto">
              <p className="text-center text-[12px] font-medium text-[#838189]">
                Try asking {channel.name}
              </p>
              <div className="space-y-2">
                {channel.starters.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => {
                      if (settings.apiKey && !readOnlyOffline) {
                        void sendMessage(item.text)
                      } else {
                        setInput(item.text)
                        textareaRef.current?.focus()
                      }
                    }}
                    className="w-full px-3.5 py-2.5 rounded-[12px] bg-white hover:bg-[#f7f4f8] active:bg-[#f0edf1] wa-bubble-shadow text-left transition-colors cursor-pointer"
                  >
                    <p
                      dir={item.rtl ? "rtl" : "ltr"}
                      className={`text-[14.5px] text-[#333034] leading-snug ${
                        item.rtl ? "font-cairo text-right" : "font-sans"
                      }`}
                    >
                      {item.text}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Message Bubbles grouped with Date Pills */}
          {messages.map((msg, idx) => {
            const isUser = msg.role === "user"
            const prevDay = idx > 0 ? getDayKey(messages[idx - 1].createdAt) : null
            const currDay = getDayKey(msg.createdAt)
            const showDayPill = currDay !== prevDay
            const userDir = isUser ? detectDirection(msg.content) : "ltr"

            return (
              <React.Fragment key={msg.id}>
                {showDayPill && (
                  <div className="flex justify-center py-1.5">
                    <span className="px-3 py-1 rounded-full bg-[#f7f1ec]/95 text-[12px] font-semibold text-[#333034] shadow-[0_1px_1px_rgba(0,0,0,0.08)]">
                      {formatDayLabel(msg.createdAt)}
                    </span>
                  </div>
                )}

                {isUser ? (
                  /* Outgoing Green Bubble (#E4FFD5) */
                  <div className="flex justify-end">
                    <div className="max-w-[84%] sm:max-w-[70%] bg-[#e4ffd5] text-[#333034] rounded-[12px] rounded-tr-[4px] px-3 py-1.5 wa-bubble-shadow">
                      <p
                        dir={userDir}
                        className={`text-[15.5px] leading-[1.38] whitespace-pre-wrap break-words ${
                          userDir === "rtl" ? "font-cairo text-right" : "font-sans text-left"
                        }`}
                      >
                        {msg.content}
                      </p>
                      <div className="mt-0.5 flex items-center justify-end gap-1 select-none">
                        <span className="text-[11px] text-[#838189] tabular-nums">
                          {formatTime(msg.createdAt)}
                        </span>
                        <CheckCheck className="w-[15px] h-[15px] text-[#0e7ef8]" />
                      </div>
                    </div>
                  </div>
                ) : (
                  /* Incoming White Bubble (#FFFFFF) */
                  <div className="flex justify-start">
                    <div className="max-w-[88%] sm:max-w-[74%] bg-white text-[#333034] rounded-[12px] rounded-tl-[4px] px-3 py-2 wa-bubble-shadow">
                      {msg.toolReceipts && msg.toolReceipts.length > 0 && (
                        <ThinkingTraceBlock
                          toolReceipts={msg.toolReceipts}
                          onUndo={
                            readOnlyOffline || channel.readOnlyAi ? undefined : handleUndoReceipt
                          }
                          undoingId={undoingId}
                        />
                      )}

                      {msg.content && <MarkdownContent content={msg.content} />}

                      {msg.error && (
                        <div className="mt-1.5 px-2.5 py-2 rounded-[8px] bg-[#f12634]/[0.07] border border-[#f12634]/25 flex items-start gap-2 text-[13px] text-[#c81e2b]">
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>{msg.error}</span>
                        </div>
                      )}

                      <div className="mt-1 flex items-center justify-end select-none">
                        <span className="text-[11px] text-[#838189] tabular-nums">
                          {formatTime(msg.createdAt)}
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </React.Fragment>
            )
          })}

          {/* Live Streaming Incoming White Bubble */}
          {isStreaming && (
            <div className="flex justify-start">
              <div className="max-w-[88%] sm:max-w-[74%] bg-white text-[#333034] rounded-[12px] rounded-tl-[4px] px-3 py-2 wa-bubble-shadow min-w-[110px]">
                {(liveReceipts.length > 0 || liveToolStatus) && (
                  <ThinkingTraceBlock
                    toolReceipts={liveReceipts}
                    isLive
                    liveToolStatus={liveToolStatus}
                  />
                )}

                {liveContent ? (
                  <MarkdownContent content={liveContent} />
                ) : (
                  <div className="flex items-center gap-2 py-0.5 text-[14px] text-[#838189]">
                    <Loader2 className="w-3.5 h-3.5 text-[#0e7ef8] animate-spin" />
                    <span>{settings.thinkingEnabled ? "Thinking..." : "Typing..."}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* WhatsApp iOS Bottom Composer Bar (solid #F4F2FA, fixed bottom on mobile) */}
      <div className="fixed bottom-0 left-0 right-0 z-30 md:static bg-[#f4f2fa] border-t-[0.5px] border-[#c6c3c7] px-2.5 sm:px-4 pt-2 safe-pb shrink-0">
        {readOnlyOffline && (
          <div className="max-w-3xl mx-auto mb-2 px-3 py-1.5 rounded-[10px] bg-[#fff7bf] text-[#333034] flex items-center gap-2 text-[12px]">
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span>Offline read-only mode. Reconnect to send messages (Calculator still works offline).</span>
          </div>
        )}

        <div className="max-w-3xl mx-auto flex items-end gap-2">
          {/* Think toggle pill — ON by default right in the composer */}
          <button
            type="button"
            role="switch"
            aria-checked={settings.thinkingEnabled}
            onClick={handleToggleThink}
            disabled={isStreaming}
            title={
              settings.thinkingEnabled
                ? "Think mode is ON (tap to disable)"
                : "Think mode is OFF (tap to enable)"
            }
            className={`h-[36px] px-2.5 rounded-full inline-flex items-center gap-1 text-[12.5px] font-medium transition-colors cursor-pointer shrink-0 select-none disabled:opacity-50 ${
              settings.thinkingEnabled
                ? "bg-[#0e7ef8] text-white"
                : "bg-white border border-[#c6c3c7] text-[#838189] hover:text-[#333034]"
            }`}
          >
            <Brain className="w-4 h-4 shrink-0" />
            <span className="hidden xs:inline">Think</span>
          </button>

          {/* White Pill Input (#FFFFFF, border #E7E4E8, 16px prevents iOS zoom) */}
          <div className="flex-1 min-w-0 bg-white border border-[#e7e4e8] focus-within:border-[#0e7ef8]/60 rounded-[20px] px-3.5 py-[6px] transition-colors">
            <textarea
              ref={textareaRef}
              rows={1}
              dir="auto"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isStreaming || readOnlyOffline}
              placeholder={readOnlyOffline ? "Offline (read-only)" : "Message"}
              className={`w-full bg-transparent text-[16px] text-[#333034] placeholder:text-[#838189] outline-none resize-none leading-[1.3] max-h-[130px] disabled:cursor-not-allowed ${
                inputHasArabic ? "font-cairo" : "font-sans"
              }`}
            />
          </div>

          {/* Exact Figma Circular #0E7EF8 Send Button / Stop Button */}
          {isStreaming ? (
            <button
              type="button"
              onClick={handleStop}
              aria-label="Stop generation"
              className="w-[36px] h-[36px] rounded-full bg-[#333034] hover:bg-black text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void sendMessage()}
              disabled={!input.trim() || readOnlyOffline}
              aria-label="Send message"
              className="w-[36px] h-[36px] rounded-full bg-[#0e7ef8] hover:bg-[#0067da] disabled:bg-[#c6c3c7] text-white flex items-center justify-center shrink-0 cursor-pointer disabled:cursor-not-allowed transition-colors"
            >
              <Send className="w-[17px] h-[17px] -ms-0.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export default ChatView

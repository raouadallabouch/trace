import React, { useEffect, useRef, useState } from "react"
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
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
import type { TraceSqliteEngine } from "@/db/sqliteEngine"
import { getMessageChannelId, type TraceChannelConfig } from "@/ai/channels"
import { runAccountantTurn } from "@/ai/deepseekClient"
import { formatMoney, hasArabic } from "@/lib/rtl"
import { loadSettings, updateSettings } from "@/lib/storage"
import type { AccountRow, AppSettings, ChatChannelId, ChatMessage, ToolExecutionReceipt } from "@/types"
import { ChannelIcon } from "./ChannelSidebar"
import GlyphButton from "./GlyphButton"
import MarkdownContent from "./MarkdownContent"

interface ChatViewProps {
  channel: TraceChannelConfig
  isVisible: boolean
  engine: TraceSqliteEngine
  settings: AppSettings
  accounts: AccountRow[]
  balancesByCurrency: Array<{ currency: string; total: number; accountCount: number }>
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
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  } catch {
    return ""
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
      className={`border text-xs ${
        isError
          ? "border-red-300 bg-red-50/40"
          : receipt.mutatedDb
            ? "border-neutral-950 bg-neutral-50/70"
            : isProfile
              ? "border-[#0052ff]/40 bg-[#0052ff]/[0.03]"
              : "border-neutral-200 bg-white"
      }`}
    >
      <div className="px-2.5 py-2 flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-start gap-2 text-left min-w-0 flex-1 cursor-pointer"
        >
          <span className="pt-0.5 shrink-0 text-neutral-500">
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </span>
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`font-departure text-[10px] uppercase tracking-wider px-1.5 py-0.5 ${
                  isError
                    ? "bg-red-600 text-white"
                    : receipt.mutatedDb
                      ? "bg-neutral-950 text-white"
                      : isProfile
                        ? "bg-[#0052ff] text-white"
                        : "bg-neutral-100 text-neutral-700 border border-neutral-200"
                }`}
              >
                {receipt.toolName}
              </span>
              {receipt.mutatedDb && !isError && (
                <span className="font-departure text-[10px] uppercase tracking-wider text-emerald-700 inline-flex items-center gap-0.5">
                  <Check className="w-3 h-3" />
                  {receipt.undone ? "REVERTED" : "WRITTEN"}
                </span>
              )}
              {isProfile && !isError && (
                <span className="font-departure text-[10px] uppercase tracking-wider text-[#0052ff] inline-flex items-center gap-1">
                  <UserCheck className="w-3 h-3" />
                  SETTINGS SYNCED
                </span>
              )}
            </div>
            <p className={`text-xs leading-snug ${isError ? "text-red-700" : "text-neutral-800"}`}>
              {receipt.summary}
            </p>
            {receipt.balanceChange && (
              <p className="font-departure text-[11px] text-neutral-600 tabular-nums" dir="ltr">
                {formatMoney(receipt.balanceChange.before, receipt.balanceChange.currency)} →{" "}
                <span className="text-neutral-950 font-semibold">
                  {formatMoney(receipt.balanceChange.after, receipt.balanceChange.currency)}
                </span>{" "}
                <span
                  className={
                    receipt.balanceChange.delta >= 0 ? "text-emerald-700" : "text-neutral-950"
                  }
                >
                  ({formatMoney(receipt.balanceChange.delta, receipt.balanceChange.currency, true)})
                </span>
              </p>
            )}
            {receipt.reason && (
              <p className="text-[11px] text-neutral-500">
                <span className="font-departure uppercase text-[10px] text-neutral-400 mr-1">NOTE:</span>
                {receipt.reason}
              </p>
            )}
          </div>
        </button>

        {receipt.mutatedDb && receipt.snapshotId && !receipt.undone && onUndo && (
          <button
            type="button"
            disabled={undoingId === receipt.id}
            onClick={() => onUndo(receipt.snapshotId!, receipt.id)}
            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 border border-neutral-300 bg-white hover:border-[#0052ff] hover:text-[#0052ff] font-departure text-[10px] uppercase tracking-wider text-neutral-700 transition-colors cursor-pointer disabled:opacity-50"
            title="Undo this database write cleanly"
          >
            {undoingId === receipt.id ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <RotateCcw className="w-3 h-3" />
            )}
            <span>UNDO</span>
          </button>
        )}
      </div>

      {expanded && (
        <div className="px-3 py-2 border-t border-neutral-200 bg-white space-y-1.5 text-[11px]" dir="ltr">
          {receipt.errorMessage && (
            <p className="text-red-700 font-departure">{receipt.errorMessage}</p>
          )}
          {receipt.sql && (
            <div>
              <span className="block font-departure text-[10px] uppercase text-neutral-400 mb-0.5">
                SQL
              </span>
              <pre className="p-2 bg-neutral-50 border border-neutral-200 font-departure text-[11px] overflow-x-auto whitespace-pre-wrap text-neutral-800">
                {receipt.sql}
              </pre>
            </div>
          )}
          {receipt.affectedTables && receipt.affectedTables.length > 0 && (
            <p className="font-departure text-[10px] text-neutral-500">
              TABLES: {receipt.affectedTables.join(", ")}
            </p>
          )}
          {receipt.rawArgs && (
            <div>
              <span className="block font-departure text-[10px] uppercase text-neutral-400 mb-0.5">
                ARGUMENTS
              </span>
              <pre className="p-2 bg-neutral-50 border border-neutral-200 font-departure text-[10px] overflow-x-auto whitespace-pre-wrap text-neutral-700">
                {JSON.stringify(receipt.rawArgs, null, 2)}
              </pre>
            </div>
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
    <div className="border border-neutral-200 bg-neutral-50/60">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left cursor-pointer hover:bg-neutral-100/70 transition-colors"
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
          <span className="inline-flex items-center gap-1.5 font-departure text-[10px] uppercase tracking-wider text-neutral-700">
            <Brain className="w-3 h-3 text-[#0052ff] shrink-0" />
            <span>{isLive ? "THINKING..." : "THINKING"}</span>
          </span>

          {hasTools && (
            <span className="font-departure text-[10px] uppercase tracking-wider text-neutral-500">
              · {toolReceipts.length} {toolReceipts.length === 1 ? "TOOL" : "TOOLS"}
            </span>
          )}

          {writeCount > 0 && (
            <span className="font-departure text-[10px] uppercase tracking-wider text-emerald-700 inline-flex items-center gap-0.5">
              <Check className="w-2.5 h-2.5" />
              {writeCount} WRITTEN
            </span>
          )}

          {profileUpdated && (
            <span className="font-departure text-[10px] uppercase tracking-wider text-[#0052ff] inline-flex items-center gap-0.5">
              <UserCheck className="w-2.5 h-2.5" />
              SETTINGS SYNCED
            </span>
          )}

          {errorCount > 0 && (
            <span className="font-departure text-[10px] uppercase tracking-wider text-red-600">
              · {errorCount} {errorCount === 1 ? "ERROR" : "ERRORS"}
            </span>
          )}

          {isLive && liveToolStatus && (
            <span className="font-departure text-[10px] uppercase tracking-wider text-[#0052ff] inline-flex items-center gap-1">
              <Terminal className="w-2.5 h-2.5" />
              {liveToolStatus}
            </span>
          )}
        </div>

        {open ? (
          <ChevronDown className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
        )}
      </button>

      {open && (
        <div className="p-2.5 border-t border-neutral-200 bg-white space-y-2">
          {hasTools && (
            <div className="space-y-1.5">
              {toolReceipts.map((rcpt) => (
                <ToolReceiptCard
                  key={rcpt.id}
                  receipt={rcpt}
                  onUndo={onUndo}
                  undoingId={undoingId}
                />
              ))}
            </div>
          )}

          {isLive && liveToolStatus && (
            <div className="flex items-center gap-1.5 font-departure text-[10px] uppercase tracking-wider text-[#0052ff] pt-1">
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
  accounts,
  balancesByCurrency,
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
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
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

    // Show user message and clear input immediately (0ms delay),
    // before any cloud sync or AI network request runs.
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
          // Proceed or let write guard surface any cloud error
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
          onToolStart: (toolName) => setLiveToolStatus(`RUNNING ${toolName.toUpperCase()}...`),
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
        ? "Generation stopped."
        : err instanceof Error
          ? err.message
          : "Unexpected error talking to DeepSeek."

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

  const assistantLabel = `TRACE ${channel.name.toUpperCase()}`

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full bg-white">
      {/* Channel Header + Compact Live Ledger Strip */}
      <div className="px-4 sm:px-6 py-2.5 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-2 bg-white/95 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {onMobileBack && (
            <button
              type="button"
              onClick={onMobileBack}
              className="md:hidden inline-flex items-center gap-1 px-2 py-1 border border-neutral-200 hover:border-neutral-950 font-departure text-[10px] uppercase tracking-wider text-neutral-700 cursor-pointer shrink-0"
              aria-label="Back to chats"
            >
              <ArrowLeft className="w-3 h-3" />
              <span>CHATS</span>
            </button>
          )}
          <div
            className={`w-7 h-7 border flex items-center justify-center shrink-0 ${
              channel.id === "accountant"
                ? "border-neutral-950 bg-neutral-950 text-white"
                : "border-neutral-300 bg-neutral-50 text-neutral-800"
            }`}
          >
            <ChannelIcon channelId={channel.id} className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-sm sm:text-base font-bold text-neutral-950 truncate">
                {channel.name}
              </h2>
              {channel.badge && (
                <span className="font-departure text-[9px] uppercase tracking-wider px-1.5 py-0.5 bg-neutral-100 border border-neutral-200 text-neutral-600">
                  {channel.badge}
                </span>
              )}
            </div>
            <p className="text-[11px] text-neutral-500 truncate hidden sm:block">
              {channel.shortSubtitle}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 ms-auto min-w-0">
          {balancesByCurrency.length > 0 && (
            <div className="hidden lg:flex items-center gap-2 overflow-x-auto max-w-md">
              {accounts.slice(0, 3).map((acc) => (
                <button
                  key={acc.id}
                  type="button"
                  onClick={onOpenDatabase}
                  className="px-2 py-0.5 border border-neutral-200 bg-neutral-50 hover:border-[#0052ff] text-[11px] text-neutral-700 hover:text-[#0052ff] transition-colors whitespace-nowrap cursor-pointer tabular-nums"
                >
                  <span className="font-medium">{acc.name}</span>{" "}
                  <span className="font-departure text-[10px] text-neutral-500" dir="ltr">
                    {acc.balance.toFixed(2)} {acc.currency}
                  </span>
                </button>
              ))}
              {accounts.length > 3 && (
                <button
                  type="button"
                  onClick={onOpenDatabase}
                  className="font-departure text-[10px] uppercase text-[#0052ff] hover:underline cursor-pointer shrink-0"
                >
                  +{accounts.length - 3}
                </button>
              )}
            </div>
          )}

          <div className="flex items-center gap-1.5 shrink-0">
            {balancesByCurrency.length > 0 && (
              <span
                className="md:hidden font-departure text-xs font-bold text-neutral-950 tabular-nums"
                dir="ltr"
              >
                {formatMoney(balancesByCurrency[0].total, balancesByCurrency[0].currency)}
              </span>
            )}
            <button
              type="button"
              onClick={onOpenDatabase}
              className="md:hidden inline-flex items-center gap-1 px-2 py-1 border border-neutral-200 hover:border-neutral-950 text-[10px] font-departure uppercase tracking-wider text-neutral-600 hover:text-neutral-950 transition-colors cursor-pointer"
              title="Open Database"
            >
              <Database className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Message Stream */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-8 py-5">
        <div className="max-w-4xl mx-auto space-y-6">
          {/* Undo feedback strip */}
          {undoBanner && (
            <div className="px-3 py-2 border border-neutral-950 bg-neutral-50 flex items-center justify-between gap-2 text-xs">
              <span className="font-departure text-neutral-900">{undoBanner}</span>
              <button
                type="button"
                onClick={() => setUndoBanner(null)}
                className="font-departure text-[10px] uppercase text-neutral-500 hover:text-neutral-950 cursor-pointer"
              >
                DISMISS
              </button>
            </div>
          )}

          {/* Missing API key setup notice */}
          {!settings.apiKey && (
            <div className="p-4 border-s-2 border-[#0052ff] border-y border-e border-neutral-200 bg-neutral-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <p className="font-departure text-[11px] uppercase tracking-wider text-[#0052ff]">
                  SETUP REQUIRED · ON-DEVICE API KEY
                </p>
                <p className="text-xs sm:text-sm text-neutral-700 leading-relaxed">
                  Paste your DeepSeek API key in Settings to activate AI chats. Your key stays strictly on your device and talks directly to DeepSeek.
                </p>
              </div>
              <GlyphButton
                variant="reversed"
                onClick={onOpenSettings}
                className="h-9 px-4 text-xs shrink-0 self-start sm:self-center"
              >
                <Settings className="w-3.5 h-3.5" />
                <span>SETTINGS</span>
              </GlyphButton>
            </div>
          )}

          {messages.length === 0 && !isStreaming ? (
            <div className="py-6 sm:py-10 space-y-8">
              <div className="space-y-3 max-w-2xl">
                <p className="font-departure text-xs uppercase tracking-[0.14em] text-[#0052ff]">
                  {channel.heroKicker}
                </p>
                <h1 className="font-display text-2xl sm:text-4xl font-black tracking-tight text-neutral-950 leading-[1.08]">
                  {channel.heroTitle}
                </h1>
                <p className="text-sm text-neutral-600 leading-relaxed max-w-[60ch]">
                  {channel.heroBody}
                </p>
              </div>

              {channel.starters.length > 0 && (
                <div className="border-t-2 border-neutral-950 pt-4 space-y-3">
                  <p className="font-departure text-[11px] uppercase tracking-widest text-neutral-500">
                    QUICK STARTERS
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                        className="group p-3.5 border border-neutral-200 hover:border-[#0052ff] bg-white text-left transition-colors cursor-pointer space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-departure text-[10px] uppercase tracking-wider text-neutral-500 group-hover:text-[#0052ff]">
                            {item.label}
                          </span>
                          <ArrowRight className="w-3.5 h-3.5 text-neutral-400 group-hover:text-[#0052ff]" />
                        </div>
                        <p
                          dir={item.rtl ? "rtl" : "ltr"}
                          className={`text-xs sm:text-sm text-neutral-800 leading-snug ${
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
            </div>
          ) : (
            <>
              {messages.map((msg) => {
                const isUser = msg.role === "user"
                return (
                  <article
                    key={msg.id}
                    className={
                      isUser
                        ? "ps-3.5 sm:ps-4 py-3 pe-3 border-s-2 border-neutral-950 bg-neutral-50/90 space-y-1.5"
                        : `ps-3.5 sm:ps-4 py-1 border-s-2 ${
                            msg.error ? "border-red-600" : "border-[#0052ff]"
                          } space-y-2.5`
                    }
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-departure text-[10px] uppercase tracking-[0.12em] ${
                          isUser
                            ? "text-neutral-600"
                            : msg.error
                              ? "text-red-600"
                              : "text-[#0052ff]"
                        }`}
                      >
                        {isUser ? "YOU" : assistantLabel}
                      </span>
                      <span className="font-departure text-[10px] text-neutral-400">
                        {formatTime(msg.createdAt)}
                      </span>
                    </div>

                    {!isUser && msg.toolReceipts && msg.toolReceipts.length > 0 && (
                      <ThinkingTraceBlock
                        toolReceipts={msg.toolReceipts}
                        onUndo={readOnlyOffline || channel.readOnlyAi ? undefined : handleUndoReceipt}
                        undoingId={undoingId}
                      />
                    )}

                    {msg.content && <MarkdownContent content={msg.content} />}

                    {msg.error && (
                      <div className="p-2.5 border border-red-300 bg-red-50/60 flex items-start gap-2 text-xs text-red-700">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{msg.error}</span>
                      </div>
                    )}
                  </article>
                )
              })}

              {/* Live streaming assistant turn */}
              {isStreaming && (
                <article className="ps-3.5 sm:ps-4 py-1 border-s-2 border-[#0052ff] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-departure text-[10px] uppercase tracking-[0.12em] text-[#0052ff] inline-flex items-center gap-1.5">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      <span>{assistantLabel}</span>
                    </span>
                  </div>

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
                    <div className="flex items-center gap-2 text-xs font-departure uppercase tracking-wider text-neutral-400">
                      <span>{settings.thinkingEnabled ? "THINKING..." : "COMPOSING..."}</span>
                    </div>
                  )}
                </article>
              )}
            </>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Sticky Composer with integrated `Think` toggle inside input box */}
      <div className="px-4 sm:px-6 lg:px-8 pt-2 pb-3 safe-pb bg-white border-t border-neutral-100 shrink-0">
        <div className="max-w-4xl mx-auto">
          {readOnlyOffline && (
            <div className="mb-2 px-3 py-1.5 border border-amber-500/60 bg-amber-50 text-amber-800 flex items-center gap-2 font-departure text-[10px] uppercase tracking-wider">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span>OFFLINE READ-ONLY · RECONNECT TO CHAT (CALCULATOR WORKS OFFLINE)</span>
            </div>
          )}
          <div
            className={`border bg-white transition-colors ${
              readOnlyOffline
                ? "border-neutral-300 bg-neutral-50/70"
                : "border-neutral-950 focus-within:border-[#0052ff]"
            }`}
          >
            <textarea
              ref={textareaRef}
              rows={1}
              dir="auto"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isStreaming || readOnlyOffline}
              placeholder={
                readOnlyOffline
                  ? "Offline — browse cached history, use Calculator, or reconnect to chat..."
                  : channel.placeholder
              }
              className={`w-full px-3.5 pt-3 pb-2 bg-transparent text-sm sm:text-[15px] text-neutral-950 placeholder:text-neutral-400 outline-none resize-none leading-relaxed max-h-40 disabled:cursor-not-allowed ${
                inputHasArabic ? "font-cairo" : "font-sans"
              }`}
            />

            {/* Bottom control strip INSIDE the input box */}
            <div className="px-2.5 pb-2.5 pt-1 flex items-center justify-between gap-2 border-t border-neutral-100">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.thinkingEnabled}
                  onClick={handleToggleThink}
                  disabled={isStreaming}
                  title={
                    settings.thinkingEnabled
                      ? "DeepSeek Thinking Mode is ON (click to disable)"
                      : "DeepSeek Thinking Mode is OFF (click to enable)"
                  }
                  className={`inline-flex items-center gap-1.5 h-8 px-2.5 border font-departure text-[11px] uppercase tracking-[0.06em] transition-colors cursor-pointer select-none disabled:opacity-50 ${
                    settings.thinkingEnabled
                      ? "bg-[#0052ff] border-[#0038b8] text-white"
                      : "bg-white border-neutral-300 text-neutral-500 hover:border-neutral-950 hover:text-neutral-950"
                  }`}
                >
                  <Brain className="w-3.5 h-3.5 shrink-0" />
                  <span>Think</span>
                  <span
                    aria-hidden="true"
                    className={`w-1.5 h-1.5 inline-block ${
                      settings.thinkingEnabled ? "bg-white" : "bg-neutral-300"
                    }`}
                  />
                </button>

                {messages.length > 0 && !isStreaming && !readOnlyOffline && (
                  confirmClear ? (
                    <div className="inline-flex items-center gap-1 border border-red-300 bg-red-50 px-2 h-8">
                      <span className="font-departure text-[10px] uppercase text-red-700">CLEAR?</span>
                      <button
                        type="button"
                        onClick={() => {
                          onChannelMessagesChange(channel.id, [])
                          setConfirmClear(false)
                        }}
                        className="font-departure text-[10px] uppercase font-bold text-red-700 hover:underline px-1 cursor-pointer"
                      >
                        YES
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClear(false)}
                        className="font-departure text-[10px] uppercase text-neutral-600 hover:underline px-1 cursor-pointer"
                      >
                        NO
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClear(true)}
                      className="inline-flex items-center justify-center w-8 h-8 border border-neutral-200 hover:border-red-500 text-neutral-400 hover:text-red-600 transition-colors cursor-pointer"
                      title={`Clear ${channel.name} messages (keeps database and other chats intact)`}
                      aria-label={`Clear ${channel.name} history`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )
                )}
              </div>

              <div className="flex items-center gap-2">
                {isStreaming ? (
                  <button
                    type="button"
                    onClick={handleStop}
                    className="inline-flex items-center gap-1.5 h-8 px-3.5 bg-neutral-950 text-white font-departure text-[11px] uppercase tracking-wider hover:bg-neutral-800 transition-colors cursor-pointer"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>STOP</span>
                  </button>
                ) : (
                  <GlyphButton
                    variant="reversed"
                    onClick={() => void sendMessage()}
                    disabled={!input.trim() || readOnlyOffline}
                    className="h-8 px-4 text-[11px]"
                  >
                    <span>SEND</span>
                    <Send className="w-3 h-3" />
                  </GlyphButton>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default ChatView

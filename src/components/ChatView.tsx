import React, { useEffect, useRef, useState } from "react"
import {
  AlertCircle,
  ArrowRight,
  Brain,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Loader2,
  Lock,
  Mic,
  Pause,
  RotateCcw,
  Send,
  Settings,
  ShieldAlert,
  Square,
  Terminal,
  Trash2,
  UserCheck,
} from "lucide-react"
import type { CloudSyncStatusInfo, TraceSqliteEngine } from "@/db/sqliteEngine"
import { getMessageChannelId, type TraceChannelConfig } from "@/ai/channels"
import { runAccountantTurn } from "@/ai/deepseekClient"
import { formatVoicePromptForAi, transcribeVoiceAudio } from "@/ai/geminiTranscribe"
import { buildRichCardsForTurn, shouldHideActionsTraceBar } from "@/ai/richCards"
import type { ProposedWriteAction } from "@/ai/tools"
import {
  formatVoiceDuration,
  VoiceAudioRecorder,
  type RecordedVoiceClip,
} from "@/lib/audioRecorder"
import {
  getDeviceBiometricLabel,
  verifyActionPasskey,
} from "@/lib/biometrics"
import { detectDirection, formatMoney, hasArabic } from "@/lib/rtl"
import { addTokenUsage, loadSettings } from "@/lib/storage"
import type { AccountRow, AppSettings, ChatChannelId, ChatMessage, ToolExecutionReceipt } from "@/types"
import { ChannelAvatar } from "./ChannelSidebar"
import MarkdownContent from "./MarkdownContent"
import RichChatCards from "./RichChatCards"
import VoiceMessageBubble from "./VoiceMessageBubble"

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

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`
  return n.toLocaleString("en-US")
}

const HUMAN_TOOL_LABELS: Record<string, string> = {
  create_account: "New account",
  record_transaction: "Transaction",
  delete_transaction: "Deleted transaction",
  record_transfer: "Transfer",
  manage_debt: "Debt & Loan",
  manage_memory: "Memory",
  update_custom_instructions: "Instructions",
  update_user_profile: "Profile",
  calculate: "Calculation",
  check_balance_discrepancy: "Balance check",
  get_financial_overview: "Account summary",
  get_database_schema: "Checked records",
  inspect_schema: "Checked records",
  query_sql: "Checked records",
  execute_sql_write: "Updated records",
  undo_last_action: "Undo",
}

const HUMAN_TOOL_PROGRESS: Record<string, string> = {
  create_account: "Creating account...",
  record_transaction: "Saving transaction...",
  delete_transaction: "Removing transaction...",
  record_transfer: "Saving transfer...",
  manage_debt: "Updating debt...",
  manage_memory: "Updating memory...",
  update_custom_instructions: "Updating instructions...",
  update_user_profile: "Updating profile...",
  calculate: "Calculating...",
  check_balance_discrepancy: "Checking balance...",
  get_financial_overview: "Checking accounts...",
  get_database_schema: "Checking records...",
  inspect_schema: "Checking records...",
  query_sql: "Checking records...",
  execute_sql_write: "Updating records...",
  undo_last_action: "Reverting change...",
}

function formatToolLabel(toolName: string): string {
  return HUMAN_TOOL_LABELS[toolName] ?? "Action"
}

function formatToolProgress(toolName: string): string {
  return HUMAN_TOOL_PROGRESS[toolName] ?? "Working..."
}

const ToolReceiptCard: React.FC<{
  receipt: ToolExecutionReceipt
  onUndo?: (snapshotId: string, receiptId: string) => Promise<void>
  undoingId: string | null
}> = ({ receipt, onUndo, undoingId }) => {
  const isError = receipt.status === "error"
  const isDeclined = receipt.status === "declined"
  const isProfile =
    receipt.toolName === "update_user_profile" ||
    receipt.toolName === "update_custom_instructions"
  const isMemory = receipt.toolName === "manage_memory"

  return (
    <div
      className={`rounded-[7px] border text-[12px] ${
        isError
          ? "border-[var(--wa-red)]/30 bg-[var(--wa-red)]/[0.05]"
          : isDeclined
            ? "border-[var(--wa-divider)] bg-[var(--wa-surface)]"
            : isMemory
              ? "border-[#5856d6]/30 bg-[#5856d6]/10"
              : isProfile
                ? "border-[var(--wa-blue)]/30 bg-[var(--wa-blue)]/10"
                : "border-[var(--wa-divider)] bg-[var(--wa-surface)]"
      }`}
    >
      <div className="px-2.5 py-2 flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`text-[10.5px] font-semibold px-1.5 py-0.5 rounded-[5px] ${
                isError
                  ? "bg-[var(--wa-red)] text-white"
                  : isDeclined
                    ? "bg-[var(--wa-search)] text-[var(--wa-muted)]"
                    : isMemory
                      ? "bg-[#5856d6] text-white"
                      : receipt.mutatedDb || isProfile
                        ? "bg-[var(--wa-blue)] text-white"
                        : "bg-[var(--wa-search)] text-[var(--wa-ink)]"
              }`}
            >
              {formatToolLabel(receipt.toolName)}
            </span>
            {isDeclined && (
              <span className="text-[10.5px] font-medium text-[var(--wa-muted)]">
                Declined
              </span>
            )}
            {isMemory && !isError && !isDeclined && (
              <span className="text-[10.5px] font-medium text-[#5856d6] inline-flex items-center gap-0.5">
                <Brain className="w-3 h-3" />
                Saved to memory
              </span>
            )}
            {receipt.mutatedDb && !isError && !isDeclined && (
              <span className="text-[10.5px] font-medium text-[var(--wa-green-text)] inline-flex items-center gap-0.5">
                <Check className="w-3 h-3" />
                {receipt.undone ? "Reverted" : "Saved"}
              </span>
            )}
            {isProfile && !isError && !isDeclined && (
              <span className="text-[10.5px] font-medium text-[var(--wa-blue)] inline-flex items-center gap-0.5">
                <UserCheck className="w-3 h-3" />
                {receipt.toolName === "update_custom_instructions"
                  ? "Instructions updated"
                  : "Settings updated"}
              </span>
            )}
          </div>
          <p
            className={`text-[12.5px] leading-snug ${
              isError
                ? "text-[var(--wa-red)]"
                : isDeclined
                  ? "text-[var(--wa-muted)]"
                  : "text-[var(--wa-ink)]"
            }`}
          >
            {receipt.summary}
          </p>
          {receipt.balanceChange && (
            <p className="text-[11.5px] text-[var(--wa-muted)] tabular-nums" dir="ltr">
              {formatMoney(receipt.balanceChange.before, receipt.balanceChange.currency)} →{" "}
              <span className="text-[var(--wa-ink)] font-semibold">
                {formatMoney(receipt.balanceChange.after, receipt.balanceChange.currency)}
              </span>{" "}
              <span
                className={
                  receipt.balanceChange.delta >= 0 ? "text-[var(--wa-green-text)]" : "text-[var(--wa-ink)]"
                }
              >
                ({formatMoney(receipt.balanceChange.delta, receipt.balanceChange.currency, true)})
              </span>
            </p>
          )}
          {receipt.reason && (
            <p className="text-[11.5px] text-[var(--wa-muted)] leading-snug">{receipt.reason}</p>
          )}
          {isError && receipt.errorMessage && (
            <p className="text-[11.5px] text-[var(--wa-red)] leading-snug">{receipt.errorMessage}</p>
          )}
        </div>

        {receipt.mutatedDb && receipt.snapshotId && !receipt.undone && onUndo && (
          <button
            type="button"
            disabled={undoingId === receipt.id}
            onClick={() => onUndo(receipt.snapshotId!, receipt.id)}
            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-full border border-[var(--wa-blue)]/40 bg-[var(--wa-blue)]/10 hover:bg-[var(--wa-blue)] hover:text-white text-[11px] font-medium text-[var(--wa-blue)] transition-colors cursor-pointer disabled:opacity-50"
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
    </div>
  )
}

const ThinkingTraceBlock: React.FC<{
  toolReceipts?: ToolExecutionReceipt[]
  isLive?: boolean
  isTopBlock?: boolean
  liveToolStatus?: string | null
  onUndo?: (snapshotId: string, receiptId: string) => Promise<void>
  undoingId?: string | null
}> = ({
  toolReceipts = [],
  isLive = false,
  isTopBlock = false,
  liveToolStatus = null,
  onUndo,
  undoingId = null,
}) => {
  const [open, setOpen] = useState(false)
  const hasTools = toolReceipts.length > 0

  if (!hasTools && !liveToolStatus) return null

  const writeCount = toolReceipts.filter((r) => r.mutatedDb && r.status === "success" && !r.undone).length
  const declinedCount = toolReceipts.filter((r) => r.status === "declined").length
  const errorCount = toolReceipts.filter((r) => r.status === "error").length
  const profileUpdated = toolReceipts.some(
    (r) => r.toolName === "update_user_profile" && r.status === "success"
  )

  return (
    <div
      className={`${
        isTopBlock ? "rounded-[10px] rounded-tl-[4px]" : "rounded-[10px]"
      } bg-[var(--wa-chrome)] border border-[var(--wa-divider)] overflow-hidden`}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left cursor-pointer hover:bg-[var(--wa-surface-active)] transition-colors"
      >
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0 text-[11.5px]">
          <span className="inline-flex items-center gap-1 font-medium text-[var(--wa-ink)]">
            <Terminal className="w-3.5 h-3.5 text-[var(--wa-blue)] shrink-0" />
            <span>{isLive ? "Working..." : "Actions"}</span>
          </span>

          {hasTools && (
            <span className="text-[var(--wa-muted)]">
              · {toolReceipts.length} {toolReceipts.length === 1 ? "action" : "actions"}
            </span>
          )}

          {writeCount > 0 && (
            <span className="text-[var(--wa-green-text)] font-medium inline-flex items-center gap-0.5">
              <Check className="w-3 h-3" />
              {writeCount} saved
            </span>
          )}

          {profileUpdated && (
            <span className="text-[var(--wa-blue)] font-medium inline-flex items-center gap-0.5">
              <UserCheck className="w-3 h-3" />
              synced
            </span>
          )}

          {declinedCount > 0 && (
            <span className="text-[var(--wa-muted)] font-medium">
              · {declinedCount} declined
            </span>
          )}

          {errorCount > 0 && (
            <span className="text-[var(--wa-red)] font-medium">
              · {errorCount} {errorCount === 1 ? "error" : "errors"}
            </span>
          )}

          {isLive && liveToolStatus && (
            <span className="text-[var(--wa-blue)] inline-flex items-center gap-1">
              <Terminal className="w-3 h-3" />
              {liveToolStatus}
            </span>
          )}
        </div>

        {open ? (
          <ChevronDown className="w-3.5 h-3.5 text-[var(--wa-muted)] shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-[var(--wa-muted)] shrink-0" />
        )}
      </button>

      {open && (
        <div className="p-1.5 border-t border-[var(--wa-divider)] space-y-1.5">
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
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--wa-blue)] px-1 pt-0.5">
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
  const [showScrollDown, setShowScrollDown] = useState(false)

  const [pendingApproval, setPendingApproval] = useState<{
    actions: ProposedWriteAction[]
    resolve: (decision: { approved: boolean; reason?: string }) => void
  } | null>(null)
  const pendingApprovalRef = useRef<{
    actions: ProposedWriteAction[]
    resolve: (decision: { approved: boolean; reason?: string }) => void
  } | null>(null)
  const [approvalBusy, setApprovalBusy] = useState(false)
  const [approvalError, setApprovalError] = useState<string | null>(null)

  // WhatsApp Voice Recording State (Hold to record / Release to send / Slide left to cancel / Slide up to lock)
  const [recPhase, setRecPhase] = useState<"idle" | "holding" | "locked">("idle")
  const [recElapsedSec, setRecElapsedSec] = useState(0)
  const [recPaused, setRecPaused] = useState(false)
  const [recLiveBars, setRecLiveBars] = useState<number[]>([])
  const [recDragOffset, setRecDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [voiceHint, setVoiceHint] = useState<string | null>(null)

  const recorderRef = useRef<VoiceAudioRecorder | null>(null)
  const recIntentRef = useRef<"idle" | "starting" | "holding" | "locked" | "cancelled">("idle")
  const recPointerRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    startedAt: number
  } | null>(null)
  const voiceHintTimerRef = useRef<number | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const nearBottomRef = useRef(true)

  const showVoiceHint = (text: string, durationMs = 2400) => {
    setVoiceHint(text)
    if (voiceHintTimerRef.current !== null) {
      window.clearTimeout(voiceHintTimerRef.current)
    }
    voiceHintTimerRef.current = window.setTimeout(() => {
      setVoiceHint(null)
      voiceHintTimerRef.current = null
    }, durationMs)
  }

  useEffect(() => {
    return () => {
      recorderRef.current?.cancel()
      recorderRef.current = null
      if (voiceHintTimerRef.current !== null) {
        window.clearTimeout(voiceHintTimerRef.current)
      }
    }
  }, [])

  const inputHasArabic = hasArabic(input)
  const bioLabel = getDeviceBiometricLabel()

  const getDistanceFromBottom = (): number => {
    if (typeof window === "undefined") return 0
    if (window.innerWidth >= 768 && scrollContainerRef.current) {
      const el = scrollContainerRef.current
      return Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight)
    }
    return Math.max(0, document.documentElement.scrollHeight - window.scrollY - window.innerHeight)
  }

  const scrollToBottom = (behavior: ScrollBehavior = "smooth") => {
    nearBottomRef.current = true
    setShowScrollDown(false)
    if (typeof window !== "undefined" && window.innerWidth >= 768 && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({
        top: scrollContainerRef.current.scrollHeight,
        behavior,
      })
    } else if (typeof window !== "undefined") {
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior,
      })
    } else {
      bottomRef.current?.scrollIntoView({ behavior })
    }
  }

  useEffect(() => {
    if (!isVisible) {
      setShowScrollDown(false)
      return
    }
    const updateScrollState = () => {
      const dist = getDistanceFromBottom()
      nearBottomRef.current = dist < 130
      setShowScrollDown(dist > 130)
    }
    const el = scrollContainerRef.current
    el?.addEventListener("scroll", updateScrollState, { passive: true })
    window.addEventListener("scroll", updateScrollState, { passive: true })
    window.addEventListener("resize", updateScrollState, { passive: true })
    updateScrollState()
    return () => {
      el?.removeEventListener("scroll", updateScrollState)
      window.removeEventListener("scroll", updateScrollState)
      window.removeEventListener("resize", updateScrollState)
    }
  }, [isVisible])

  useEffect(() => {
    if (!isVisible) return
    scrollToBottom("auto")
  }, [isVisible])

  useEffect(() => {
    if (!isVisible) return
    if (nearBottomRef.current) {
      scrollToBottom("smooth")
    } else {
      const dist = getDistanceFromBottom()
      setShowScrollDown(dist > 130)
    }
  }, [isVisible, messages.length, liveContent, liveReceipts.length, liveToolStatus, pendingApproval])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.min(el.scrollHeight, 130)}px`
  }, [input])

  const handleUndoReceipt = async (snapshotId: string, receiptId: string) => {
    setUndoingId(receiptId)
    setUndoBanner(null)
    try {
      const ok = await verifyActionPasskey()
      if (!ok) {
        setUndoBanner(`${bioLabel} verification was cancelled.`)
        return
      }
      const res = await engine.undoSnapshot(snapshotId)
      const updated = messages.map((msg) => {
        if (!msg.toolReceipts) return msg
        return {
          ...msg,
          toolReceipts: msg.toolReceipts.map((r) =>
            r.id === receiptId ? { ...r, undone: true } : r
          ),
          ...(msg.richCards
            ? {
                richCards: msg.richCards.map((c) =>
                  c.kind === "receipt" && c.receiptId === receiptId ? { ...c, undone: true } : c
                ),
              }
            : {}),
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

  const handleConfirmClearChannel = async () => {
    try {
      const ok = await verifyActionPasskey()
      if (!ok) {
        setUndoBanner(`${bioLabel} verification was cancelled.`)
        return
      }
      const audioIds = messages
        .map((m) => m.voiceMeta?.audioId)
        .filter((id): id is string => Boolean(id))
      if (audioIds.length > 0) {
        void engine.deleteVoiceAudio(audioIds).catch(() => {})
      }
      onChannelMessagesChange(channel.id, [])
      setConfirmClear(false)
    } catch (err) {
      setUndoBanner(err instanceof Error ? err.message : `${bioLabel} verification failed.`)
      setConfirmClear(false)
    }
  }

  const executeAiTurn = async (params: {
    userMsg: ChatMessage
    promptText: string
    basePrior: ChatMessage[]
    optimisticList: ChatMessage[]
    effectiveSettings: AppSettings
  }) => {
    const { userMsg, promptText } = params
    let basePriorMessages = params.basePrior
    let currentMessages = params.optimisticList
    let effectiveSettings = params.effectiveSettings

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
        userInput: promptText,
        priorMessages: basePriorMessages,
        settings: effectiveSettings,
        engine,
        signal: controller.signal,
        authorizeWriteBatch: (actions) =>
          new Promise((resolve) => {
            setApprovalError(null)
            setApprovalBusy(false)
            const entry = { actions, resolve }
            pendingApprovalRef.current = entry
            setPendingApproval(entry)
            setLiveToolStatus("Waiting for your approval...")
            requestAnimationFrame(() => scrollToBottom("smooth"))
          }),
        callbacks: {
          onReasoningDelta: (full) => {
            streamedReasoning = full
          },
          onContentDelta: (full) => {
            streamedContent = full
            setLiveContent(full)
          },
          onToolStart: (toolName) =>
            setLiveToolStatus(formatToolProgress(toolName)),
          onToolReceipt: (receipt) => {
            accumulatedReceipts.push(receipt)
            setLiveReceipts([...accumulatedReceipts])
            setLiveToolStatus(null)
          },
        },
      })

      const turnUsage = result.tokenUsage
      if (turnUsage && turnUsage.totalTokens > 0) {
        addTokenUsage(turnUsage)
        if (engine.isCloudEnabled() && !readOnlyOffline) {
          void engine.syncMetaToCloud().catch(() => {})
        }
      }

      const updatedCurrentMessages =
        turnUsage && turnUsage.promptTokens > 0
          ? currentMessages.map((m) =>
              m.id === userMsg.id
                ? {
                    ...m,
                    tokenUsage: {
                      promptTokens: turnUsage.promptTokens,
                      completionTokens: 0,
                      totalTokens: turnUsage.promptTokens,
                    },
                  }
                : m
            )
          : currentMessages

      const richCards = buildRichCardsForTurn({
        receipts: result.toolReceipts,
        engine,
        userInput: promptText,
        assistantContent: result.content,
      })

      const assistantMsg: ChatMessage = {
        id: `msg_${Date.now().toString(36)}_${channel.id}_a`,
        channelId: channel.id,
        role: "assistant",
        content: result.content,
        reasoningContent: result.reasoningContent || undefined,
        toolReceipts: result.toolReceipts.length > 0 ? result.toolReceipts : undefined,
        richCards: richCards.length > 0 ? richCards : undefined,
        tokenUsage: turnUsage,
        createdAt: new Date().toISOString(),
      }
      onChannelMessagesChange(channel.id, [...updatedCurrentMessages, assistantMsg])
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError"
      const rawErrMsg = err instanceof Error ? err.message : ""
      const isNetworkFailure =
        /failed to fetch|load failed|networkerror|network request failed|fetch failed/i.test(
          rawErrMsg
        )
      const errText = isAbort
        ? "Stopped."
        : isNetworkFailure
          ? "Could not reach DeepSeek. Check your internet connection and try again."
          : rawErrMsg || "Could not reach DeepSeek right now. Please try again."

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
      pendingApprovalRef.current = null
      setPendingApproval(null)
      setApprovalBusy(false)
      setApprovalError(null)
      setIsStreaming(false)
      onStreamingChange?.(channel.id, false)
      setLiveContent("")
      setLiveToolStatus(null)
      setLiveReceipts([])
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
    nearBottomRef.current = true
    setShowScrollDown(false)
    const optimisticMessages = [...messages, userMsg]
    if (!overrideText) setInput("")
    onChannelMessagesChange(channel.id, optimisticMessages, { skipCloudSync: true })

    await executeAiTurn({
      userMsg,
      promptText: text,
      basePrior: messages,
      optimisticList: optimisticMessages,
      effectiveSettings: settings,
    })
  }

  const sendVoiceClip = async (clip: RecordedVoiceClip) => {
    if (isStreaming || readOnlyOffline) return
    const latestSettings = loadSettings()
    const audioId = `aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
    const createdAt = new Date().toISOString()

    // Save locally in IndexedDB + upload AES-256-GCM encrypted copy to Turso in background
    void engine
      .saveVoiceAudio({
        id: audioId,
        mimeType: clip.mimeType,
        bytes: clip.bytes,
        createdAt,
      })
      .catch(() => {})

    const voiceMsg: ChatMessage = {
      id: `msg_${Date.now().toString(36)}_${channel.id}_v`,
      channelId: channel.id,
      role: "user",
      content: "",
      voiceMeta: {
        audioId,
        durationSec: clip.durationSec,
        mimeType: clip.mimeType,
        waveform: clip.waveform,
        transcript: "",
        transcribing: true,
      },
      createdAt,
    }

    nearBottomRef.current = true
    setShowScrollDown(false)
    const optimisticMessages = [...messages, voiceMsg]
    onChannelMessagesChange(channel.id, optimisticMessages, { skipCloudSync: true })

    try {
      const { transcript } = await transcribeVoiceAudio({
        audioBytes: clip.bytes,
        mimeType: clip.mimeType,
        settings: latestSettings.voiceTranscription,
      })

      const trimmed = transcript.trim()
      if (!trimmed) {
        const cleanVoiceList = optimisticMessages.map((m) =>
          m.id === voiceMsg.id && m.voiceMeta
            ? {
                ...m,
                voiceMeta: {
                  ...m.voiceMeta,
                  transcribing: false,
                  transcriptionError: undefined,
                },
              }
            : m
        )
        const autoReply: ChatMessage = {
          id: `msg_${Date.now().toString(36)}_${channel.id}_empty`,
          channelId: channel.id,
          role: "assistant",
          content: "It seems like the voice message is empty. Try sending it again.",
          localOnly: true,
          createdAt: new Date().toISOString(),
        }
        onChannelMessagesChange(channel.id, [...cleanVoiceList, autoReply])
        return
      }

      const aiPrompt = formatVoicePromptForAi(trimmed)
      const finalizedVoiceMsg: ChatMessage = {
        ...voiceMsg,
        content: aiPrompt,
        voiceMeta: {
          ...voiceMsg.voiceMeta!,
          transcript: trimmed,
          transcribing: false,
          transcriptionError: undefined,
        },
      }
      const listWithTranscript = optimisticMessages.map((m) =>
        m.id === voiceMsg.id ? finalizedVoiceMsg : m
      )
      onChannelMessagesChange(channel.id, listWithTranscript, { skipCloudSync: true })

      await executeAiTurn({
        userMsg: finalizedVoiceMsg,
        promptText: aiPrompt,
        basePrior: messages,
        optimisticList: listWithTranscript,
        effectiveSettings: latestSettings,
      })
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : "Could not transcribe voice message."
      const failedList = optimisticMessages.map((m) =>
        m.id === voiceMsg.id && m.voiceMeta
          ? {
              ...m,
              voiceMeta: {
                ...m.voiceMeta,
                transcribing: false,
                transcriptionError: errMsg,
              },
            }
          : m
      )
      onChannelMessagesChange(channel.id, failedList)
    }
  }

  const handleRetryVoiceTranscribe = async (targetMsg: ChatMessage) => {
    if (!targetMsg.voiceMeta || isStreaming || readOnlyOffline) return
    const latestSettings = loadSettings()
    if (!latestSettings.voiceTranscription.apiKey.trim()) {
      showVoiceHint("Add your Google Gemini API key in Settings -> Voice Transcription.", 3200)
      return
    }
    const audioRec = await engine.loadVoiceAudio(targetMsg.voiceMeta.audioId)
    if (!audioRec) {
      showVoiceHint("Audio file is not available on this device.", 2600)
      return
    }

    const markBusy = messages.map((m) =>
      m.id === targetMsg.id && m.voiceMeta
        ? {
            ...m,
            voiceMeta: { ...m.voiceMeta, transcribing: true, transcriptionError: undefined },
          }
        : m
    )
    onChannelMessagesChange(channel.id, markBusy, { skipCloudSync: true })

    try {
      const { transcript } = await transcribeVoiceAudio({
        audioBytes: audioRec.bytes,
        mimeType: audioRec.mimeType,
        settings: latestSettings.voiceTranscription,
      })
      const trimmed = transcript.trim()
      if (!trimmed) {
        const cleanList = markBusy.map((m) =>
          m.id === targetMsg.id && m.voiceMeta
            ? {
                ...m,
                voiceMeta: {
                  ...m.voiceMeta,
                  transcribing: false,
                  transcriptionError: undefined,
                },
              }
            : m
        )
        const autoReply: ChatMessage = {
          id: `msg_${Date.now().toString(36)}_${channel.id}_empty`,
          channelId: channel.id,
          role: "assistant",
          content: "It seems like the voice message is empty. Try sending it again.",
          localOnly: true,
          createdAt: new Date().toISOString(),
        }
        onChannelMessagesChange(channel.id, [...cleanList, autoReply])
        return
      }

      const aiPrompt = formatVoicePromptForAi(trimmed)
      const finalized: ChatMessage = {
        ...targetMsg,
        content: aiPrompt,
        voiceMeta: {
          ...targetMsg.voiceMeta,
          transcript: trimmed,
          transcribing: false,
          transcriptionError: undefined,
        },
      }
      const nextList = markBusy.map((m) => (m.id === targetMsg.id ? finalized : m))
      onChannelMessagesChange(channel.id, nextList, { skipCloudSync: true })

      const idx = nextList.findIndex((m) => m.id === targetMsg.id)
      await executeAiTurn({
        userMsg: finalized,
        promptText: aiPrompt,
        basePrior: idx >= 0 ? nextList.slice(0, idx) : messages,
        optimisticList: nextList,
        effectiveSettings: latestSettings,
      })
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "Could not transcribe voice message."
      onChannelMessagesChange(
        channel.id,
        markBusy.map((m) =>
          m.id === targetMsg.id && m.voiceMeta
            ? {
                ...m,
                voiceMeta: { ...m.voiceMeta, transcribing: false, transcriptionError: errMsg },
              }
            : m
        )
      )
    }
  }

  const resetRecordingUi = () => {
    recIntentRef.current = "idle"
    recPointerRef.current = null
    setRecPhase("idle")
    setRecElapsedSec(0)
    setRecPaused(false)
    setRecLiveBars([])
    setRecDragOffset({ x: 0, y: 0 })
  }

  const handleCancelRecording = () => {
    recorderRef.current?.cancel()
    recorderRef.current = null
    resetRecordingUi()
  }

  const handleTogglePauseRecording = () => {
    const rec = recorderRef.current
    if (!rec) return
    if (rec.isPaused()) {
      rec.resume()
      setRecPaused(false)
    } else {
      rec.pause()
      setRecPaused(true)
    }
  }

  const handleFinishAndSendRecording = async () => {
    const rec = recorderRef.current
    recorderRef.current = null
    resetRecordingUi()
    if (!rec) return
    try {
      const clip = await rec.stop()
      if (clip.bytes.byteLength > 0) {
        void sendVoiceClip(clip)
      }
    } catch (err) {
      showVoiceHint(err instanceof Error ? err.message : "Could not save audio.", 2600)
    }
  }

  const handleMicPointerDown = async (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button === 2 || isStreaming || readOnlyOffline || recIntentRef.current !== "idle") return
    e.preventDefault()

    const latestSettings = loadSettings()
    if (!latestSettings.voiceTranscription.apiKey.trim()) {
      showVoiceHint("Add your Google Gemini API key in Settings -> Voice Transcription.", 3200)
      return
    }
    if (!latestSettings.apiKey.trim()) {
      showVoiceHint("Add your DeepSeek API key in Settings first.", 2800)
      return
    }

    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // ignore on unsupported pointer capture
    }

    recIntentRef.current = "starting"
    recPointerRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startedAt: performance.now(),
    }
    setRecPhase("holding")
    setRecElapsedSec(0)
    setRecPaused(false)
    setRecLiveBars([])
    setRecDragOffset({ x: 0, y: 0 })

    const rec = new VoiceAudioRecorder()
    recorderRef.current = rec
    try {
      await rec.start({
        onLevel: (level, elapsedSec) => {
          setRecElapsedSec(elapsedSec)
          setRecLiveBars((prev) => {
            const next = [...prev, level]
            return next.length > 32 ? next.slice(next.length - 32) : next
          })
        },
        onAutoStop: () => {
          void handleFinishAndSendRecording()
        },
      })
      const currentIntent: string = recIntentRef.current
      if (currentIntent === "cancelled") {
        rec.cancel()
        recorderRef.current = null
        resetRecordingUi()
        return
      }
      if (currentIntent === "starting") {
        recIntentRef.current = "holding"
      }
    } catch (err) {
      rec.cancel()
      recorderRef.current = null
      resetRecordingUi()
      const msg =
        err instanceof DOMException && err.name === "NotAllowedError"
          ? "Microphone permission was denied. Allow mic access in browser settings."
          : err instanceof Error
            ? err.message
            : "Could not start microphone."
      showVoiceHint(msg, 3400)
    }
  }

  const handleMicPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const pt = recPointerRef.current
    if (!pt || pt.pointerId !== e.pointerId) return
    if (recIntentRef.current !== "holding" && recIntentRef.current !== "starting") return

    const dx = Math.min(0, e.clientX - pt.startX)
    const dy = Math.min(0, e.clientY - pt.startY)
    setRecDragOffset({ x: dx, y: dy })

    // Slide left to cancel (exact WhatsApp feel)
    if (dx <= -88) {
      recIntentRef.current = "cancelled"
      handleCancelRecording()
      showVoiceHint("Recording cancelled", 1400)
      return
    }

    // Slide up to lock hands-free mode
    if (dy <= -52) {
      recIntentRef.current = "locked"
      recPointerRef.current = null
      setRecPhase("locked")
      setRecDragOffset({ x: 0, y: 0 })
      try {
        if (typeof navigator !== "undefined" && "vibrate" in navigator) {
          navigator.vibrate(12)
        }
      } catch {
        // ignore
      }
    }
  }

  const handleMicPointerUpOrCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    const pt = recPointerRef.current
    if (!pt || pt.pointerId !== e.pointerId) return
    if (recIntentRef.current === "locked" || recIntentRef.current === "idle") return

    const heldMs = performance.now() - pt.startedAt
    if (recIntentRef.current === "starting" || heldMs < 350) {
      recIntentRef.current = "cancelled"
      recorderRef.current?.cancel()
      recorderRef.current = null
      resetRecordingUi()
      showVoiceHint("Hold to record, release to send", 2200)
      return
    }

    void handleFinishAndSendRecording()
  }

  const handleApprovePending = async () => {
    const current = pendingApprovalRef.current
    if (!current || approvalBusy) return
    setApprovalBusy(true)
    setApprovalError(null)
    try {
      const ok = await verifyActionPasskey()
      if (!ok) {
        setApprovalError(`${bioLabel} verification did not complete. Try again or decline.`)
        return
      }
      pendingApprovalRef.current = null
      setPendingApproval(null)
      setLiveToolStatus("Applying approved changes...")
      current.resolve({ approved: true })
    } catch (err) {
      setApprovalError(
        err instanceof Error
          ? err.message
          : `${bioLabel} verification failed. Try again or decline.`
      )
    } finally {
      setApprovalBusy(false)
    }
  }

  const handleDeclinePending = () => {
    const current = pendingApprovalRef.current
    if (!current || approvalBusy) return
    pendingApprovalRef.current = null
    setPendingApproval(null)
    setApprovalError(null)
    setLiveToolStatus(null)
    current.resolve({ approved: false, reason: "Declined by you. Nothing was changed." })
  }

  const handleStop = () => {
    if (pendingApprovalRef.current) {
      const current = pendingApprovalRef.current
      pendingApprovalRef.current = null
      setPendingApproval(null)
      setApprovalError(null)
      current.resolve({ approved: false, reason: "Stopped by you." })
    }
    abortRef.current?.abort()
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      void sendMessage()
    }
  }

  const baseStatusLine = pendingApproval
    ? "waiting for approval"
    : isStreaming
      ? "typing..."
      : readOnlyOffline
        ? "offline · read-only"
        : channel.readOnlyAi
          ? "read-only"
          : "online"

  const statusLine =
    settings.showTokenUsage && !pendingApproval && !isStreaming
      ? `${baseStatusLine} · ${formatCompactTokens(settings.tokenUsageTotals.totalTokens)} tok`
      : baseStatusLine

  const tokenSummaryTooltip = settings.showTokenUsage
    ? `Total burnt: ${settings.tokenUsageTotals.totalTokens.toLocaleString("en-US")} tokens (${settings.tokenUsageTotals.promptTokens.toLocaleString("en-US")} prompts · ${settings.tokenUsageTotals.completionTokens.toLocaleString("en-US")} answers)`
    : undefined

  const privacyNoticeText = cloudStatus.enabled
    ? cloudStatus.encrypted
      ? "Your finances and chats are end-to-end encrypted with your personal key before syncing. Only your devices can read them."
      : "Synced with your private Turso cloud database. Enable end-to-end encryption anytime in Settings."
    : "Your finances stay strictly on this device with no backend server. Only messages you send go directly to DeepSeek."

  return (
    <div className="relative flex flex-col flex-1 min-h-0 w-full">
      {/* WhatsApp iOS Contact Header (100% Solid #F4F2FA, fixed on mobile, zero blur) */}
      <header className="ios-fixed-header bg-[var(--wa-chrome)] border-b border-[var(--wa-divider)] shrink-0">
        <div className="w-full px-2 sm:px-4 md:h-[54px] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
            {onMobileBack && (
              <button
                type="button"
                onClick={onMobileBack}
                className="md:hidden inline-flex items-center text-[var(--wa-blue)] hover:opacity-75 py-1 pe-1 cursor-pointer shrink-0"
                aria-label="Back to Chats"
              >
                <ChevronLeft className="w-7 h-7 -ms-1" strokeWidth={2.2} />
                <span className="text-[16px] -ms-1">Chats</span>
              </button>
            )}

            <ChannelAvatar channelId={channel.id} size="sm" />

            <div className="min-w-0">
              <h2 className="text-[16px] sm:text-[17px] font-semibold tracking-[-0.35px] text-[var(--wa-ink)] leading-tight truncate">
                {channel.name}
              </h2>
              <p
                title={tokenSummaryTooltip}
                className={`text-[12px] leading-tight truncate tabular-nums ${
                  isStreaming ? "text-[var(--wa-blue)] font-medium" : "text-[var(--wa-muted)]"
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
                className="px-2.5 py-1 rounded-full bg-[var(--wa-surface)] border border-[var(--wa-divider)] hover:border-[var(--wa-blue)] text-[12.5px] font-semibold text-[var(--wa-ink)] hover:text-[var(--wa-blue)] transition-colors cursor-pointer tabular-nums"
                dir="ltr"
                title="Open Database"
              >
                {formatMoney(balancesByCurrency[0].total, balancesByCurrency[0].currency)}
              </button>
            )}

            {messages.length > 0 && !isStreaming && !readOnlyOffline && (
              confirmClear ? (
                <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--wa-surface)] border border-[var(--wa-red)]/40 px-2.5 py-1 text-[12px]">
                  <span className="text-[var(--wa-red)] font-medium">Clear?</span>
                  <button
                    type="button"
                    onClick={() => void handleConfirmClearChannel()}
                    className="font-semibold text-[var(--wa-red)] cursor-pointer"
                  >
                    Yes
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="text-[var(--wa-muted)] cursor-pointer"
                  >
                    No
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--wa-blue)] hover:bg-current/5 transition-colors cursor-pointer"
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

      {/* Warm WhatsApp Wallpaper Message Canvas — full-width WhatsApp Desktop framing */}
      <div
        ref={scrollContainerRef}
        data-chat-scroll="true"
        className="flex-1 md:overflow-y-auto wa-wallpaper ios-header-offset ios-chat-scroll-pad px-3 sm:px-6 lg:px-10 pb-[88px] md:pb-4"
      >
        <div className="w-full pt-3 md:pt-4 space-y-2.5">
          {/* Today pill + Yellow WhatsApp-style Privacy/Encryption Notice (#FFF7BF) */}
          {messages.length === 0 && (
            <div className="flex justify-center">
              <span className="px-3 py-1 rounded-full bg-[var(--wa-date-pill)] text-[12px] font-semibold text-[var(--wa-ink)] shadow-[0_1px_1px_rgba(0,0,0,0.08)]">
                Today
              </span>
            </div>
          )}

          <div className="flex justify-center py-1">
            <div className="max-w-[330px] sm:max-w-[400px] px-3.5 py-2 rounded-[10px] bg-[var(--wa-banner-bg)] text-[var(--wa-banner-ink)] text-[12px] leading-[1.4] text-center shadow-[0_1px_1px_rgba(0,0,0,0.09)]">
              <Lock className="w-3 h-3 inline-block -mt-0.5 mr-1 text-current" />
              <span>{privacyNoticeText}</span>
            </div>
          </div>

          {/* Undo feedback pill */}
          {undoBanner && (
            <div className="flex justify-center">
              <div className="px-3.5 py-1.5 rounded-full bg-[var(--wa-surface)] text-[var(--wa-ink)] text-[12.5px] shadow-[0_1px_2px_rgba(0,0,0,0.12)] inline-flex items-center gap-2">
                <span>{undoBanner}</span>
                <button
                  type="button"
                  onClick={() => setUndoBanner(null)}
                  className="text-[var(--wa-blue)] font-medium cursor-pointer"
                >
                  OK
                </button>
              </div>
            </div>
          )}

          {/* Setup API key banner */}
          {!settings.apiKey && (
            <div className="flex justify-center py-1">
              <div className="w-full max-w-md p-3.5 rounded-[12px] bg-[var(--wa-surface)] wa-bubble-shadow flex items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <p className="text-[14px] font-semibold text-[var(--wa-ink)]">Add DeepSeek API Key</p>
                  <p className="text-[12.5px] text-[var(--wa-muted)] leading-snug">
                    Paste your key in Settings to start chatting with {channel.name}.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] text-white text-[13px] font-medium shrink-0 cursor-pointer transition-colors"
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
              <p className="text-center text-[12px] font-medium text-[var(--wa-muted)]">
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
                    className="w-full px-3.5 py-2.5 rounded-[12px] bg-[var(--wa-surface)] hover:bg-[var(--wa-tabbar)] active:bg-[var(--wa-search)] wa-bubble-shadow text-left transition-colors cursor-pointer"
                  >
                    <p
                      dir={item.rtl ? "rtl" : "ltr"}
                      lang={item.rtl ? "ar" : undefined}
                      className={`text-[14.5px] text-[var(--wa-ink)] leading-snug ${
                        item.rtl ? "font-arabic text-right" : "font-sans"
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
                    <span className="px-3 py-1 rounded-full bg-[var(--wa-date-pill)] text-[12px] font-semibold text-[var(--wa-ink)] shadow-[0_1px_1px_rgba(0,0,0,0.08)]">
                      {formatDayLabel(msg.createdAt)}
                    </span>
                  </div>
                )}

                {isUser ? (
                  msg.voiceMeta ? (
                    <VoiceMessageBubble
                      message={msg}
                      engine={engine}
                      timeLabel={formatTime(msg.createdAt)}
                      tokenLabel={
                        settings.showTokenUsage && msg.tokenUsage && msg.tokenUsage.promptTokens > 0
                          ? `${formatCompactTokens(msg.tokenUsage.promptTokens)} tok`
                          : null
                      }
                      tokenTooltip={
                        settings.showTokenUsage && msg.tokenUsage && msg.tokenUsage.promptTokens > 0
                          ? `Prompt: ${msg.tokenUsage.promptTokens.toLocaleString("en-US")} tokens`
                          : undefined
                      }
                      onRetryTranscribe={
                        readOnlyOffline ? undefined : (m) => void handleRetryVoiceTranscribe(m)
                      }
                    />
                  ) : (
                    /* Outgoing Green Bubble (#E4FFD5) */
                    <div className="flex justify-end wa-bubble-in">
                      <div className="max-w-[84%] sm:max-w-[68%] lg:max-w-[620px] bg-[var(--wa-bubble-out)] text-[var(--wa-ink)] rounded-[18px] rounded-tr-[6px] px-3.5 py-2 wa-bubble-shadow">
                        <p
                          dir={userDir}
                          lang={userDir === "rtl" ? "ar" : undefined}
                          className={`text-[15.5px] leading-[1.44] whitespace-pre-wrap break-words text-pretty ${
                            userDir === "rtl" ? "font-arabic text-right" : "font-sans text-left"
                          }`}
                        >
                          {msg.content}
                        </p>
                        <div className="mt-1 flex items-center justify-end gap-1 select-none">
                          {settings.showTokenUsage && msg.tokenUsage && msg.tokenUsage.promptTokens > 0 && (
                            <span
                              dir="ltr"
                              className="text-[10.5px] text-[var(--wa-ink)]/50 tabular-nums me-1"
                              title={`Prompt: ${msg.tokenUsage.promptTokens.toLocaleString("en-US")} tokens`}
                            >
                              {formatCompactTokens(msg.tokenUsage.promptTokens)} tok
                            </span>
                          )}
                          <span className="text-[11px] text-[var(--wa-ink)]/65 tabular-nums">
                            {formatTime(msg.createdAt)}
                          </span>
                          <CheckCheck className="w-[15px] h-[15px] text-[var(--wa-check)]" />
                        </div>
                      </div>
                    </div>
                  )
                ) : (() => {
                  const showTrace = Boolean(
                    msg.toolReceipts &&
                      msg.toolReceipts.length > 0 &&
                      !shouldHideActionsTraceBar(msg.toolReceipts, msg.richCards)
                  )
                  const showCards = Boolean(msg.richCards && msg.richCards.length > 0)
                  const hasTopBlock = showTrace || showCards

                  return (
                    /* Incoming White Bubble (#FFFFFF) — concentric 18px outer / 8px pad / 10px inner */
                    <div className="flex justify-start wa-bubble-in">
                      <div
                        className={`max-w-[88%] sm:max-w-[70%] lg:max-w-[660px] bg-[var(--wa-bubble-in)] text-[var(--wa-ink)] rounded-[18px] rounded-tl-[6px] wa-bubble-shadow ${
                          hasTopBlock ? "p-2" : "px-3.5 py-2.5"
                        }`}
                      >
                        {hasTopBlock && (
                          <div className="space-y-2">
                            {showTrace && msg.toolReceipts && (
                              <ThinkingTraceBlock
                                toolReceipts={msg.toolReceipts}
                                isTopBlock
                                onUndo={
                                  readOnlyOffline || channel.readOnlyAi ? undefined : handleUndoReceipt
                                }
                                undoingId={undoingId}
                              />
                            )}

                            {showCards && msg.richCards && (
                              <RichChatCards
                                cards={msg.richCards}
                                isTopBlock={!showTrace}
                                onOpenDatabase={onOpenDatabase}
                                onUndo={
                                  readOnlyOffline || channel.readOnlyAi ? undefined : handleUndoReceipt
                                }
                                undoingId={undoingId}
                              />
                            )}
                          </div>
                        )}

                        <div className={hasTopBlock ? "px-1.5 pt-2 pb-0.5" : ""}>
                          {msg.content && <MarkdownContent content={msg.content} />}

                          {msg.error && (
                            <div className="mt-1.5 px-2.5 py-2 rounded-[8px] bg-[var(--wa-red)]/[0.07] border border-[var(--wa-red)]/25 flex items-start gap-2 text-[13px] text-[var(--wa-red)]">
                              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                              <span>{msg.error}</span>
                            </div>
                          )}

                          <div
                            className={`${
                              msg.content || msg.error ? "mt-1.5" : "mt-0.5"
                            } flex items-center justify-end gap-2 select-none`}
                          >
                            {settings.showTokenUsage && msg.tokenUsage && msg.tokenUsage.completionTokens > 0 && (
                              <span
                                dir="ltr"
                                className="text-[10.5px] text-[var(--wa-muted)]/85 tabular-nums"
                                title={`Answer: ${msg.tokenUsage.completionTokens.toLocaleString("en-US")} · Prompt: ${msg.tokenUsage.promptTokens.toLocaleString("en-US")} · Turn total: ${msg.tokenUsage.totalTokens.toLocaleString("en-US")} tokens`}
                              >
                                {formatCompactTokens(msg.tokenUsage.completionTokens)} tok
                              </span>
                            )}
                            <span className="text-[11px] text-[var(--wa-muted)] tabular-nums">
                              {formatTime(msg.createdAt)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                })()}
              </React.Fragment>
            )
          })}

          {/* Live Streaming Incoming White Bubble */}
          {isStreaming && (() => {
            const hasLiveTrace = Boolean(
              liveReceipts.length > 0 || (liveToolStatus && !pendingApproval)
            )
            const hasLiveCard = hasLiveTrace || Boolean(pendingApproval)
            return (
              <div className="flex justify-start wa-bubble-in">
                <div
                  className={`max-w-[92%] sm:max-w-[74%] lg:max-w-[660px] bg-[var(--wa-bubble-in)] text-[var(--wa-ink)] rounded-[18px] rounded-tl-[6px] wa-bubble-shadow min-w-[110px] ${
                    hasLiveCard ? "p-2" : "px-3.5 py-2.5"
                  }`}
                >
                  {hasLiveTrace && (
                    <div className={pendingApproval || liveContent ? "mb-2" : ""}>
                      <ThinkingTraceBlock
                        toolReceipts={liveReceipts}
                        isLive
                        isTopBlock
                        liveToolStatus={pendingApproval ? null : liveToolStatus}
                      />
                    </div>
                  )}

                  {pendingApproval && (
                    <div className="space-y-2">
                      <div className="flex items-center gap-2.5 px-1.5 pt-1">
                      {pendingApproval.actions.some((a) => a.destructive) ? (
                        <div className="w-8 h-8 rounded-[9px] bg-[var(--wa-red)]/15 text-[var(--wa-red)] flex items-center justify-center shrink-0">
                          <ShieldAlert className="w-4 h-4" />
                        </div>
                      ) : pendingApproval.actions.every((a) => a.tone === "memory") ? (
                        <div className="w-8 h-8 rounded-[9px] bg-[#5856d6]/15 text-[#5856d6] flex items-center justify-center shrink-0">
                          <Brain className="w-4 h-4" />
                        </div>
                      ) : (
                        <div className="w-8 h-8 rounded-[9px] bg-[var(--wa-blue)]/15 text-[var(--wa-blue)] flex items-center justify-center shrink-0">
                          <Check className="w-4 h-4" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-[14.5px] font-semibold text-[var(--wa-ink-strong)] leading-tight">
                          {pendingApproval.actions.some((a) => a.destructive)
                            ? "Confirm Sensitive Change"
                            : pendingApproval.actions.every((a) => a.tone === "memory")
                              ? pendingApproval.actions.length > 1
                                ? `Update ${pendingApproval.actions.length} Memories`
                                : "Save to Memory"
                              : pendingApproval.actions.every(
                                    (a) => a.toolName === "update_custom_instructions"
                                  )
                                ? "Update Instructions"
                                : pendingApproval.actions.length > 1
                                  ? `Approve ${pendingApproval.actions.length} Changes`
                                  : "Approve Change"}
                        </p>
                        <p className="text-[12px] text-[var(--wa-muted)] leading-tight mt-0.5">
                          Review before Trace applies this
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2">
                      {pendingApproval.actions.map((action) => {
                        const badgeClass =
                          action.destructive || action.tone === "delete"
                            ? "bg-[var(--wa-red)] text-white"
                            : action.tone === "memory"
                              ? "bg-[#5856d6] text-white"
                              : action.tone === "create"
                                ? "bg-[var(--wa-green-text)] text-white"
                                : "bg-[var(--wa-blue)] text-white"

                        const m = action.meta
                        const isTransfer = action.tone === "transfer" && m?.fromLabel && m?.toLabel

                        return (
                          <div
                            key={action.toolCallId}
                            className={`rounded-[10px] bg-[var(--wa-chrome)] border px-3 py-2.5 space-y-1.5 ${
                              action.destructive
                                ? "border-[var(--wa-red)]/35"
                                : action.tone === "memory"
                                  ? "border-[#5856d6]/30"
                                  : "border-[var(--wa-divider)]"
                            }`}
                          >
                            {/* Top dynamic row: Action badge + optional category/date + bold amount */}
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <span
                                  className={`inline-block text-[10.5px] font-semibold px-2 py-0.5 rounded-[6px] ${badgeClass}`}
                                >
                                  {action.label}
                                </span>
                                {m?.badge && (
                                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-[6px] bg-[var(--wa-search)] text-[var(--wa-muted)] capitalize">
                                    {m.badge}
                                  </span>
                                )}
                                {m?.date && (
                                  <span className="text-[11px] text-[var(--wa-muted)] tabular-nums">
                                    {m.date}
                                  </span>
                                )}
                              </div>

                              {m?.amountText && (
                                <span
                                  dir="ltr"
                                  className={`text-[14.5px] font-bold tabular-nums shrink-0 ${
                                    action.destructive || m.amountPositive === false
                                      ? "text-[var(--wa-red)]"
                                      : m.amountPositive === true
                                        ? "text-[var(--wa-green-text)]"
                                        : "text-[var(--wa-ink-strong)]"
                                  }`}
                                >
                                  {m.amountText}
                                </span>
                              )}
                            </div>

                            {/* Dynamic Transfer Route Strip */}
                            {isTransfer ? (
                              <div className="flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--wa-ink)]">
                                <span className="px-2 py-0.5 rounded-[6px] bg-[var(--wa-search)] truncate">
                                  {m.fromLabel}
                                </span>
                                <ArrowRight className="w-3.5 h-3.5 text-[var(--wa-blue)] shrink-0" />
                                <span className="px-2 py-0.5 rounded-[6px] bg-[var(--wa-search)] truncate">
                                  {m.toLabel}
                                </span>
                              </div>
                            ) : m?.fields && m.fields.length > 0 ? (
                              <div className="grid grid-cols-1 gap-1 pt-0.5">
                                {m.fields.map((f) => (
                                  <div
                                    key={f.key}
                                    className="flex items-baseline justify-between gap-2 text-[13px]"
                                  >
                                    <span className="text-[var(--wa-muted)]">{f.key}</span>
                                    <span className="font-medium text-[var(--wa-ink)] text-right truncate">
                                      {f.value}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <p className="text-[13.5px] font-medium text-[var(--wa-ink)] leading-snug">
                                {action.summary}
                              </p>
                            )}

                            {/* Live Before -> After Balance Impact Preview */}
                            {m?.balanceBefore && m?.balanceAfter && (
                              <div
                                dir="ltr"
                                className="flex items-center gap-1.5 text-[11.5px] text-[var(--wa-muted)] tabular-nums pt-0.5"
                              >
                                <span>{m.balanceBefore}</span>
                                <ArrowRight className="w-3 h-3 text-[var(--wa-muted)] shrink-0" />
                                <span className="font-semibold text-[var(--wa-ink)]">
                                  {m.balanceAfter}
                                </span>
                              </div>
                            )}

                            {action.detail && (
                              <p className="text-[12px] text-[var(--wa-muted)] leading-snug">
                                {action.detail}
                              </p>
                            )}
                          </div>
                        )
                      })}
                    </div>

                    {approvalError && (
                      <p className="text-[12.5px] text-[var(--wa-red)] leading-snug">
                        {approvalError}
                      </p>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={approvalBusy}
                        onClick={() => void handleApprovePending()}
                        className={`w-full min-h-[42px] px-3.5 py-2 rounded-[10px] text-white text-[14.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-opacity disabled:opacity-60 ${
                          pendingApproval.actions.some((a) => a.destructive)
                            ? "bg-[var(--wa-red)] hover:opacity-90"
                            : "bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)]"
                        }`}
                      >
                        {approvalBusy && (
                          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                        )}
                        <span>
                          {approvalBusy ? "Confirming..." : "Approve"}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={approvalBusy}
                        onClick={handleDeclinePending}
                        className="w-full min-h-[42px] px-3.5 py-2 rounded-[10px] bg-[var(--wa-search)] hover:opacity-85 text-[var(--wa-ink)] text-[14.5px] font-medium cursor-pointer transition-opacity disabled:opacity-50"
                      >
                        Decline
                      </button>
                    </div>
                  </div>
                )}

                {liveContent ? (
                  <div className={hasLiveCard ? "px-1.5 pt-2 pb-0.5" : ""}>
                    <MarkdownContent content={liveContent} />
                  </div>
                ) : !pendingApproval ? (
                  <div className={`flex items-center gap-2 text-[14px] text-[var(--wa-muted)] ${hasLiveCard ? "px-1.5 pt-1.5 pb-0.5" : "py-0.5"}`}>
                    <Loader2 className="w-3.5 h-3.5 text-[var(--wa-blue)] animate-spin" />
                    <span>Typing...</span>
                  </div>
                ) : null}
              </div>
            </div>
            )
          })()}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* Floating Scroll-to-Bottom Button (WhatsApp style, bottom right above composer) */}
      {showScrollDown && isVisible && (
        <button
          type="button"
          onClick={() => scrollToBottom("smooth")}
          aria-label="Scroll to latest message"
          title="Jump to latest message"
          className="ios-chat-scroll-down fixed md:absolute right-3.5 sm:right-5 bottom-[78px] md:bottom-[74px] z-20 w-10 h-10 rounded-full bg-[var(--wa-surface)] hover:bg-[var(--wa-surface-hover)] active:scale-95 border border-[var(--wa-divider)] text-[var(--wa-ink)] shadow-[0_3px_12px_rgba(0,0,0,0.26)] flex items-center justify-center transition-all cursor-pointer"
        >
          <ChevronDown className="w-5 h-5" strokeWidth={2.3} />
        </button>
      )}

      {/* WhatsApp Bottom Composer Bar (solid, full-width on desktop, fixed bottom on mobile, exact 58px desktop height matching sidebar tab bar) */}
      <div className="ios-chat-composer fixed bottom-0 left-0 right-0 z-30 md:static bg-[var(--wa-chrome)] border-t-[0.5px] border-[var(--wa-bar-border)] px-3 sm:px-5 pt-2 safe-pb md:py-[10px] md:min-h-[58px] md:flex md:flex-col md:justify-center shrink-0">
        {readOnlyOffline && (
          <div className="w-full mb-2 px-3 py-1.5 rounded-[10px] bg-[var(--wa-banner-bg)] text-[var(--wa-banner-ink)] flex items-center gap-2 text-[12px]">
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span>Offline read-only mode. Reconnect to send messages (Calculator still works offline).</span>
          </div>
        )}

        <div className="relative w-full flex items-end gap-2.5">
          {/* Brief WhatsApp floating hint tooltip above Mic button (e.g. "Hold to record, release to send") */}
          {voiceHint && (
            <div className="pointer-events-none absolute -top-11 right-0 z-30 px-3 py-1.5 rounded-full bg-[var(--wa-ink-strong)] text-[var(--wa-surface)] text-[12px] font-medium shadow-md whitespace-nowrap wa-overlay-in">
              {voiceHint}
            </div>
          )}

          {/* Floating Lock capsule sliding up above Mic while holding */}
          {recPhase === "holding" && (
            <div
              style={{
                transform: `translate3d(0, ${Math.max(-42, recDragOffset.y * 0.7)}px, 0)`,
              }}
              className="pointer-events-none absolute -top-[74px] right-[1px] z-30 w-[36px] py-2 rounded-full bg-[var(--wa-surface)] border border-[var(--wa-divider)] shadow-[0_6px_20px_rgba(0,0,0,0.2)] flex flex-col items-center gap-1 text-[var(--wa-muted)]"
            >
              <Lock className="w-3.5 h-3.5 text-[var(--wa-blue)]" />
              <ChevronUp className="w-3 h-3 animate-bounce" />
            </div>
          )}

          {recPhase === "locked" ? (
            /* Hands-free Locked WhatsApp Recording Bar */
            <div className="w-full min-h-[38px] flex items-center gap-2.5 select-none">
              <button
                type="button"
                onClick={handleCancelRecording}
                aria-label="Discard voice recording"
                className="w-[38px] h-[38px] rounded-full bg-[var(--wa-surface)] border border-[var(--wa-divider)] text-[var(--wa-red)] hover:bg-[var(--wa-red)]/10 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
              >
                <Trash2 className="w-[18px] h-[18px]" />
              </button>

              <div className="flex-1 min-w-0 h-[38px] rounded-[20px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] px-3.5 flex items-center gap-2.5 overflow-hidden">
                <span
                  className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                    recPaused ? "bg-[var(--wa-muted)]" : "bg-[var(--wa-red)] animate-pulse"
                  }`}
                />
                <span
                  dir="ltr"
                  className="text-[14px] font-medium text-[var(--wa-ink)] tabular-nums shrink-0"
                >
                  {formatVoiceDuration(recElapsedSec)}
                </span>
                <div className="flex-1 flex items-center gap-[2.5px] h-[22px] overflow-hidden">
                  {(recLiveBars.length > 0 ? recLiveBars : [0.2, 0.35, 0.25, 0.4]).map(
                    (lvl, idx) => (
                      <span
                        key={idx}
                        style={{ height: `${Math.max(4, Math.round(lvl * 20))}px` }}
                        className="w-[3px] rounded-full bg-[var(--wa-blue)]/75 shrink-0 transition-[height] duration-75"
                      />
                    )
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={handleTogglePauseRecording}
                aria-label={recPaused ? "Resume recording" : "Pause recording"}
                className="w-[38px] h-[38px] rounded-full bg-[var(--wa-surface)] border border-[var(--wa-divider)] text-[var(--wa-red)] hover:bg-[var(--wa-surface-active)] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
              >
                {recPaused ? (
                  <Mic className="w-[18px] h-[18px]" />
                ) : (
                  <Pause className="w-[17px] h-[17px]" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleFinishAndSendRecording()}
                aria-label="Send voice message"
                className="w-[38px] h-[38px] rounded-full bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
              >
                <Send className="w-[17px] h-[17px] -translate-x-[1.25px] translate-y-[1.25px]" />
              </button>
            </div>
          ) : (
            <>
              {recPhase === "holding" ? (
                /* Active Hold-to-Record Bar with Slide-Left-to-Cancel */
                <div className="flex-1 min-w-0 h-[38px] flex items-center justify-between gap-2 bg-[var(--wa-surface)] border border-[var(--wa-divider)] rounded-[20px] px-4 overflow-hidden select-none">
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="w-2.5 h-2.5 rounded-full bg-[var(--wa-red)] animate-pulse" />
                    <span
                      dir="ltr"
                      className="text-[15px] font-medium text-[var(--wa-ink)] tabular-nums"
                    >
                      {formatVoiceDuration(recElapsedSec)}
                    </span>
                  </div>

                  <div
                    style={{
                      transform: `translate3d(${Math.max(-90, recDragOffset.x)}px, 0, 0)`,
                      opacity: Math.max(0.2, 1 + recDragOffset.x / 100),
                    }}
                    className="flex items-center gap-1 text-[13.5px] text-[var(--wa-muted)] whitespace-nowrap"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>Slide to cancel</span>
                  </div>
                </div>
              ) : (
                /* White Pill Input (#FFFFFF, border #E7E4E8, 16px prevents iOS zoom, exact 38px min-height centered with Send/Mic circle) */
                <div className="flex-1 min-w-0 min-h-[38px] flex items-center bg-[var(--wa-surface)] border border-[var(--wa-divider)] focus-within:border-[var(--wa-blue)]/60 rounded-[20px] px-4 py-[7px] transition-colors">
                  <textarea
                    ref={textareaRef}
                    rows={1}
                    dir="auto"
                    enterKeyHint="send"
                    lang={inputHasArabic ? "ar" : undefined}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={handleKeyDown}
                    disabled={isStreaming || readOnlyOffline}
                    placeholder={readOnlyOffline ? "Offline (read-only)" : "Message"}
                    className={`block w-full m-0 p-0 bg-transparent text-[16px] text-[var(--wa-ink)] placeholder:text-[var(--wa-muted)] outline-none resize-none leading-[22px] max-h-[130px] disabled:cursor-not-allowed ${
                      inputHasArabic ? "font-arabic" : "font-sans"
                    }`}
                  />
                </div>
              )}

              {/* Circular Action Button: Stop (streaming) | Send (text non-empty) | Mic (text empty) */}
              {isStreaming ? (
                <button
                  type="button"
                  onClick={handleStop}
                  aria-label="Stop generation"
                  className="w-[38px] h-[38px] rounded-full bg-[var(--wa-red)] hover:opacity-90 text-white flex items-center justify-center shrink-0 cursor-pointer transition-opacity"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                </button>
              ) : input.trim() && recPhase === "idle" ? (
                <button
                  type="button"
                  onClick={() => void sendMessage()}
                  disabled={readOnlyOffline}
                  aria-label="Send message"
                  className="w-[38px] h-[38px] rounded-full bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] disabled:bg-[var(--wa-bar-border)] text-white flex items-center justify-center shrink-0 cursor-pointer disabled:cursor-not-allowed transition-colors"
                >
                  <Send className="w-[17px] h-[17px] -translate-x-[1.25px] translate-y-[1.25px]" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  onPointerDown={(e) => void handleMicPointerDown(e)}
                  onPointerMove={handleMicPointerMove}
                  onPointerUp={handleMicPointerUpOrCancel}
                  onPointerCancel={handleMicPointerUpOrCancel}
                  onContextMenu={(e) => e.preventDefault()}
                  aria-label="Hold to record voice message"
                  className={`w-[38px] h-[38px] rounded-full text-white flex items-center justify-center shrink-0 touch-none select-none cursor-pointer disabled:bg-[var(--wa-bar-border)] disabled:cursor-not-allowed transition-transform duration-150 ${
                    recPhase === "holding"
                      ? "bg-[var(--wa-red)] scale-[1.22] shadow-[0_6px_20px_rgba(241,38,52,0.4)]"
                      : "bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)]"
                  }`}
                >
                  <Mic className="w-[18px] h-[18px]" />
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export default React.memo(ChatView)

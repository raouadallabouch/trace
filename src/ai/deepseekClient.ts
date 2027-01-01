import { validateWriteSqlGuards, type TraceSqliteEngine } from "@/db/sqliteEngine"
import { getChannelConfig } from "./channels"
import { buildChannelSystemPrompt } from "./systemPrompt"
import {
  describeProposedWriteTool,
  executeToolCall,
  getToolsForChannel,
  isMutatingToolName,
  type ProposedWriteAction,
} from "./tools"
import type {
  AppSettings,
  ChatChannelId,
  ChatMessage,
  DeepSeekApiMessage,
  DeepSeekToolCall,
  TokenUsage,
  ToolExecutionReceipt,
} from "@/types"

const MAX_TOOL_ROUNDS = 12
const MAX_HISTORY_MESSAGES = 24

export interface StreamCallbacks {
  onContentDelta?: (fullContent: string) => void
  onReasoningDelta?: (fullReasoning: string) => void
  onToolStart?: (toolName: string) => void
  onToolReceipt?: (receipt: ToolExecutionReceipt) => void
}

export interface RunAgentTurnResult {
  content: string
  reasoningContent: string
  toolReceipts: ToolExecutionReceipt[]
  apiTurnMessages: DeepSeekApiMessage[]
  tokenUsage?: TokenUsage
}

export interface DeepSeekConnectionResult {
  ok: boolean
  models: string[]
  hasFlashModel: boolean
  error?: string
}

export async function testDeepSeekConnection(
  apiKey: string,
  apiBaseUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<DeepSeekConnectionResult> {
  const key = apiKey.trim()
  if (!key) {
    return { ok: false, models: [], hasFlashModel: false, error: "API key is empty." }
  }
  const base = apiBaseUrl.trim().replace(/\/+$/, "")

  try {
    const res = await fetchImpl(`${base}/models`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${key}`,
      },
    })

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}))
      const msg =
        (errBody as { error?: { message?: string } })?.error?.message ||
        `HTTP ${res.status} ${res.statusText}`
      return { ok: false, models: [], hasFlashModel: false, error: msg }
    }

    const data = (await res.json()) as { data?: Array<{ id: string }> }
    const models = Array.isArray(data.data) ? data.data.map((m) => m.id) : []
    return {
      ok: true,
      models,
      hasFlashModel: models.includes("deepseek-flash"),
    }
  } catch (err) {
    return {
      ok: false,
      models: [],
      hasFlashModel: false,
      error: err instanceof Error ? err.message : "Network error reaching DeepSeek API.",
    }
  }
}

interface RawUsagePayload {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
}

function parseRawUsage(raw: RawUsagePayload | null | undefined): TokenUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const promptTokens =
    typeof raw.prompt_tokens === "number" && Number.isFinite(raw.prompt_tokens) && raw.prompt_tokens > 0
      ? Math.round(raw.prompt_tokens)
      : 0
  const completionTokens =
    typeof raw.completion_tokens === "number" &&
    Number.isFinite(raw.completion_tokens) &&
    raw.completion_tokens > 0
      ? Math.round(raw.completion_tokens)
      : 0
  const rawTotal =
    typeof raw.total_tokens === "number" && Number.isFinite(raw.total_tokens) && raw.total_tokens > 0
      ? Math.round(raw.total_tokens)
      : 0
  const totalTokens = Math.max(rawTotal, promptTokens + completionTokens)
  if (totalTokens <= 0) return undefined
  return { promptTokens, completionTokens, totalTokens }
}

interface ParsedCompletion {
  content: string
  reasoningContent: string
  toolCalls: DeepSeekToolCall[]
  finishReason: string | null
  usage?: TokenUsage
}

async function readCompletionResponse(
  res: Response,
  callbacks: {
    onContentChunk?: (chunk: string) => void
    onReasoningChunk?: (chunk: string) => void
  }
): Promise<ParsedCompletion> {
  const contentType = res.headers.get("content-type") ?? ""

  // Non-streaming JSON fallback
  if (contentType.includes("application/json")) {
    const json = (await res.json()) as {
      usage?: RawUsagePayload | null
      choices?: Array<{
        finish_reason?: string | null
        message?: {
          content?: string | null
          reasoning_content?: string | null
          tool_calls?: DeepSeekToolCall[]
        }
      }>
    }
    const choice = json.choices?.[0]
    const content = choice?.message?.content ?? ""
    const reasoningContent = choice?.message?.reasoning_content ?? ""
    if (reasoningContent) callbacks.onReasoningChunk?.(reasoningContent)
    if (content) callbacks.onContentChunk?.(content)
    return {
      content,
      reasoningContent,
      toolCalls: choice?.message?.tool_calls ?? [],
      finishReason: choice?.finish_reason ?? null,
      usage: parseRawUsage(json.usage),
    }
  }

  // Standard OpenAI / DeepSeek SSE streaming
  if (!res.body) {
    throw new Error("Empty response body from DeepSeek API.")
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder("utf-8")
  let buffer = ""
  let content = ""
  let reasoningContent = ""
  let finishReason: string | null = null
  let usage: TokenUsage | undefined

  const toolCallsByIndex = new Map<
    number,
    { id: string; type: "function"; function: { name: string; arguments: string } }
  >()

  const processLine = (rawLine: string) => {
    const line = rawLine.trim()
    if (!line || !line.startsWith("data:")) return
    const payload = line.slice(5).trim()
    if (!payload || payload === "[DONE]") return

    let parsed: {
      usage?: RawUsagePayload | null
      choices?: Array<{
        finish_reason?: string | null
        delta?: {
          content?: string | null
          reasoning_content?: string | null
          tool_calls?: Array<{
            index?: number
            id?: string
            type?: "function"
            function?: {
              name?: string
              arguments?: string
            }
          }>
        }
      }>
    }

    try {
      parsed = JSON.parse(payload)
    } catch {
      return
    }

    const parsedUsage = parseRawUsage(parsed.usage)
    if (parsedUsage) {
      usage = parsedUsage
    }

    const choice = parsed.choices?.[0]
    if (!choice) return
    if (choice.finish_reason) {
      finishReason = choice.finish_reason
    }

    const delta = choice.delta
    if (!delta) return

    if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) {
      reasoningContent += delta.reasoning_content
      callbacks.onReasoningChunk?.(delta.reasoning_content)
    }

    if (typeof delta.content === "string" && delta.content.length > 0) {
      content += delta.content
      callbacks.onContentChunk?.(delta.content)
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc.index === "number" ? tc.index : 0
        const existing = toolCallsByIndex.get(idx) ?? {
          id: tc.id ?? `call_${idx}`,
          type: "function" as const,
          function: { name: "", arguments: "" },
        }
        if (tc.id) existing.id = tc.id
        if (tc.function?.name) existing.function.name += tc.function.name
        if (tc.function?.arguments) existing.function.arguments += tc.function.arguments
        toolCallsByIndex.set(idx, existing)
      }
    }
  }

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ""
    for (const line of lines) {
      processLine(line)
    }
  }

  if (buffer.trim()) {
    processLine(buffer)
  }

  const orderedToolCalls = Array.from(toolCallsByIndex.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => tc)
    .filter((tc) => tc.function.name.length > 0)

  return {
    content,
    reasoningContent,
    toolCalls: orderedToolCalls,
    finishReason,
    usage,
  }
}

/**
 * Reconstructs API history from stored ChatMessages, preserving exact DeepSeek
 * assistant reasoning_content & tool_calls blocks across turns.
 */
export function buildApiHistory(
  priorMessages: ChatMessage[],
  thinkingEnabled: boolean
): DeepSeekApiMessage[] {
  const recent = priorMessages.slice(-MAX_HISTORY_MESSAGES)
  const out: DeepSeekApiMessage[] = []

  for (const msg of recent) {
    if (msg.error && !msg.content) continue
    if (msg.role === "user") {
      out.push({ role: "user", content: msg.content })
    } else if (msg.role === "assistant") {
      if (msg.apiTurnMessages && msg.apiTurnMessages.length > 0) {
        for (const turnMsg of msg.apiTurnMessages) {
          if (turnMsg.role === "assistant") {
            const copy: DeepSeekApiMessage = {
              role: "assistant",
              content: turnMsg.content,
              ...(turnMsg.tool_calls ? { tool_calls: turnMsg.tool_calls } : {}),
            }
            // Crucial DeepSeek Thinking+Tools rule: always preserve reasoning_content when thinking is enabled
            if (thinkingEnabled) {
              copy.reasoning_content = turnMsg.reasoning_content ?? ""
            }
            out.push(copy)
          } else {
            out.push({ ...turnMsg })
          }
        }
      } else {
        const assistantMsg: DeepSeekApiMessage = {
          role: "assistant",
          content: msg.content,
        }
        if (thinkingEnabled) {
          assistantMsg.reasoning_content = msg.reasoningContent ?? ""
        }
        out.push(assistantMsg)
      }
    }
  }

  return out
}

function classifyApiError(status: number, bodyText: string): string {
  if (status === 401) {
    return "Invalid DeepSeek API key. Check your key in Settings."
  }
  if (status === 402) {
    return "Your DeepSeek account is out of credits. Top up your DeepSeek balance and try again."
  }
  if (status === 429) {
    return "Too many requests right now. Wait a few seconds and try again."
  }
  if (status >= 500) {
    return "DeepSeek is temporarily unavailable. Please try again in a moment."
  }
  let detail = ""
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string } }
    detail = parsed.error?.message ?? ""
  } catch {
    detail = ""
  }
  return detail && detail.length <= 160
    ? `Could not complete the request: ${detail}`
    : "Could not reach DeepSeek right now. Please try again."
}

export async function runAccountantTurn(params: {
  channelId?: ChatChannelId
  userInput: string
  priorMessages: ChatMessage[]
  settings: AppSettings
  engine: TraceSqliteEngine
  callbacks?: StreamCallbacks
  authorizeWriteBatch?: (
    actions: ProposedWriteAction[]
  ) => Promise<{ approved: boolean; reason?: string }>
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  now?: Date
}): Promise<RunAgentTurnResult> {
  const {
    channelId = "accountant",
    userInput,
    priorMessages,
    settings,
    engine,
    callbacks = {},
    authorizeWriteBatch,
    signal,
    fetchImpl = fetch,
    now = new Date(),
  } = params

  const apiKey = settings.apiKey.trim()
  if (!apiKey) {
    throw new Error("No DeepSeek API key configured. Paste your API key in Settings first.")
  }

  const baseUrl = settings.apiBaseUrl.trim().replace(/\/+$/, "")
  const thinkingEnabled = false
  const channelConfig = getChannelConfig(channelId)
  const channelTools = getToolsForChannel(channelId)

  // Refresh dynamic context right before starting the turn
  const buildSystemMsg = (): DeepSeekApiMessage => ({
    role: "system",
    content: buildChannelSystemPrompt(channelId, {
      settings: {
        ...settings,
      },
      accounts: engine.listAccounts(false),
      debts: engine.listDebts(),
      schema: engine.getSchemaInfo(),
      now,
    }),
  })

  const messages: DeepSeekApiMessage[] = [
    buildSystemMsg(),
    ...buildApiHistory(priorMessages, thinkingEnabled),
    { role: "user", content: userInput },
  ]

  const allReceipts: ToolExecutionReceipt[] = []
  const turnMessages: DeepSeekApiMessage[] = []
  let combinedReasoning = ""
  let finalContent = ""
  let totalPromptTokens = 0
  let totalCompletionTokens = 0
  let totalTurnTokens = 0

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const requestBody: Record<string, unknown> = {
      model: "deepseek-flash",
      messages,
      tools: channelTools,
      tool_choice: "auto",
      stream: true,
      stream_options: { include_usage: true },
      thinking: { type: "disabled" },
    }

    const res = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(requestBody),
      signal,
    })

    if (!res.ok) {
      const errText = await res.text().catch(() => "")
      throw new Error(classifyApiError(res.status, errText))
    }

    let roundContent = ""
    let roundReasoning = ""

    const completion = await readCompletionResponse(res, {
      onReasoningChunk: (chunk) => {
        roundReasoning += chunk
        const preview = combinedReasoning
          ? `${combinedReasoning}\n\n${roundReasoning}`
          : roundReasoning
        callbacks.onReasoningDelta?.(preview)
      },
      onContentChunk: (chunk) => {
        roundContent += chunk
        callbacks.onContentDelta?.(roundContent)
      },
    })

    if (completion.usage) {
      totalPromptTokens += completion.usage.promptTokens
      totalCompletionTokens += completion.usage.completionTokens
      totalTurnTokens += completion.usage.totalTokens
    }

    if (completion.reasoningContent) {
      combinedReasoning = combinedReasoning
        ? `${combinedReasoning}\n\n${completion.reasoningContent}`
        : completion.reasoningContent
    }

    const assistantMsg: DeepSeekApiMessage = {
      role: "assistant",
      content: completion.content || null,
      ...(completion.toolCalls.length > 0 ? { tool_calls: completion.toolCalls } : {}),
    }
    // Preserve reasoning_content verbatim on EVERY assistant turn when Thinking is enabled
    if (thinkingEnabled) {
      assistantMsg.reasoning_content = completion.reasoningContent
    }

    messages.push(assistantMsg)
    turnMessages.push(assistantMsg)

    if (completion.toolCalls.length === 0) {
      finalContent = completion.content
      break
    }

    // Pre-validate execute_sql_write calls BEFORE asking the user for permission/biometrics so
    // blocked internal SQL attempts (such as direct accounts.balance edits) bounce straight back
    // to the model to self-correct without wasting approval prompts or leaking SQL jargon into UI.
    const preBlockedErrors = new Map<string, string>()
    for (const tc of completion.toolCalls) {
      if (
        tc.function.name === "execute_sql_write" &&
        channelConfig.allowedTools.includes("execute_sql_write")
      ) {
        try {
          const parsedArgs = tc.function.arguments ? JSON.parse(tc.function.arguments) : {}
          const guardErr = validateWriteSqlGuards(String(parsedArgs.sql ?? ""), false)
          if (guardErr) {
            preBlockedErrors.set(tc.id, guardErr)
          }
        } catch {
          // Malformed JSON will be handled cleanly during execution
        }
      }
    }

    // Gate ALL valid mutating / destructive tool calls in this round behind explicit user permission
    const mutatingCalls = completion.toolCalls.filter(
      (tc) =>
        !preBlockedErrors.has(tc.id) &&
        isMutatingToolName(tc.function.name) &&
        channelConfig.allowedTools.includes(tc.function.name)
    )

    let batchWriteDecision: { approved: boolean; reason?: string } | null = null
    if (mutatingCalls.length > 0 && authorizeWriteBatch) {
      const proposedActions = mutatingCalls.map((tc) => describeProposedWriteTool(tc, engine))
      batchWriteDecision = await authorizeWriteBatch(proposedActions)
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError")
      }
    }

    // Execute every requested tool sequentially so dependent SQL statements stay deterministic
    for (const tc of completion.toolCalls) {
      const preGuardErr = preBlockedErrors.get(tc.id)
      if (preGuardErr) {
        const toolMsg: DeepSeekApiMessage = {
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            ok: false,
            error: preGuardErr,
          }),
        }
        messages.push(toolMsg)
        turnMessages.push(toolMsg)
        continue
      }

      const isGatedWrite =
        isMutatingToolName(tc.function.name) &&
        channelConfig.allowedTools.includes(tc.function.name)

      if (isGatedWrite && batchWriteDecision && !batchWriteDecision.approved) {
        const declineReason =
          batchWriteDecision.reason || "Permission declined by the user. Nothing was changed."
        const receipt: ToolExecutionReceipt = {
          id: `rcpt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
          toolName: tc.function.name,
          status: "declined",
          mutatedDb: false,
          summary: "Nothing was changed.",
        }
        allReceipts.push(receipt)
        callbacks.onToolReceipt?.(receipt)

        const toolMsg: DeepSeekApiMessage = {
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            ok: false,
            declined_by_user: true,
            error: `${declineReason} Do not retry this modification unless the user asks again.`,
          }),
        }
        messages.push(toolMsg)
        turnMessages.push(toolMsg)
        continue
      }

      callbacks.onToolStart?.(tc.function.name)
      const { toolResultJson, receipt } = await executeToolCall(
        tc,
        engine,
        now,
        channelConfig.allowedTools
      )
      // Hide failed read-only internal retries (query_sql / calculate / schema lookups) from
      // the user's Actions panel while still returning the exact error to the model so it
      // self-corrects cleanly without alarming non-technical users.
      const isInternalReadError =
        receipt.status === "error" && !isMutatingToolName(tc.function.name)
      if (!isInternalReadError) {
        allReceipts.push(receipt)
        callbacks.onToolReceipt?.(receipt)
      }

      const toolMsg: DeepSeekApiMessage = {
        role: "tool",
        tool_call_id: tc.id,
        content: toolResultJson,
      }
      messages.push(toolMsg)
      turnMessages.push(toolMsg)
    }

    // Safety fallback if the model kept calling tools up to the cap
    if (round === MAX_TOOL_ROUNDS - 1 && !finalContent) {
      finalContent =
        completion.content ||
        "Completed the requested database steps (reached tool-call step limit for a single turn)."
    }
  }

  return {
    content: finalContent,
    reasoningContent: combinedReasoning,
    toolReceipts: allReceipts,
    apiTurnMessages: turnMessages,
    ...(totalTurnTokens > 0
      ? {
          tokenUsage: {
            promptTokens: totalPromptTokens,
            completionTokens: totalCompletionTokens,
            totalTokens: totalTurnTokens,
          },
        }
      : {}),
  }
}

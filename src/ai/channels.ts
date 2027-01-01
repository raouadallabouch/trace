import type { ChatChannelId, ChatMessage } from "@/types"

export interface ChannelStarterPrompt {
  label: string
  text: string
  rtl?: boolean
}

export interface TraceChannelConfig {
  id: ChatChannelId
  name: string
  shortSubtitle: string
  badge: string | null
  kind: "ai" | "calculator"
  readOnlyAi: boolean
  allowedTools: readonly string[]
  heroKicker: string
  heroTitle: string
  heroBody: string
  placeholder: string
  starters: ChannelStarterPrompt[]
}

export const READ_ONLY_TOOL_NAMES = [
  "calculate",
  "get_database_schema",
  "query_sql",
] as const

export const ACCOUNTANT_TOOL_NAMES = [
  "calculate",
  "get_database_schema",
  "query_sql",
  "create_account",
  "record_transaction",
  "delete_transaction",
  "record_transfer",
  "manage_debt",
  "manage_memory",
  "update_custom_instructions",
  "execute_sql_write",
  "update_user_profile",
] as const

/**
 * Permanently ordered list of Trace's 4 specialized chats.
 * Order NEVER reshuffles: Accountant always remains pinned at #1.
 */
export const TRACE_CHANNELS: readonly TraceChannelConfig[] = [
  {
    id: "accountant",
    name: "Accountant",
    shortSubtitle: "Balances, spending & debts",
    badge: null,
    kind: "ai",
    readOnlyAi: false,
    allowedTools: ACCOUNTANT_TOOL_NAMES,
    heroKicker: "BOOKKEEPING · BALANCES · DEBTS",
    heroTitle: "Every account, expense, and debt audited accurately.",
    heroBody:
      "Log balances, income, spending, transfers, and loans in English or Arabic. Unexplained balance differences are always verified before changing your records.",
    placeholder: "Log an expense, balance, transfer, or debt in English or العربية...",
    starters: [
      {
        label: "OPENING BALANCE",
        text: "I currently have 1,500 dh in cash. Please create my Cash account.",
      },
      {
        label: "RECORD A DEBT",
        text: "I borrowed 100 dh from Mohamed in cash today.",
      },
      {
        label: "BALANCE CHECK",
        text: "My cash balance is now 1,280.",
      },
      {
        label: "العربية (MSA)",
        text: "أريد أن أبدأ بتتبع مصاريفي وحساباتي المالية بدقة.",
        rtl: true,
      },
    ],
  },
  {
    id: "calculator",
    name: "Calculator",
    shortSubtitle: "Instant math & account shortcuts",
    badge: "LOCAL",
    kind: "calculator",
    readOnlyAi: true,
    allowedTools: [],
    heroKicker: "ZERO-AI · OFFLINE DECIMAL CALCULATOR",
    heroTitle: "Instant exact math with live account balances.",
    heroBody:
      "Use the keypad or keyboard, tap any account chip or /total to drop live balances into expressions, and chain results with ANS.",
    placeholder: "Type math or tap keypad...",
    starters: [],
  },
  {
    id: "analyst",
    name: "Analyst",
    shortSubtitle: "Spending, totals & breakdowns",
    badge: "READ-ONLY",
    kind: "ai",
    readOnlyAi: true,
    allowedTools: READ_ONLY_TOOL_NAMES,
    heroKicker: "READ-ONLY FINANCIAL ANALYST",
    heroTitle: "Ask anything about your numbers without changing them.",
    heroBody:
      "Inspect spending breakdowns, cash flow, net worth, account totals, and open debts. Analyst can never modify your balances or records.",
    placeholder: "Ask about your spending, totals, trends, or debts...",
    starters: [
      {
        label: "NET WORTH SUMMARY",
        text: "Give me a breakdown of all my current balances and open debts.",
      },
      {
        label: "SPENDING BREAKDOWN",
        text: "Summarize my spending by category this month.",
      },
      {
        label: "LARGEST EXPENSES",
        text: "What were my top 5 largest expenses?",
      },
      {
        label: "ملخص الحسابات",
        text: "أعطني ملخصا سريعا لحساباتي ومصاريفي الأخيرة.",
        rtl: true,
      },
    ],
  },
  {
    id: "advisor",
    name: "Advisor",
    shortSubtitle: "Affordability, budgets & goals",
    badge: "READ-ONLY",
    kind: "ai",
    readOnlyAi: true,
    allowedTools: READ_ONLY_TOOL_NAMES,
    heroKicker: "READ-ONLY FINANCIAL ADVISOR",
    heroTitle: "Test decisions and savings goals against your real balances.",
    heroBody:
      "Check affordability, run savings timelines, and weigh financial trade-offs grounded in your actual accounts and obligations without touching your records.",
    placeholder: "Ask if you can afford something, plan a budget, or set a target...",
    starters: [
      {
        label: "AFFORDABILITY CHECK",
        text: "Based on my current accounts and open debts, how much can I safely spend right now?",
      },
      {
        label: "SAVINGS TARGET",
        text: "How much should I save each month to build an extra 10,000 in 6 months?",
      },
      {
        label: "DEBT PAYOFF PLAN",
        text: "Review what I owe and suggest a simple repayment order.",
      },
      {
        label: "تخطيط الميزانية",
        text: "ساعدني في وضع ميزانية شهرية بسيطة بناء على وضعي المالي الحالي.",
        rtl: true,
      },
    ],
  },
] as const

export function getChannelConfig(id: ChatChannelId): TraceChannelConfig {
  return TRACE_CHANNELS.find((c) => c.id === id) ?? TRACE_CHANNELS[0]
}

export function getMessageChannelId(msg: ChatMessage): ChatChannelId {
  return msg.channelId ?? "accountant"
}

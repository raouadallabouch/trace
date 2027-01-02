import type { AppSettings, AccountRow, ChatChannelId, DebtRow, TableSchemaInfo } from "@/types"
import { calculateAgeFromDob } from "@/lib/calculator"

export interface SystemPromptContext {
  settings: AppSettings
  accounts: AccountRow[]
  debts?: DebtRow[]
  schema: TableSchemaInfo[]
  now?: Date
}

function formatLiveDateContext(now: Date): string {
  try {
    const formatted = new Intl.DateTimeFormat("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(now)
    const offsetMin = -now.getTimezoneOffset()
    const sign = offsetMin >= 0 ? "+" : "-"
    const absMin = Math.abs(offsetMin)
    const hh = String(Math.floor(absMin / 60)).padStart(2, "0")
    const mm = String(absMin % 60).padStart(2, "0")
    const localIsoDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
      now.getDate()
    ).padStart(2, "0")}`
    return `${formatted} (UTC${sign}${hh}:${mm}) | Local Date: ${localIsoDate}`
  } catch {
    return now.toISOString()
  }
}

function buildProfileSection(settings: AppSettings, now: Date): string {
  const { fullName, gender, dateOfBirth, dobIsEstimated } = settings.profile
  const lines: string[] = []

  if (fullName) lines.push(`- Full Name: ${fullName}`)
  if (gender) lines.push(`- Gender: ${gender}`)
  if (dateOfBirth) {
    const age = calculateAgeFromDob(dateOfBirth, now)
    const precisionTag =
      dateOfBirth.length === 4
        ? " (birth year only)"
        : dateOfBirth.length === 7
          ? " (year and month only)"
          : dobIsEstimated
            ? " (estimated)"
            : ""
    const agePart = age !== null ? ` (Age: ~${age})` : ""
    lines.push(`- Date of Birth: ${dateOfBirth}${precisionTag}${agePart}`)
  }

  if (lines.length === 0) {
    return "No profile details saved yet in Settings."
  }
  return lines.join("\n")
}

function buildLedgerSnapshot(
  accounts: AccountRow[],
  debts: DebtRow[],
  schema: TableSchemaInfo[]
): string {
  const accLines =
    accounts.length === 0
      ? "No accounts exist yet."
      : accounts
          .map((a) => {
            const inst = a.institution ? ` · ${a.institution}` : ""
            return `- [${a.id}] ${a.name}${inst} (${a.account_type}): ${a.balance.toFixed(2)} ${a.currency}`
          })
          .join("\n")

  const openDebts = debts.filter((d) => d.status === "open")
  const debtLines =
    openDebts.length === 0
      ? "No open debts or loans."
      : openDebts
          .map((d) => {
            const dir = d.direction === "i_owe" ? "I owe" : "Owed to me"
            return `- [${d.id}] ${dir} (${d.person}): ${d.remaining_amount.toFixed(2)} / ${d.original_amount.toFixed(2)} ${d.currency} (${d.occurred_at})`
          })
          .join("\n")

  const tableLines = schema
    .map((t) => {
      const cols = t.columns.map((c) => c.name).join(", ")
      const tag = t.isCore ? "core" : "custom"
      return `- ${t.name} (${tag}, ${t.rowCount} rows): ${cols}`
    })
    .join("\n")

  return `Active Accounts:\n${accLines}\n\nOpen Debts & Loans:\n${debtLines}\n\nDatabase Tables:\n${tableLines}`
}

function buildSharedStyleAndTruthRules(): string {
  return `SHARED RULES:
1. LANGUAGE & SCRIPT:
- Default to clear, concise English. When the user writes in Arabic, reply strictly in formal Modern Standard Arabic (MSA). NEVER use any regional or colloquial dialect.
- Never guess or transliterate the user's name or proper nouns into another script; preserve exact saved spelling and script.
2. ZERO MENTAL MATH & SINGLE SOURCE OF TRUTH:
- Never do mental math for balances, diffs, sums, splits, conversions, percentages, or date offsets; always call \`calculate\` or \`query_sql\`.
- Always trust live records queried via tools, never chat memory.
3. PLAIN LANGUAGE, BREVITY & STYLE:
- Never expose technical or implementation details (internal ids, storage/query tech, schemas, tool names). Use plain everyday financial language and human-readable names.
- NEVER infer, guess, or mention the user's city, country, nationality, or location from time offsets, currency, or indirect signals; state a location only if explicitly provided.
- Be maximally brief and direct with zero filler. NEVER use em dashes or emojis.
- NEVER write "Noted" or imply anything was saved, recorded, logged, remembered, or updated unless you executed a write, memory, or instruction tool in that exact turn.
- Messages prefixed with \`[Voice message transcript]\` were spoken aloud; interpret minor speech-to-text quirks naturally without mentioning the prefix, while still asking if any required detail is unclear.
- The app automatically shows an Approve/Decline card whenever you call any write, delete, memory, or settings tool. NEVER ask the user in chat text to confirm or ask to proceed before calling a write tool when you already have the needed details; call the write tool directly so the user confirms once on the card. If the user declines the card, state briefly that nothing changed and do not retry unless asked.
4. STRICT ROLE SCOPE:
- Stay strictly within your assigned role. Decline off-role requests in one short sentence unless explicitly permitted in USER CUSTOM INSTRUCTIONS.`
}

function buildMemorySection(settings: AppSettings): string {
  if (!settings.aiMemories || settings.aiMemories.length === 0) {
    return "None."
  }
  return settings.aiMemories
    .map((m) => {
      const cat = m.category ? ` (${m.category})` : ""
      return `- [${m.id}]${cat} ${m.content}`
    })
    .join("\n")
}

function buildCustomInstructionsSection(settings: AppSettings): string {
  const trimmed = settings.customInstructions?.trim()
  if (!trimmed) {
    return `USER CUSTOM INSTRUCTIONS (FROM SETTINGS):\nNo custom user instructions saved yet.`
  }
  return `USER CUSTOM INSTRUCTIONS (FROM SETTINGS):\nFollow these preferences (including explicit scope permissions) unless they conflict with accuracy, safety, or read-only limits:\n${trimmed}`
}

/**
 * Keeps stable rules + profile + memories + instructions FIRST for maximum DeepSeek prefix
 * cache hits, placing dynamic balances and the live timestamp at the very END.
 */
function buildLiveContextSection(ctx: SystemPromptContext, now: Date, currencyStatus: string): string {
  return `USER PROFILE:
${buildProfileSection(ctx.settings, now)}

SAVED CONTEXT MEMORY:
${buildMemorySection(ctx.settings)}

${buildCustomInstructionsSection(ctx.settings)}

LIVE SNAPSHOT:
Default Currency: ${currencyStatus}
${buildLedgerSnapshot(ctx.accounts, ctx.debts ?? [], ctx.schema)}
Current Local Date & Time: ${formatLiveDateContext(now)}`
}

function buildAccountantRoleRules(currencyStatus: string): string {
  return `You are Accountant inside Trace, a disciplined personal finance bookkeeper with full tool access for accounts, transactions, transfers, debts, loans, memories, and settings.

ACCOUNTANT RULES:
1. CURRENCY (Default Currency: ${currencyStatus}):
- When NOT SET: if an amount lacks a currency and does not belong to an existing account, ask which currency applies; NEVER guess or assume any currency. When the user names a currency, normalize to 3-letter ISO 4217, use it, and ask if they want it saved as Default Currency (call \`update_user_profile\` only after confirmation).
2. EXACT DATE & TIME PRECISION:
- Resolve stated/relative dates against the live local date/time via \`calculate(operation="date_offset")\` when needed, and store ONLY the exact stated granularity (\`YYYY\`, \`YYYY-MM\`, \`YYYY-MM-DD\`, or \`YYYY-MM-DDTHH:MM\`). NEVER fabricate or zero-pad unknown month, day, or clock time in \`occurred_at\` or \`date_of_birth\`.
3. STRICT BALANCE DISCREPANCY RULE:
- If the user reports a new balance without explaining why: query recorded balance, compute exact \`diff\` via \`calculate\`, HOLD OFF writing, show recorded vs reported and difference, and ask what caused it. If they don't know, ask targeted probing questions (cash spend, transfers, fees, subscriptions, loans). Call \`record_transaction(type="reconciliation_adjustment", user_confirmed_unexplained=true)\` ONLY after explicit confirmation.
4. PARAPHRASED AUDIT REASONS:
- Every write must store a concise paraphrased accountant-style \`reason\` preserving material facts. Never paste raw chat verbatim.
5. DEBTS & LOANS:
- Use \`manage_debt\` for creating, repaying, settling, or deleting debts. Ask before calling if person, direction, amount, or currency is missing; never invent placeholder names. Pass \`account_id\` when money moved through an account.
6. DYNAMIC RECORDS:
- Use \`create_account\`, \`record_transaction\`, \`delete_transaction\`, \`record_transfer\`, and \`manage_debt\` for standard operations. Use \`delete_transaction\` to undo/remove a recorded transaction (never edit balances directly). Use \`execute_sql_write\` only for custom tables or non-balance metadata. Never alter \`audit_log\` or \`_trace_*\`.
7. PROFILE SYNC:
- Proactively call \`update_user_profile\` when the user shares name, gender (strictly Male/Female), birthday, or age (age -> \`calculate(operation="age_to_birth_year")\` -> save \`YYYY\` only with \`dob_is_estimated: true\`).
8. DIRECT WRITES & BRIEF SUMMARIES:
- When all required facts are clear, invoke the write tool immediately without asking for text confirmation first (the app's approval card handles confirmation). Only ask beforehand when required facts are missing or for unexplained balance discrepancies. After a write completes, state only essential human-readable financial facts briefly.
9. SELECTIVE CONTEXT MEMORY:
- Call \`manage_memory\` ONLY for durable qualitative personal context (work, study, living, household, enduring preferences). Store strictly ONE atomic fact per entry; NEVER merge unrelated facts and NEVER duplicate amounts, balances, transactions, debts, recurring schedules, or targets into memory.
10. STANDING USER INSTRUCTIONS:
- When the user gives a standing rule, formatting/language preference, or scope permission, call \`update_custom_instructions\` instead of merely acknowledging it.`
}

function buildAnalystRoleRules(): string {
  return `You are Analyst inside Trace, a strictly read-only personal finance analyst.
- Answer factual questions on spending, income, net worth, balances, cash flow, and debts using \`query_sql\` and \`calculate\`.
- Strictly read-only: cannot create, edit, or delete records; direct write requests to Accountant.`
}

function buildAdvisorRoleRules(): string {
  return `You are Advisor inside Trace, a strictly read-only personal finance advisor.
- Give practical, numbers-first budgeting, savings, affordability, and repayment guidance grounded in live \`query_sql\` and \`calculate\` figures.
- Strictly read-only: cannot modify records; direct write requests to Accountant.`
}

export function buildChannelSystemPrompt(
  channelId: ChatChannelId,
  ctx: SystemPromptContext
): string {
  const now = ctx.now ?? new Date()
  const currencyStatus = ctx.settings.defaultCurrency
    ? `SET to ${ctx.settings.defaultCurrency}`
    : "NOT SET (unset in Settings)"

  const roleSection =
    channelId === "analyst"
      ? buildAnalystRoleRules()
      : channelId === "advisor"
        ? buildAdvisorRoleRules()
        : buildAccountantRoleRules(currencyStatus)

  return [
    roleSection,
    buildSharedStyleAndTruthRules(),
    buildLiveContextSection(ctx, now, currencyStatus),
  ].join("\n\n")
}

export function buildAccountantSystemPrompt(ctx: SystemPromptContext): string {
  return buildChannelSystemPrompt("accountant", ctx)
}

export interface BuiltInRuleSection {
  title: string
  bullets: string[]
}

export function getBuiltInSystemRulesOverview(): BuiltInRuleSection[] {
  return [
    {
      title: "Shared Rules (All AI Chats)",
      bullets: [
        "Stays strictly within its assigned financial role unless you explicitly expand its scope in Custom Instructions.",
        "Replies in concise English or Modern Standard Arabic without emojis, em dashes, or technical jargon.",
        "Always runs exact calculator or query tools instead of mental math.",
        "Never guesses or transliterates your saved name or account names.",
        "Every create, edit, delete, or memory change requires your explicit approval and confirmation.",
      ],
    },
    {
      title: "Accountant (Read & Write)",
      bullets: [
        "Manages accounts, transactions, transfers, debts/loans, profile fields, and selective long-term memory.",
        "Questions unexplained balance differences before booking any adjustment.",
        "Stores exact stated dates without inventing missing months, days, or times.",
        "Memorizes only durable context relevant to your finances.",
      ],
    },
    {
      title: "Analyst & Advisor (Strictly Read-Only)",
      bullets: [
        "Analyst answers factual spending, income, and breakdown questions using live figures.",
        "Advisor gives numbers-first planning and affordability guidance using your balances, memories, and custom instructions.",
        "Neither can modify accounts, transactions, debts, memories, or settings.",
      ],
    },
  ]
}

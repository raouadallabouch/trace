import { validateWriteSqlGuards, type TraceSqliteEngine } from "@/db/sqliteEngine"
import { getChannelConfig } from "./channels"
import { runCalculation, type CalculateToolInput } from "@/lib/calculator"
import { formatMoney, normalizeCurrencyCode } from "@/lib/rtl"
import {
  loadSettings,
  updateSettings,
  validateCurrencyOrNull,
  validateDateOfBirth,
  validateGender,
} from "@/lib/storage"
import type { ChatChannelId, DebtDirection, DeepSeekToolCall, ToolExecutionReceipt } from "@/types"

export const MUTATING_TOOL_NAMES = new Set<string>([
  "create_account",
  "record_transaction",
  "delete_transaction",
  "record_transfer",
  "manage_debt",
  "manage_memory",
  "update_custom_instructions",
  "execute_sql_write",
  "update_user_profile",
])

export function isMutatingToolName(toolName: string): boolean {
  return MUTATING_TOOL_NAMES.has(toolName)
}

/**
 * Validates EVERY mutating tool's arguments & database preconditions BEFORE showing the
 * user Approval Card or triggering biometric verification. Returns an error string for
 * the model to self-correct / ask the user, or null when the write is ready for approval.
 */
export function validateProposedWriteTool(
  toolCall: DeepSeekToolCall,
  engine: TraceSqliteEngine
): string | null {
  const toolName = toolCall.function.name
  if (!isMutatingToolName(toolName)) return null

  try {
    engine.assertWritable()
  } catch (err) {
    return err instanceof Error ? err.message : "Database is currently read-only."
  }

  let args: Record<string, unknown>
  try {
    args = toolCall.function.arguments ? JSON.parse(toolCall.function.arguments) : {}
  } catch (err) {
    return `Invalid JSON arguments for ${toolName}: ${(err as Error).message}`
  }

  const checkReason = (): string | null => {
    const r = typeof args.reason === "string" ? args.reason.trim() : ""
    return r.length < 3
      ? "An audit reason (paraphrased accountant note of at least 3 characters) is required."
      : null
  }

  switch (toolName) {
    case "create_account": {
      const name = typeof args.name === "string" ? args.name.trim() : ""
      if (!name) return "Account name is required."
      const currency = normalizeCurrencyCode(typeof args.currency === "string" ? args.currency : "")
      if (!/^[A-Z]{3,5}$/.test(currency)) {
        return "A valid 3-letter ISO currency code is required. Ask the user if currency is unknown."
      }
      if (args.initial_balance !== undefined && !Number.isFinite(Number(args.initial_balance))) {
        return "initial_balance must be a finite number."
      }
      return checkReason()
    }

    case "record_transaction": {
      const accId = typeof args.account_id === "string" ? args.account_id.trim() : ""
      if (!accId || !engine.getAccountById(accId)) {
        return `Account "${accId}" not found. Inspect accounts or ask the user which account was used.`
      }
      const txType = String(args.type ?? "")
      if (!["income", "expense", "opening_balance", "reconciliation_adjustment"].includes(txType)) {
        return `Unsupported transaction type "${txType}".`
      }
      const amount = Number(args.amount)
      if (!Number.isFinite(amount) || amount === 0) {
        return "Transaction amount must be a non-zero finite number. Ask the user for the amount first."
      }
      if (txType === "reconciliation_adjustment" && args.user_confirmed_unexplained !== true) {
        return "STRICT ACCOUNTANT RULE VIOLATION: reconciliation_adjustment requires user_confirmed_unexplained=true AFTER questioning the user and receiving explicit confirmation."
      }
      return checkReason()
    }

    case "delete_transaction": {
      const txId = typeof args.transaction_id === "string" ? args.transaction_id.trim() : ""
      if (!txId || !engine.getTransactionById(txId)) {
        return `Transaction "${txId}" not found. Query transactions first to get the exact transaction_id.`
      }
      return checkReason()
    }

    case "record_transfer": {
      const fromId = typeof args.from_account_id === "string" ? args.from_account_id.trim() : ""
      const toId = typeof args.to_account_id === "string" ? args.to_account_id.trim() : ""
      if (!fromId || !toId) return "Both from_account_id and to_account_id are required."
      if (fromId === toId) {
        return "Source and destination accounts must be different for a transfer."
      }
      const fromAcc = engine.getAccountById(fromId)
      const toAcc = engine.getAccountById(toId)
      if (!fromAcc) return `Source account "${fromId}" not found.`
      if (!toAcc) return `Destination account "${toId}" not found.`
      const amt = Math.abs(Number(args.amount))
      if (!Number.isFinite(amt) || amt <= 0) {
        return "Transfer amount must be positive."
      }
      if (
        fromAcc.currency !== toAcc.currency &&
        (typeof args.destination_amount !== "number" ||
          !Number.isFinite(args.destination_amount) ||
          args.destination_amount <= 0)
      ) {
        return `Cross-currency transfer (${fromAcc.currency} -> ${toAcc.currency}) requires explicit positive destination_amount.`
      }
      return checkReason()
    }

    case "manage_debt": {
      const action = String(args.action ?? "")
      if (!["create", "repayment", "settle", "delete"].includes(action)) {
        return `Unsupported debt action "${action}".`
      }
      const reasonErr = checkReason()
      if (reasonErr) return reasonErr

      const linkedAccId = typeof args.account_id === "string" ? args.account_id.trim() : ""
      const linkedAcc = linkedAccId ? engine.getAccountById(linkedAccId) : null
      if (linkedAccId && !linkedAcc) {
        return `Linked account "${linkedAccId}" not found.`
      }

      if (action === "create") {
        const person = typeof args.person === "string" ? args.person.trim() : ""
        if (!person) {
          return "Person or counterparty name is required to create a debt. Ask the user for the person's name first."
        }
        if (args.direction !== "owed_to_me" && args.direction !== "i_owe") {
          return "Direction must be 'owed_to_me' or 'i_owe'."
        }
        const amt = Math.abs(Number(args.amount))
        if (!Number.isFinite(amt) || amt <= 0) {
          return "Debt amount must be a positive number."
        }
        const currency = normalizeCurrencyCode(
          (typeof args.currency === "string" ? args.currency.trim() : "") || linkedAcc?.currency || ""
        )
        if (!/^[A-Z]{3,5}$/.test(currency)) {
          return "Currency is required for a debt record. Ask the user for the currency first."
        }
        if (linkedAcc && linkedAcc.currency !== currency) {
          return `Linked account "${linkedAcc.name}" uses ${linkedAcc.currency}, which does not match debt currency ${currency}.`
        }
        return null
      }

      // repayment / settle / delete: verify target debt resolves cleanly
      const debtId = typeof args.debt_id === "string" ? args.debt_id.trim() : ""
      let target = debtId ? engine.getDebtById(debtId) : null
      if (debtId && !target) {
        return `Debt "${debtId}" not found.`
      }
      if (!target) {
        const personQuery = typeof args.person === "string" ? args.person.trim().toLowerCase() : ""
        if (!personQuery) {
          return "Specify either debt_id or person to identify the debt."
        }
        const candidates = engine.listDebts("open").filter((d) => {
          const nameMatch = d.person.trim().toLowerCase() === personQuery
          const dirMatch = args.direction ? d.direction === args.direction : true
          return nameMatch && dirMatch
        })
        if (candidates.length === 0) {
          return `No open debt found for "${String(args.person ?? "")}".`
        }
        if (candidates.length > 1) {
          return `Multiple open debts match "${String(args.person ?? "")}". Specify debt_id or direction to disambiguate.`
        }
        target = candidates[0]
      }

      if (action === "repayment" || action === "settle") {
        if (target.status === "settled" || target.remaining_amount <= 0) {
          return `Debt with "${target.person}" is already settled.`
        }
        const payMag =
          action === "settle" && (args.amount === undefined || args.amount === null)
            ? target.remaining_amount
            : Math.abs(Number(args.amount))
        if (!Number.isFinite(payMag) || payMag <= 0) {
          return "Repayment amount must be a positive number."
        }
        if (linkedAcc && linkedAcc.currency !== target.currency) {
          return `Linked account "${linkedAcc.name}" uses ${linkedAcc.currency}, which does not match debt currency ${target.currency}.`
        }
      }
      return null
    }

    case "manage_memory": {
      const action = String(args.action ?? "add")
      if (!["add", "update", "delete"].includes(action)) {
        return `Unsupported memory action "${action}".`
      }
      const memories = loadSettings().aiMemories
      if (action === "delete" || action === "update") {
        const id = typeof args.memory_id === "string" ? args.memory_id.trim() : ""
        if (!id || !memories.some((m) => m.id === id)) {
          return `Memory "${id}" was not found.`
        }
      }
      if (action === "add" || action === "update") {
        const content = typeof args.content === "string" ? args.content.trim() : ""
        if (!content) return "Memory content cannot be empty."
      }
      return null
    }

    case "update_custom_instructions": {
      const action = String(args.action ?? "append")
      if (!["append", "replace", "clear"].includes(action)) {
        return `Unsupported instruction action "${action}".`
      }
      if (action !== "clear") {
        const text = typeof args.instructions === "string" ? args.instructions.trim() : ""
        if (!text) return "Instruction text cannot be empty."
      }
      return null
    }

    case "update_user_profile": {
      const hasAny =
        "full_name" in args ||
        "gender" in args ||
        "date_of_birth" in args ||
        "default_currency" in args
      if (!hasAny) return "No profile or settings fields provided to update_user_profile."
      try {
        if ("gender" in args) validateGender(args.gender)
        if ("date_of_birth" in args) validateDateOfBirth(args.date_of_birth)
        if ("default_currency" in args) validateCurrencyOrNull(args.default_currency)
      } catch (err) {
        return err instanceof Error ? err.message : "Invalid profile field value."
      }
      return null
    }

    case "execute_sql_write": {
      const sql = typeof args.sql === "string" ? args.sql : ""
      const guardErr = validateWriteSqlGuards(sql, false)
      if (guardErr) return guardErr
      return checkReason()
    }

    default:
      return null
  }
}

export type ProposedActionTone = "create" | "update" | "delete" | "memory" | "transfer"

export interface ProposedWriteAction {
  toolCallId: string
  toolName: string
  label: string
  tone: ProposedActionTone
  summary: string
  detail?: string
  destructive?: boolean
  meta?: {
    amountText?: string
    amountPositive?: boolean
    fromLabel?: string
    toLabel?: string
    balanceBefore?: string
    balanceAfter?: string
    badge?: string
    date?: string
    fields?: Array<{ key: string; value: string }>
  }
}

export interface OpenAiToolDefinition {
  type: "function"
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export const TRACE_TOOLS: OpenAiToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "calculate",
      description:
        "Exact decimal and date/time offset calculator. Use instead of mental math for arithmetic, balance diffs, sums, averages, percentages, birth year from age, or relative date/time offsets.",
      parameters: {
        type: "object",
        properties: {
          operation: {
            type: "string",
            enum: [
              "evaluate",
              "diff",
              "sum",
              "average",
              "percent",
              "age_to_birth_year",
              "date_offset",
            ],
          },
          expression: { type: "string", description: "Arithmetic expression (for evaluate)." },
          recorded_balance: { type: "number", description: "Recorded balance (for diff)." },
          reported_balance: { type: "number", description: "Reported balance (for diff)." },
          values: { type: "array", items: { type: "number" }, description: "Numbers (for sum/average)." },
          part: { type: "number", description: "Numerator (for percent)." },
          whole: { type: "number", description: "Denominator (for percent)." },
          age: { type: "number", description: "Age in years (returns YYYY)." },
          base_datetime: { type: "string", description: "Optional start local date/time (for date_offset)." },
          delta_minutes: { type: "number" },
          delta_hours: { type: "number" },
          delta_days: { type: "number" },
          delta_months: { type: "number" },
          delta_years: { type: "number" },
          precision: { type: "string", enum: ["minute", "date", "month", "year"] },
          decimals: { type: "integer" },
        },
        required: ["operation"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_database_schema",
      description: "Inspect all SQLite tables, columns, foreign keys, and row counts.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "query_sql",
      description:
        "Run a single read-only SQLite query (SELECT, WITH, PRAGMA, EXPLAIN). Use LIKE (not ILIKE) and SQLite datetime functions (not NOW()).",
      parameters: {
        type: "object",
        properties: {
          sql: { type: "string" },
          params: { type: "array", items: { type: ["string", "number", "null"] } },
        },
        required: ["sql"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_account",
      description:
        "Create a financial account (and opening transaction if initial_balance != 0). Never guess currency if unset.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string" },
          institution: { type: "string" },
          account_type: {
            type: "string",
            enum: ["checking", "savings", "passbook", "cash", "credit", "investment", "wallet", "other"],
          },
          currency: { type: "string", description: "ISO 4217 code." },
          initial_balance: { type: "number" },
          occurred_at: { type: "string", description: "Exact known ISO precision only." },
          notes: { type: "string" },
          reason: { type: "string", description: "Paraphrased audit note." },
        },
        required: ["name", "account_type", "currency", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "record_transaction",
      description:
        "Record income, expense, opening_balance, or reconciliation_adjustment and update account balance. For reconciliation_adjustment, set user_confirmed_unexplained=true only after explicit confirmation.",
      parameters: {
        type: "object",
        properties: {
          account_id: { type: "string" },
          type: {
            type: "string",
            enum: ["income", "expense", "opening_balance", "reconciliation_adjustment"],
          },
          amount: {
            type: "number",
            description: "Positive for income/expense; signed delta for adjustments.",
          },
          category: { type: "string" },
          merchant_or_party: { type: "string" },
          reason: { type: "string", description: "Paraphrased audit note." },
          occurred_at: { type: "string", description: "Exact known ISO precision only." },
          user_confirmed_unexplained: { type: "boolean" },
        },
        required: ["account_id", "type", "amount", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_transaction",
      description: "Delete a transaction by id and atomically restore its account balance.",
      parameters: {
        type: "object",
        properties: {
          transaction_id: { type: "string" },
          reason: { type: "string", description: "Paraphrased audit note." },
        },
        required: ["transaction_id", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "record_transfer",
      description: "Atomically transfer money between two accounts.",
      parameters: {
        type: "object",
        properties: {
          from_account_id: { type: "string" },
          to_account_id: { type: "string" },
          amount: { type: "number", description: "Positive source amount." },
          destination_amount: { type: "number", description: "Positive target amount for FX transfers." },
          reason: { type: "string", description: "Paraphrased audit note." },
          occurred_at: { type: "string", description: "Exact known ISO precision only." },
        },
        required: ["from_account_id", "to_account_id", "amount", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "manage_debt",
      description:
        "Create, repay, settle, or delete a debt/loan. Pass account_id if money moved through an account.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create", "repayment", "settle", "delete"] },
          debt_id: { type: "string" },
          person: { type: "string" },
          direction: { type: "string", enum: ["i_owe", "owed_to_me"] },
          amount: { type: "number" },
          currency: { type: "string" },
          account_id: { type: ["string", "null"] },
          occurred_at: { type: "string", description: "Exact known ISO precision only." },
          reason: { type: "string", description: "Paraphrased audit note." },
        },
        required: ["action", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "execute_sql_write",
      description:
        "Run SQLite DDL/DML for custom tables, schema changes, or non-balance metadata updates. Never edit accounts.balance, delete transactions, or touch audit_log.",
      parameters: {
        type: "object",
        properties: {
          sql: { type: "string" },
          params: { type: "array", items: { type: ["string", "number", "null"] } },
          summary: { type: "string" },
          reason: { type: "string", description: "Paraphrased audit note." },
        },
        required: ["sql", "summary", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_user_profile",
      description:
        "Update local Settings: full_name, gender ('Male'/'Female'/null), date_of_birth (exact known YYYY/YYYY-MM/YYYY-MM-DD only), and default_currency (only after explicit confirmation).",
      parameters: {
        type: "object",
        properties: {
          full_name: { type: ["string", "null"] },
          gender: { type: ["string", "null"], enum: ["Male", "Female", null] },
          date_of_birth: { type: ["string", "null"] },
          dob_is_estimated: { type: "boolean" },
          default_currency: { type: ["string", "null"] },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "manage_memory",
      description:
        "Add, update, or delete one atomic qualitative personal context memory. Never combine facts or duplicate amounts, balances, or recurring schedules.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["add", "update", "delete"] },
          memory_id: { type: "string" },
          content: { type: "string" },
          category: { type: "string" },
          reason: { type: "string" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_custom_instructions",
      description:
        "Append, replace, or clear saved Custom Instructions in Settings when the user gives a standing rule, formatting/language preference, or scope permission.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["append", "replace", "clear"] },
          instructions: { type: "string" },
          reason: { type: "string" },
        },
        required: ["action"],
      },
    },
  },
]

export function getToolsForChannel(channelId: ChatChannelId): OpenAiToolDefinition[] {
  const allowed = new Set(getChannelConfig(channelId).allowedTools)
  return TRACE_TOOLS.filter((tool) => allowed.has(tool.function.name))
}

function makeReceiptId(): string {
  return `rcpt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

/**
 * Produces a plain, human-readable preview of any proposed AI write/delete/update
 * using real account/person names (never raw SQL, JSON, or internal IDs).
 */
export function describeProposedWriteTool(
  toolCall: DeepSeekToolCall,
  engine: TraceSqliteEngine
): ProposedWriteAction {
  const toolName = toolCall.function.name
  let args: Record<string, unknown> = {}
  try {
    args = toolCall.function.arguments ? JSON.parse(toolCall.function.arguments) : {}
  } catch {
    args = {}
  }

  const accounts = engine.listAccounts(true)
  const findAccount = (id: unknown) =>
    typeof id === "string" ? accounts.find((a) => a.id === id) ?? null : null
  const reason = typeof args.reason === "string" && args.reason.trim() ? args.reason.trim() : undefined

  switch (toolName) {
    case "create_account": {
      const name = String(args.name ?? "New account").trim() || "New account"
      const currency = normalizeCurrencyCode(String(args.currency ?? "")) || ""
      const bal = typeof args.initial_balance === "number" ? args.initial_balance : 0
      const type = String(args.account_type ?? "account")
      const inst =
        typeof args.institution === "string" && args.institution.trim()
          ? args.institution.trim()
          : null
      const amountText = currency ? formatMoney(bal, currency) : String(bal)
      return {
        toolCallId: toolCall.id,
        toolName,
        label: "New account",
        tone: "create",
        summary: `Create "${name}"${inst ? ` at ${inst}` : ""} with ${amountText}`,
        detail: reason,
        meta: {
          amountText,
          amountPositive: bal >= 0,
          badge: type,
          fields: [
            { key: "Account", value: name },
            ...(inst ? [{ key: "Institution", value: inst }] : []),
          ],
        },
      }
    }

    case "record_transaction": {
      const acc = findAccount(args.account_id)
      const accName = acc?.name ?? "account"
      const currency = acc?.currency ?? ""
      const txType = String(args.type ?? "transaction")
      const rawAmount = typeof args.amount === "number" ? args.amount : 0
      const signedDelta = txType === "expense" ? -Math.abs(rawAmount) : rawAmount
      const amountText = currency
        ? formatMoney(
            signedDelta,
            currency,
            txType === "income" || txType === "adjustment" || txType === "reconciliation" || txType === "reconciliation_adjustment"
          )
        : String(rawAmount)

      const labelMap: Record<string, string> = {
        expense: "Expense",
        income: "Income",
        opening_balance: "Opening balance",
        adjustment: "Balance adjustment",
        reconciliation: "Reconciliation",
        reconciliation_adjustment: "Reconciliation",
      }
      const dateStr =
        typeof args.occurred_at === "string" && args.occurred_at.trim()
          ? args.occurred_at.trim()
          : undefined
      const isDestructive =
        txType === "adjustment" || txType === "reconciliation" || txType === "reconciliation_adjustment"
      const balanceBefore = acc ? formatMoney(acc.balance, acc.currency) : undefined
      const balanceAfter = acc ? formatMoney(acc.balance + signedDelta, acc.currency) : undefined
      const category =
        typeof args.category === "string" && args.category.trim() ? args.category.trim() : undefined

      return {
        toolCallId: toolCall.id,
        toolName,
        label: labelMap[txType] ?? "Transaction",
        tone: isDestructive ? "delete" : signedDelta >= 0 ? "create" : "update",
        summary: `${amountText} on "${accName}"${dateStr ? ` (${dateStr})` : ""}`,
        detail: reason,
        destructive: isDestructive,
        meta: {
          amountText,
          amountPositive: signedDelta >= 0,
          fromLabel: accName,
          balanceBefore,
          balanceAfter,
          badge: category,
          date: dateStr,
        },
      }
    }

    case "delete_transaction": {
      const txId = typeof args.transaction_id === "string" ? args.transaction_id.trim() : ""
      const tx = txId ? engine.getTransactionById(txId) : null
      const acc = tx ? findAccount(tx.account_id) : null
      const accName = acc?.name ?? "account"
      const amountText = tx ? formatMoney(Math.abs(tx.amount), tx.currency) : undefined
      const balanceBefore = acc ? formatMoney(acc.balance, acc.currency) : undefined
      const balanceAfter =
        acc && tx ? formatMoney(acc.balance - tx.amount, acc.currency) : undefined
      const txTypeBadge = tx ? tx.category || tx.type.replace(/_/g, " ") : "Transaction"

      return {
        toolCallId: toolCall.id,
        toolName,
        label: "Delete transaction",
        tone: "delete",
        destructive: true,
        summary: tx
          ? `Remove ${amountText} ${tx.type.replace(/_/g, " ")} on "${accName}"`
          : "Remove recorded transaction",
        detail: tx?.reason || reason,
        meta: {
          amountText,
          amountPositive: tx ? -tx.amount >= 0 : false,
          fromLabel: accName,
          balanceBefore,
          balanceAfter,
          badge: txTypeBadge,
          date: tx?.occurred_at,
        },
      }
    }

    case "record_transfer": {
      const fromAcc = findAccount(args.from_account_id)
      const toAcc = findAccount(args.to_account_id)
      const amount = typeof args.amount === "number" ? args.amount : 0
      const formattedAmt = fromAcc?.currency ? formatMoney(amount, fromAcc.currency) : String(amount)
      const fromName = fromAcc?.name ?? "account"
      const toName = toAcc?.name ?? "account"
      return {
        toolCallId: toolCall.id,
        toolName,
        label: "Transfer",
        tone: "transfer",
        summary: `Move ${formattedAmt} from "${fromName}" to "${toName}"`,
        detail: reason,
        meta: {
          amountText: formattedAmt,
          fromLabel: fromName,
          toLabel: toName,
          balanceBefore: fromAcc ? formatMoney(fromAcc.balance, fromAcc.currency) : undefined,
          balanceAfter: fromAcc
            ? formatMoney(fromAcc.balance - Math.abs(amount), fromAcc.currency)
            : undefined,
        },
      }
    }

    case "manage_debt": {
      const action = String(args.action ?? "create")
      const debts = engine.listDebts()
      const debt =
        typeof args.debt_id === "string" ? debts.find((d) => d.id === args.debt_id) ?? null : null
      const linkedAcc = findAccount(args.account_id)
      const linkedSuffix = linkedAcc ? ` via "${linkedAcc.name}"` : ""

      if (action === "delete") {
        const who = debt?.person ?? "contact"
        const amt = debt ? formatMoney(debt.remaining_amount, debt.currency) : undefined
        return {
          toolCallId: toolCall.id,
          toolName,
          label: "Delete debt",
          tone: "delete",
          summary: `Remove debt with ${who}${amt ? ` (${amt})` : ""}`,
          detail: reason,
          destructive: true,
          meta: {
            amountText: amt,
            fromLabel: who,
          },
        }
      }

      if (action === "settle") {
        const who = debt?.person ?? "contact"
        const amt = debt ? formatMoney(debt.remaining_amount, debt.currency) : undefined
        return {
          toolCallId: toolCall.id,
          toolName,
          label: "Settle debt",
          tone: "update",
          summary: `Mark debt with ${who}${amt ? ` (${amt})` : ""} as settled${linkedSuffix}`,
          detail: reason,
          meta: {
            amountText: amt,
            fromLabel: who,
            toLabel: linkedAcc?.name,
          },
        }
      }

      if (action === "repayment") {
        const who = debt?.person ?? "contact"
        const amt = typeof args.amount === "number" ? args.amount : 0
        const cur = debt?.currency ?? ""
        const amountText = cur ? formatMoney(amt, cur) : String(amt)
        return {
          toolCallId: toolCall.id,
          toolName,
          label: "Debt payment",
          tone: "update",
          summary: `Record ${amountText} payment for ${who}${linkedSuffix}`,
          detail: reason,
          meta: {
            amountText,
            fromLabel: who,
            toLabel: linkedAcc?.name,
          },
        }
      }

      const person = String(args.person ?? "contact").trim() || "contact"
      const dirLabel = args.direction === "owed_to_me" ? "Owed to you" : "You owe"
      const dirSentence = args.direction === "owed_to_me" ? `${person} owes you` : `You owe ${person}`
      const amt = typeof args.amount === "number" ? args.amount : 0
      const cur = normalizeCurrencyCode(String(args.currency ?? "")) || linkedAcc?.currency || ""
      const amountText = cur ? formatMoney(amt, cur) : String(amt)
      return {
        toolCallId: toolCall.id,
        toolName,
        label: "New debt",
        tone: "create",
        summary: `${dirSentence} ${amountText}${linkedSuffix}`,
        detail: reason,
        meta: {
          amountText,
          amountPositive: args.direction === "owed_to_me",
          badge: dirLabel,
          fromLabel: person,
          toLabel: linkedAcc?.name,
        },
      }
    }

    case "manage_memory": {
      const action = String(args.action ?? "add")
      const settings = loadSettings()
      const existing =
        typeof args.memory_id === "string"
          ? settings.aiMemories.find((m) => m.id === args.memory_id) ?? null
          : null
      const content =
        typeof args.content === "string" && args.content.trim()
          ? args.content.trim()
          : existing?.content ?? "Context note"
      const category =
        typeof args.category === "string" && args.category.trim()
          ? args.category.trim()
          : existing?.category ?? undefined

      if (action === "delete") {
        return {
          toolCallId: toolCall.id,
          toolName,
          label: "Forget memory",
          tone: "delete",
          summary: content,
          detail: reason,
          destructive: true,
          meta: {
            badge: category ?? "Memory",
          },
        }
      }

      return {
        toolCallId: toolCall.id,
        toolName,
        label: action === "update" ? "Update memory" : "Save memory",
        tone: "memory",
        summary: content,
        detail: reason,
        meta: {
          badge: category ?? "Context",
        },
      }
    }

    case "update_custom_instructions": {
      const action = String(args.action ?? "append")
      const text = typeof args.instructions === "string" ? args.instructions.trim() : ""
      if (action === "clear") {
        return {
          toolCallId: toolCall.id,
          toolName,
          label: "Clear instructions",
          tone: "delete",
          destructive: true,
          summary: "Clear saved custom instructions",
          detail: reason,
        }
      }
      return {
        toolCallId: toolCall.id,
        toolName,
        label: action === "replace" ? "Replace instructions" : "Add instruction",
        tone: "update",
        summary: text || "Update custom instructions in Settings",
        detail: reason,
        meta: {
          badge: "Instructions",
        },
      }
    }

    case "execute_sql_write": {
      const sql = String(args.sql ?? "")
      const summary =
        typeof args.summary === "string" && args.summary.trim()
          ? args.summary.trim()
          : "Modify saved records"
      const destructive = /\b(DELETE|DROP|TRUNCATE|ALTER)\b/i.test(sql)
      return {
        toolCallId: toolCall.id,
        toolName,
        label: destructive ? "Delete / Alter records" : "Update records",
        tone: destructive ? "delete" : "update",
        summary,
        detail: reason,
        destructive,
      }
    }

    case "update_user_profile": {
      const fields: Array<{ key: string; value: string }> = []
      if ("full_name" in args) {
        fields.push({ key: "Name", value: args.full_name ? String(args.full_name) : "Cleared" })
      }
      if ("gender" in args) {
        fields.push({ key: "Gender", value: args.gender ? String(args.gender) : "Cleared" })
      }
      if ("date_of_birth" in args) {
        fields.push({
          key: "Date of Birth",
          value: args.date_of_birth ? String(args.date_of_birth) : "Cleared",
        })
      }
      if ("default_currency" in args) {
        fields.push({
          key: "Default Currency",
          value: args.default_currency ? String(args.default_currency).toUpperCase() : "Cleared",
        })
      }
      return {
        toolCallId: toolCall.id,
        toolName,
        label: "Update Settings",
        tone: "update",
        summary:
          fields.length > 0
            ? fields.map((f) => `${f.key}: ${f.value}`).join(" · ")
            : "Update local profile settings",
        meta: { fields },
      }
    }

    default:
      return {
        toolCallId: toolCall.id,
        toolName,
        label: "Modify data",
        tone: "update",
        summary: "Apply requested change to your records",
        detail: reason,
      }
  }
}

function sanitizeUserReceiptError(raw: string, isMutating: boolean): string {
  if (/division by zero|modulo by zero/i.test(raw)) {
    return "Cannot divide by zero."
  }
  if (
    /\b(execute_sql_write|accounts\.balance|record_transaction|record_transfer|delete_transaction|manage_debt|manage_memory|update_custom_instructions|update_user_profile|audit_log|sqlite|sql|rowid|constraint failed|syntax error|no such table|no such column|json|unsupported character|unexpected token|missing closing|arithmetic expression|typeerror|referenceerror|pragma|query_sql|base_datetime|nan|undefined)\b/i.test(
      raw
    )
  ) {
    return isMutating ? "Could not save this change." : "Could not complete this check."
  }
  return raw
}

export async function executeToolCall(
  toolCall: DeepSeekToolCall,
  engine: TraceSqliteEngine,
  referenceDate: Date = new Date(),
  allowedToolNames?: readonly string[]
): Promise<{
  toolResultJson: string
  receipt: ToolExecutionReceipt
}> {
  const toolName = toolCall.function.name
  let args: Record<string, unknown> = {}

  if (allowedToolNames && !allowedToolNames.includes(toolName)) {
    const message = `Tool "${toolName}" is not permitted in this read-only chat. Direct write requests to Accountant.`
    return {
      toolResultJson: JSON.stringify({ ok: false, error: message }),
      receipt: {
        id: makeReceiptId(),
        toolName,
        status: "error",
        mutatedDb: false,
        summary: "Blocked in read-only chat",
        errorMessage: "This action is not permitted in a read-only chat. Send write requests to Accountant.",
      },
    }
  }

  try {
    args = toolCall.function.arguments ? JSON.parse(toolCall.function.arguments) : {}
  } catch (err) {
    const message = `Invalid JSON arguments for ${toolName}: ${(err as Error).message}`
    return {
      toolResultJson: JSON.stringify({ ok: false, error: message }),
      receipt: {
        id: makeReceiptId(),
        toolName,
        status: "error",
        mutatedDb: false,
        summary: "Could not process request",
        errorMessage: "Could not apply this change.",
      },
    }
  }

  try {
    switch (toolName) {
      case "calculate": {
        const result = runCalculation(args as unknown as CalculateToolInput, referenceDate)
        return {
          toolResultJson: JSON.stringify({ ok: true, ...result }),
          receipt: {
            id: makeReceiptId(),
            toolName,
            status: "success",
            mutatedDb: false,
            summary: `Calculated ${result.exactString}`,
            rawArgs: args,
          },
        }
      }

      case "get_database_schema": {
        const tables = engine.getSchemaInfo()
        return {
          toolResultJson: JSON.stringify({ ok: true, tables }),
          receipt: {
            id: makeReceiptId(),
            toolName,
            status: "success",
            mutatedDb: false,
            summary: "Checked financial overview",
          },
        }
      }

      case "query_sql": {
        const sql = String(args.sql ?? "")
        const params = Array.isArray(args.params)
          ? (args.params as Array<string | number | null>)
          : []
        const result = engine.queryReadOnly(sql, params)
        return {
          toolResultJson: JSON.stringify({ ok: true, ...result }),
          receipt: {
            id: makeReceiptId(),
            toolName,
            status: "success",
            mutatedDb: false,
            summary: `Reviewed ${result.rowCount} ${result.rowCount === 1 ? "record" : "records"}`,
            sql,
            rawArgs: args,
          },
        }
      }

      case "create_account": {
        const res = await engine.createAccount({
          name: String(args.name ?? ""),
          institution: typeof args.institution === "string" ? args.institution : null,
          account_type: typeof args.account_type === "string" ? args.account_type : "checking",
          currency: normalizeCurrencyCode(String(args.currency ?? "")),
          initial_balance: typeof args.initial_balance === "number" ? args.initial_balance : 0,
          occurred_at: typeof args.occurred_at === "string" ? args.occurred_at : undefined,
          notes: typeof args.notes === "string" ? args.notes : null,
          reason: String(args.reason ?? ""),
          actor: "ai",
          toolName: "create_account",
        })

        return {
          toolResultJson: JSON.stringify({
            ok: true,
            account: res.account,
            opening_transaction: res.openingTransaction,
            batch_id: res.batchId,
          }),
          receipt: {
            id: makeReceiptId(),
            toolName,
            status: "success",
            mutatedDb: true,
            summary: `Created account "${res.account.name}" (${res.account.balance.toFixed(2)} ${res.account.currency})`,
            reason: String(args.reason ?? ""),
            snapshotId: res.snapshotId,
            affectedTables: res.openingTransaction ? ["accounts", "transactions"] : ["accounts"],
            balanceChange: {
              accountName: res.account.name,
              currency: res.account.currency,
              before: 0,
              after: res.account.balance,
              delta: res.account.balance,
            },
            rawArgs: args,
          },
        }
      }

      case "record_transaction": {
        const res = await engine.recordTransaction({
          account_id: String(args.account_id ?? ""),
          type: args.type as "income" | "expense" | "opening_balance" | "reconciliation_adjustment",
          amount: Number(args.amount),
          category: typeof args.category === "string" ? args.category : null,
          merchant_or_party: typeof args.merchant_or_party === "string" ? args.merchant_or_party : null,
          reason: String(args.reason ?? ""),
          occurred_at: typeof args.occurred_at === "string" ? args.occurred_at : undefined,
          user_confirmed_unexplained: args.user_confirmed_unexplained === true,
          actor: "ai",
          toolName: "record_transaction",
        })

        const sign = res.delta >= 0 ? `+${res.delta.toFixed(2)}` : res.delta.toFixed(2)
        return {
          toolResultJson: JSON.stringify({
            ok: true,
            transaction: res.transaction,
            account: res.account,
            balance_before: res.balanceBefore,
            balance_after: res.balanceAfter,
            delta: res.delta,
            batch_id: res.batchId,
          }),
          receipt: {
            id: makeReceiptId(),
            toolName,
            status: "success",
            mutatedDb: true,
            summary: `${res.transaction.type.replace(/_/g, " ")}: ${sign} ${res.account.currency} on "${res.account.name}"`,
            reason: res.transaction.reason,
            snapshotId: res.snapshotId,
            affectedTables: ["transactions", "accounts"],
            balanceChange: {
              accountName: res.account.name,
              currency: res.account.currency,
              before: res.balanceBefore,
              after: res.balanceAfter,
              delta: res.delta,
            },
            rawArgs: args,
          },
        }
      }

      case "delete_transaction": {
        const txId = String(args.transaction_id ?? "").trim()
        const customReason = typeof args.reason === "string" ? args.reason.trim() : ""
        if (!txId) {
          throw new Error("Transaction id is required.")
        }
        const beforeTx = engine.getTransactionById(txId)
        const beforeAcc = beforeTx ? engine.getAccountById(beforeTx.account_id) : null
        const balanceBefore = beforeAcc ? beforeAcc.balance : null
        const res = await engine.deleteTransaction(txId, "ai", customReason || undefined)
        const acc = res.updatedAccount
        const delta = -res.deleted.amount

        return {
          toolResultJson: JSON.stringify({
            ok: true,
            deleted_transaction: res.deleted,
            account: acc,
            balance_before: balanceBefore,
            balance_after: acc ? acc.balance : null,
            delta,
          }),
          receipt: {
            id: makeReceiptId(),
            toolName,
            status: "success",
            mutatedDb: true,
            summary: `Removed ${formatMoney(Math.abs(res.deleted.amount), res.deleted.currency)} from "${acc?.name ?? "account"}"`,
            reason: customReason || res.deleted.reason,
            snapshotId: res.snapshotId,
            affectedTables: acc ? ["transactions", "accounts"] : ["transactions"],
            ...(acc && balanceBefore !== null
              ? {
                  balanceChange: {
                    accountName: acc.name,
                    currency: acc.currency,
                    before: balanceBefore,
                    after: acc.balance,
                    delta,
                  },
                }
              : {}),
            rawArgs: args,
          },
        }
      }

      case "record_transfer": {
        const res = await engine.recordTransfer({
          from_account_id: String(args.from_account_id ?? ""),
          to_account_id: String(args.to_account_id ?? ""),
          amount: Number(args.amount),
          destination_amount:
            typeof args.destination_amount === "number" ? args.destination_amount : undefined,
          reason: String(args.reason ?? ""),
          occurred_at: typeof args.occurred_at === "string" ? args.occurred_at : undefined,
          actor: "ai",
          toolName: "record_transfer",
        })

        return {
          toolResultJson: JSON.stringify({
            ok: true,
            from_account: res.fromAccount,
            to_account: res.toAccount,
            out_transaction: res.outTransaction,
            in_transaction: res.inTransaction,
            batch_id: res.batchId,
          }),
          receipt: {
            id: makeReceiptId(),
            toolName,
            status: "success",
            mutatedDb: true,
            summary: `Transferred ${Math.abs(res.outTransaction.amount).toFixed(2)} ${res.fromAccount.currency} from "${res.fromAccount.name}" to "${res.toAccount.name}"`,
            reason: res.outTransaction.reason,
            snapshotId: res.snapshotId,
            affectedTables: ["transactions", "accounts"],
            rawArgs: args,
          },
        }
      }

      case "manage_debt": {
        const action = String(args.action ?? "") as "create" | "repayment" | "settle" | "delete"
        const res = await engine.manageDebt({
          action,
          debt_id: typeof args.debt_id === "string" ? args.debt_id : undefined,
          person: typeof args.person === "string" ? args.person : undefined,
          direction:
            args.direction === "i_owe" || args.direction === "owed_to_me"
              ? (args.direction as DebtDirection)
              : undefined,
          amount: typeof args.amount === "number" ? args.amount : undefined,
          currency: typeof args.currency === "string" ? normalizeCurrencyCode(args.currency) : undefined,
          account_id: typeof args.account_id === "string" ? args.account_id : null,
          occurred_at: typeof args.occurred_at === "string" ? args.occurred_at : undefined,
          reason: String(args.reason ?? ""),
          actor: "ai",
          toolName: "manage_debt",
        })

        const dirLabel = res.debt.direction === "i_owe" ? "I owe" : "Owed to me"
        const summary =
          action === "create"
            ? `Recorded debt (${dirLabel} · ${res.debt.person}): ${res.debt.original_amount.toFixed(2)} ${res.debt.currency}`
            : action === "delete"
              ? `Deleted debt record (${res.debt.person})`
              : res.debt.status === "settled"
                ? `Settled debt with ${res.debt.person} (${res.debt.original_amount.toFixed(2)} ${res.debt.currency})`
                : `Updated debt (${res.debt.person}): ${res.debt.remaining_amount.toFixed(2)} ${res.debt.currency} remaining`

        return {
          toolResultJson: JSON.stringify({
            ok: true,
            debt: res.debt,
            linked_account: res.linkedAccount,
            linked_transaction: res.linkedTransaction,
            balance_before: res.balanceBefore,
            balance_after: res.balanceAfter,
            balance_delta: res.balanceDelta,
            batch_id: res.batchId,
          }),
          receipt: {
            id: makeReceiptId(),
            toolName,
            status: "success",
            mutatedDb: true,
            summary,
            reason: String(args.reason ?? ""),
            snapshotId: res.snapshotId,
            affectedTables: res.linkedAccount ? ["debts", "transactions", "accounts"] : ["debts"],
            ...(res.linkedAccount &&
            res.balanceBefore !== null &&
            res.balanceAfter !== null &&
            res.balanceDelta !== null
              ? {
                  balanceChange: {
                    accountName: res.linkedAccount.name,
                    currency: res.linkedAccount.currency,
                    before: res.balanceBefore,
                    after: res.balanceAfter,
                    delta: res.balanceDelta,
                  },
                }
              : {}),
            rawArgs: args,
          },
        }
      }

      case "execute_sql_write": {
        const sql = String(args.sql ?? "")
        const params = Array.isArray(args.params)
          ? (args.params as Array<string | number | null>)
          : []
        const summary = String(args.summary ?? "Executed SQL write")
        const reason = String(args.reason ?? "")
        const res = await engine.executeWriteSql({
          sql,
          params,
          summary,
          reason,
          actor: "ai",
          toolName: "execute_sql_write",
        })

        return {
          toolResultJson: JSON.stringify({
            ok: true,
            rows_modified: res.rowsModified,
            affected_tables: res.affectedTables,
            batch_id: res.batchId,
          }),
          receipt: {
            id: makeReceiptId(),
            toolName,
            status: "success",
            mutatedDb: true,
            summary,
            reason,
            sql,
            snapshotId: res.snapshotId,
            affectedTables: res.affectedTables,
            rawArgs: args,
          },
        }
      }

      case "manage_memory": {
        engine.assertWritable()
        const action = String(args.action ?? "add")
        const current = loadSettings()
        const memories = [...current.aiMemories]
        const nowIso = referenceDate.toISOString()

        if (action === "delete") {
          const id = String(args.memory_id ?? "").trim()
          const idx = memories.findIndex((m) => m.id === id)
          if (idx === -1) {
            throw new Error(`Memory "${id}" was not found.`)
          }
          const [removed] = memories.splice(idx, 1)
          updateSettings({ aiMemories: memories })
          if (engine.isCloudEnabled()) {
            await engine.syncMetaToCloud()
          }
          return {
            toolResultJson: JSON.stringify({
              ok: true,
              action: "delete",
              removed_memory: removed,
              total_memories: memories.length,
            }),
            receipt: {
              id: makeReceiptId(),
              toolName,
              status: "success",
              mutatedDb: false,
              summary: `Removed memory: ${removed.content}`,
              reason: typeof args.reason === "string" ? args.reason : undefined,
              rawArgs: args,
            },
          }
        }

        const content = String(args.content ?? "").trim()
        if (!content) {
          throw new Error("Memory content cannot be empty.")
        }
        const category =
          typeof args.category === "string" && args.category.trim()
            ? args.category.trim().slice(0, 32)
            : null

        if (action === "update") {
          const id = String(args.memory_id ?? "").trim()
          const idx = memories.findIndex((m) => m.id === id)
          if (idx === -1) {
            throw new Error(`Memory "${id}" was not found.`)
          }
          const updatedItem = {
            ...memories[idx],
            content: content.slice(0, 400),
            category: category ?? memories[idx].category ?? null,
            updatedAt: nowIso,
          }
          memories[idx] = updatedItem
          updateSettings({ aiMemories: memories })
          if (engine.isCloudEnabled()) {
            await engine.syncMetaToCloud()
          }
          return {
            toolResultJson: JSON.stringify({
              ok: true,
              action: "update",
              memory: updatedItem,
              total_memories: memories.length,
            }),
            receipt: {
              id: makeReceiptId(),
              toolName,
              status: "success",
              mutatedDb: false,
              summary: `Updated memory: ${updatedItem.content}`,
              reason: typeof args.reason === "string" ? args.reason : undefined,
              rawArgs: args,
            },
          }
        }

        // action === "add"
        const newItem = {
          id: `mem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          content: content.slice(0, 400),
          category,
          updatedAt: nowIso,
        }
        const nextMemories = [newItem, ...memories]
        updateSettings({ aiMemories: nextMemories })
        if (engine.isCloudEnabled()) {
          await engine.syncMetaToCloud()
        }
        return {
          toolResultJson: JSON.stringify({
            ok: true,
            action: "add",
            memory: newItem,
            total_memories: nextMemories.length,
          }),
          receipt: {
            id: makeReceiptId(),
            toolName,
            status: "success",
            mutatedDb: false,
            summary: `Memorized: ${newItem.content}`,
            reason: typeof args.reason === "string" ? args.reason : undefined,
            rawArgs: args,
          },
        }
      }

      case "update_custom_instructions": {
        engine.assertWritable()
        const action = String(args.action ?? "append")
        const current = loadSettings()
        let nextText = ""

        if (action === "clear") {
          nextText = ""
        } else {
          const incoming = String(args.instructions ?? "").trim()
          if (!incoming) {
            throw new Error("Instruction text cannot be empty.")
          }
          if (action === "replace") {
            nextText = incoming.slice(0, 4000)
          } else {
            const existing = current.customInstructions.trim()
            nextText = (existing ? `${existing}\n- ${incoming.replace(/^-\s*/, "")}` : `- ${incoming.replace(/^-\s*/, "")}`).slice(0, 4000)
          }
        }

        const updated = updateSettings({ customInstructions: nextText })
        if (engine.isCloudEnabled()) {
          await engine.syncMetaToCloud()
        }

        return {
          toolResultJson: JSON.stringify({
            ok: true,
            action,
            custom_instructions: updated.customInstructions,
          }),
          receipt: {
            id: makeReceiptId(),
            toolName,
            status: "success",
            mutatedDb: false,
            summary:
              action === "clear"
                ? "Cleared custom instructions"
                : `Saved instruction: ${String(args.instructions ?? "").trim()}`,
            reason: typeof args.reason === "string" ? args.reason : undefined,
            rawArgs: args,
          },
        }
      }

      case "update_user_profile": {
        engine.assertWritable()
        const current = loadSettings()
        const changes: Record<string, unknown> = {}
        const profilePatch: Partial<typeof current.profile> = {}
        let currencyPatch: string | null | undefined = undefined

        if ("full_name" in args) {
          const val =
            args.full_name === null || args.full_name === ""
              ? null
              : String(args.full_name).trim()
          profilePatch.fullName = val
          changes.full_name = val
        }

        if ("gender" in args) {
          const val = validateGender(args.gender)
          profilePatch.gender = val
          changes.gender = val
        }

        if ("date_of_birth" in args) {
          const val = validateDateOfBirth(args.date_of_birth)
          profilePatch.dateOfBirth = val
          profilePatch.dobIsEstimated =
            val !== null && typeof args.dob_is_estimated === "boolean"
              ? args.dob_is_estimated
              : false
          changes.date_of_birth = val
          if (profilePatch.dobIsEstimated) {
            changes.dob_is_estimated = true
          }
        }

        if ("default_currency" in args) {
          const val = validateCurrencyOrNull(args.default_currency)
          currencyPatch = val
          changes.default_currency = val
        }

        if (Object.keys(changes).length === 0) {
          throw new Error("No profile or settings fields provided to update_user_profile.")
        }

        const updated = updateSettings({
          ...(currencyPatch !== undefined ? { defaultCurrency: currencyPatch } : {}),
          profile: profilePatch,
        })

        if (engine.isCloudEnabled()) {
          await engine.syncMetaToCloud()
        }

        const humanFieldLabels: Record<string, string> = {
          full_name: "Name",
          gender: "Gender",
          date_of_birth: "Date of Birth",
          default_currency: "Default Currency",
        }
        const summaryParts = Object.entries(changes)
          .filter(([k]) => k !== "dob_is_estimated")
          .map(([k, v]) => `${humanFieldLabels[k] ?? k}: ${v ?? "cleared"}`)
        return {
          toolResultJson: JSON.stringify({
            ok: true,
            updated_fields: changes,
            profile: updated.profile,
            default_currency: updated.defaultCurrency,
          }),
          receipt: {
            id: makeReceiptId(),
            toolName,
            status: "success",
            mutatedDb: false,
            summary: `Updated settings (${summaryParts.join(" · ")})`,
            profileChanges: changes,
            rawArgs: args,
          },
        }
      }

      default:
        throw new Error(`Unknown tool "${toolName}"`)
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      toolResultJson: JSON.stringify({ ok: false, error: message }),
      receipt: {
        id: makeReceiptId(),
        toolName,
        status: "error",
        mutatedDb: false,
        summary: "Could not complete action",
        errorMessage: sanitizeUserReceiptError(message, isMutatingToolName(toolName)),
        rawArgs: args,
      },
    }
  }
}

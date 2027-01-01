import type { TraceSqliteEngine } from "@/db/sqliteEngine"
import { formatMoney } from "@/lib/rtl"
import type {
  AccountRow,
  DebtRow,
  RichChatCard,
  ToolExecutionReceipt,
} from "@/types"

function computeCurrencyTotals(
  accounts: Array<{ balance: number; currency: string }>
): Array<{ currency: string; total: number }> {
  const map = new Map<string, number>()
  for (const a of accounts) {
    map.set(a.currency, (map.get(a.currency) ?? 0) + a.balance)
  }
  return Array.from(map.entries()).map(([currency, total]) => ({
    currency,
    total: Math.round(total * 100) / 100,
  }))
}

function toBalanceCardAccounts(rows: AccountRow[]) {
  return rows.map((a) => ({
    id: a.id,
    name: a.name,
    institution: a.institution,
    accountType: a.account_type,
    balance: a.balance,
    currency: a.currency,
  }))
}

function toDebtCardItems(rows: DebtRow[]) {
  return rows.map((d) => ({
    id: d.id,
    person: d.person,
    direction: d.direction,
    originalAmount: d.original_amount,
    remainingAmount: d.remaining_amount,
    currency: d.currency,
    status: d.status,
    occurredAt: d.occurred_at,
    reason: d.reason,
  }))
}

function normalizeMatchText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
}

function buildWriteReceiptCards(
  receipts: ToolExecutionReceipt[],
  engine: TraceSqliteEngine
): { cards: RichChatCard[]; coveredReceiptIds: Set<string> } {
  const cards: RichChatCard[] = []
  const coveredReceiptIds = new Set<string>()
  const accounts = engine.listAccounts(true)
  const findAcc = (id: unknown) =>
    typeof id === "string" ? accounts.find((a) => a.id === id) ?? null : null

  for (const rcpt of receipts) {
    if (rcpt.status !== "success") continue
    const args = rcpt.rawArgs ?? {}

    if (rcpt.toolName === "create_account") {
      const bc = rcpt.balanceChange
      const accName = bc?.accountName || String(args.name ?? "New account")
      const inst = typeof args.institution === "string" ? args.institution.trim() : undefined
      const accType = typeof args.account_type === "string" ? args.account_type : undefined
      cards.push({
        kind: "receipt",
        receiptId: rcpt.id,
        tone: "create",
        label: "New account",
        title: accName,
        subtitle: inst || rcpt.reason,
        amountText: bc ? formatMoney(bc.after, bc.currency) : undefined,
        amountPositive: bc ? bc.after >= 0 : true,
        badge: accType,
        snapshotId: rcpt.snapshotId,
        undone: rcpt.undone,
      })
      coveredReceiptIds.add(rcpt.id)
      continue
    }

    if (rcpt.toolName === "record_transaction") {
      const bc = rcpt.balanceChange
      const txType = String(args.type ?? "transaction")
      const labelMap: Record<string, string> = {
        expense: "Expense",
        income: "Income",
        opening_balance: "Opening balance",
        reconciliation_adjustment: "Reconciliation",
      }
      const category =
        typeof args.category === "string" && args.category.trim() ? args.category.trim() : undefined
      const dateStr =
        typeof args.occurred_at === "string" && args.occurred_at.trim()
          ? args.occurred_at.trim()
          : undefined
      cards.push({
        kind: "receipt",
        receiptId: rcpt.id,
        tone:
          txType === "reconciliation_adjustment"
            ? "update"
            : bc && bc.delta >= 0
              ? "create"
              : "update",
        label: labelMap[txType] ?? "Transaction",
        title: bc?.accountName || "Account",
        subtitle: rcpt.reason,
        amountText: bc ? formatMoney(bc.delta, bc.currency, true) : undefined,
        amountPositive: bc ? bc.delta >= 0 : undefined,
        badge: category,
        date: dateStr,
        balanceBefore: bc ? formatMoney(bc.before, bc.currency) : undefined,
        balanceAfter: bc ? formatMoney(bc.after, bc.currency) : undefined,
        snapshotId: rcpt.snapshotId,
        undone: rcpt.undone,
      })
      coveredReceiptIds.add(rcpt.id)
      continue
    }

    if (rcpt.toolName === "delete_transaction") {
      const bc = rcpt.balanceChange
      cards.push({
        kind: "receipt",
        receiptId: rcpt.id,
        tone: "delete",
        label: "Removed",
        title: bc?.accountName || "Transaction removed",
        subtitle: rcpt.reason,
        amountText: bc ? formatMoney(bc.delta, bc.currency, true) : undefined,
        amountPositive: bc ? bc.delta >= 0 : undefined,
        balanceBefore: bc ? formatMoney(bc.before, bc.currency) : undefined,
        balanceAfter: bc ? formatMoney(bc.after, bc.currency) : undefined,
        snapshotId: rcpt.snapshotId,
        undone: rcpt.undone,
      })
      coveredReceiptIds.add(rcpt.id)
      continue
    }

    if (rcpt.toolName === "record_transfer") {
      const fromAcc = findAcc(args.from_account_id)
      const toAcc = findAcc(args.to_account_id)
      const amt = typeof args.amount === "number" ? args.amount : 0
      const cur = fromAcc?.currency ?? ""
      cards.push({
        kind: "receipt",
        receiptId: rcpt.id,
        tone: "transfer",
        label: "Transfer",
        title: rcpt.reason || "Transfer completed",
        amountText: cur ? formatMoney(amt, cur) : undefined,
        fromLabel: fromAcc?.name || "From",
        toLabel: toAcc?.name || "To",
        date:
          typeof args.occurred_at === "string" && args.occurred_at.trim()
            ? args.occurred_at.trim()
            : undefined,
        snapshotId: rcpt.snapshotId,
        undone: rcpt.undone,
      })
      coveredReceiptIds.add(rcpt.id)
      continue
    }

    if (rcpt.toolName === "manage_debt") {
      const action = String(args.action ?? "create")
      const bc = rcpt.balanceChange
      const person = typeof args.person === "string" ? args.person.trim() : ""
      const matchingDebt =
        action !== "delete"
          ? engine
              .listDebts()
              .find(
                (d) =>
                  (typeof args.debt_id === "string" && d.id === args.debt_id) ||
                  (person && d.person.toLowerCase() === person.toLowerCase())
              ) ?? null
          : null

      if (matchingDebt && !bc) {
        cards.push({
          kind: "debt",
          debts: toDebtCardItems([matchingDebt]),
        })
      } else {
        cards.push({
          kind: "receipt",
          receiptId: rcpt.id,
          tone: action === "delete" ? "delete" : action === "create" ? "create" : "update",
          label:
            action === "delete"
              ? "Debt removed"
              : action === "settle"
                ? "Debt settled"
                : action === "repayment"
                  ? "Debt payment"
                  : "Debt recorded",
          title: matchingDebt?.person || person || "Debt & Loan",
          subtitle: rcpt.reason,
          amountText: matchingDebt
            ? formatMoney(
                action === "repayment" && typeof args.amount === "number"
                  ? args.amount
                  : matchingDebt.remaining_amount || matchingDebt.original_amount,
                matchingDebt.currency
              )
            : undefined,
          amountPositive: matchingDebt ? matchingDebt.direction === "owed_to_me" : undefined,
          badge: matchingDebt
            ? matchingDebt.status === "settled"
              ? "Settled"
              : matchingDebt.direction === "owed_to_me"
                ? "Owed to you"
                : "You owe"
            : undefined,
          balanceBefore: bc ? formatMoney(bc.before, bc.currency) : undefined,
          balanceAfter: bc ? formatMoney(bc.after, bc.currency) : undefined,
          snapshotId: rcpt.snapshotId,
          undone: rcpt.undone,
        })
      }
      coveredReceiptIds.add(rcpt.id)
      continue
    }

    if (rcpt.toolName === "manage_memory") {
      const action = String(args.action ?? "add")
      const content =
        typeof args.content === "string" && args.content.trim()
          ? args.content.trim()
          : rcpt.summary.replace(/^(?:Memorized|Updated memory|Removed memory):\s*/i, "")
      cards.push({
        kind: "receipt",
        receiptId: rcpt.id,
        tone: action === "delete" ? "delete" : "memory",
        label:
          action === "delete"
            ? "Memory removed"
            : action === "update"
              ? "Memory updated"
              : "Saved to memory",
        title: content,
        badge: typeof args.category === "string" && args.category.trim() ? args.category.trim() : "Memory",
      })
      coveredReceiptIds.add(rcpt.id)
    }
  }

  return { cards, coveredReceiptIds }
}

/**
 * Inspects query_sql results & assistant replies to attach native Balance / Debt / Receipt cards
 * automatically using exact live SQLite figures (zero extra AI tokens).
 */
export function buildRichCardsForTurn(params: {
  receipts: ToolExecutionReceipt[]
  engine: TraceSqliteEngine
  userInput: string
  assistantContent: string
}): RichChatCard[] {
  const { receipts, engine, userInput, assistantContent } = params
  const { cards: writeCards } = buildWriteReceiptCards(receipts, engine)
  if (writeCards.length > 0) {
    return writeCards
  }

  // Only generate read lookup cards when no write/decline/error occurred in this turn
  if (receipts.some((r) => r.status === "declined" || r.status === "error")) {
    return []
  }

  const allAccounts = engine.listAccounts(false)
  const allDebts = engine.listDebts()
  const normReply = normalizeMatchText(assistantContent)
  const normUser = normalizeMatchText(userInput)

  // Skip cards on pure clarification questions (e.g. "Which account did you pay from?")
  const looksLikeFollowUpQuestion =
    assistantContent.trim().endsWith("?") &&
    !/\d+(?:,\d{3})*(?:\.\d{1,2})?\s*[A-Z]{3}/.test(assistantContent)
  if (looksLikeFollowUpQuestion) {
    return []
  }

  // 1. Check if the turn queried or specifically answered about Debts / Loans
  const queriedDebts = receipts.some(
    (r) => r.toolName === "query_sql" && r.sql && /\bFROM\s+"?debts"?\b/i.test(r.sql)
  )
  const matchedDebts = allDebts.filter((d) => {
    const pNorm = normalizeMatchText(d.person)
    if (!pNorm) return false
    if (normReply.includes(pNorm)) return true
    // Also match surname / single token if >= 4 chars (e.g. "brima" -> "Mohammad Brima")
    return pNorm
      .split(/\s+/)
      .filter((tok) => tok.length >= 4)
      .some((tok) => normReply.includes(tok) && normUser.includes(tok))
  })

  const asksAboutDebts =
    queriedDebts ||
    /\b(debt|debts|loan|loans|owe|owes|owed|borrow|lent|kantsal|tsal|salaf|ديون|سلف|مدين|يدين)\b/i.test(
      `${normUser} ${normReply}`
    )

  if (asksAboutDebts && (matchedDebts.length > 0 || (queriedDebts && allDebts.some((d) => d.status === "open")))) {
    const list =
      matchedDebts.length > 0
        ? matchedDebts
        : allDebts.filter((d) => d.status === "open")
    if (list.length > 0) {
      return [{ kind: "debt", debts: toDebtCardItems(list) }]
    }
  }

  // 2. Check if the turn queried or directly answered about Account Balances
  const queriedAccounts = receipts.some(
    (r) => r.toolName === "query_sql" && r.sql && /\bFROM\s+"?accounts"?\b/i.test(r.sql)
  )
  const matchedAccounts = allAccounts.filter((acc) => {
    const nameNorm = normalizeMatchText(acc.name)
    return nameNorm.length >= 3 && normReply.includes(nameNorm)
  })

  const replyHasCurrencyFigure = /\b\d[\d,]*(?:\.\d{1,2})?\s+[A-Z]{3}\b/.test(assistantContent)
  const asksAboutBalances =
    queriedAccounts ||
    /\b(balance|balances|savings|cash|account|accounts|total|net worth|money|how much|shehal|shhal|eandi|3andi|asasi|رصيد|حساب|كم لدي|توفير|نقد)\b/i.test(
      normUser
    )

  if (asksAboutBalances && replyHasCurrencyFigure && allAccounts.length > 0) {
    if (matchedAccounts.length === 1) {
      return [
        {
          kind: "balance",
          title: matchedAccounts[0].name,
          accounts: toBalanceCardAccounts(matchedAccounts),
        },
      ]
    }
    if (matchedAccounts.length > 1) {
      return [
        {
          kind: "balance",
          title: "Balances",
          accounts: toBalanceCardAccounts(matchedAccounts),
          totals: computeCurrencyTotals(matchedAccounts),
        },
      ]
    }
    // User asked for overall total / net worth across all accounts
    if (/\b(total|net worth|all accounts|everything|overall|مجموع|إجمالي)\b/i.test(normUser)) {
      return [
        {
          kind: "balance",
          title: "Total Balance",
          accounts: toBalanceCardAccounts(allAccounts),
          totals: computeCurrencyTotals(allAccounts),
        },
      ]
    }
  }

  return []
}

/**
 * Returns true when richCards already visually communicate every receipt in this turn,
 * so the redundant `>_ Actions · 1 action` collapse bar can stay hidden for a cleaner bubble.
 */
export function shouldHideActionsTraceBar(
  receipts: ToolExecutionReceipt[] | undefined,
  richCards: RichChatCard[] | undefined
): boolean {
  if (!richCards || richCards.length === 0) return false
  if (!receipts || receipts.length === 0) return true
  if (receipts.some((r) => r.status === "error" || r.status === "declined")) return false

  // Hide the trace bar for clean single-purpose lookups or write cards that already display Undo
  const writeCardTools = new Set([
    "create_account",
    "record_transaction",
    "delete_transaction",
    "record_transfer",
    "manage_debt",
    "manage_memory",
  ])
  const readTools = new Set(["query_sql", "get_database_schema", "calculate"])
  return receipts.every((r) => writeCardTools.has(r.toolName) || readTools.has(r.toolName))
}

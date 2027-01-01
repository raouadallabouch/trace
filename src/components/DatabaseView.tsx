import React, { useMemo, useState } from "react"
import {
  AlertCircle,
  Check,
  ChevronRight,
  Edit3,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react"
import type { CloudSyncStatusInfo, TraceSqliteEngine } from "@/db/sqliteEngine"
import { verifyActionPasskey } from "@/lib/biometrics"
import { formatMoney, normalizeCurrencyCode } from "@/lib/rtl"
import type {
  AccountRow,
  AppSettings,
  AuditLogRow,
  DebtRow,
  SqlQueryResult,
  TableSchemaInfo,
  TransactionRow,
} from "@/types"

interface DatabaseViewProps {
  engine: TraceSqliteEngine
  settings: AppSettings
  accounts: AccountRow[]
  transactions: TransactionRow[]
  debts: DebtRow[]
  schema: TableSchemaInfo[]
  auditLogs: AuditLogRow[]
  readOnlyOffline?: boolean
  cloudStatus?: CloudSyncStatusInfo
  onRefresh: () => void
  onSyncNow?: () => Promise<void>
}

type DbSubTab = "ledger" | "debts" | "tables" | "audit"

const ACCOUNT_TYPES = [
  "checking",
  "savings",
  "passbook",
  "cash",
  "credit",
  "investment",
  "wallet",
  "other",
]

function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`
}

function formatOccurredPrecision(raw: string): string {
  const s = (raw ?? "").trim()
  if (/^\d{4}$/.test(s) || /^\d{4}-\d{2}$/.test(s) || /^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return s
  }
  const dt = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(s)
  if (dt) return `${dt[1]} ${dt[2]}`
  return s.slice(0, 16)
}

const NOTE_COLUMN_REGEX =
  /(?:^|_)(?:notes?|reason|body|summary|description|details|memo|comments?|sql_executed)$/i

function formatCompactCell(
  col: string,
  value: unknown
): { display: string; full: string; truncated: boolean } {
  const full = String(value)
  const words = full.trim().split(/\s+/).filter(Boolean)
  const isNoteCol = NOTE_COLUMN_REGEX.test(col)
  if ((isNoteCol && words.length > 2) || (words.length > 4 && full.length > 36)) {
    return {
      display: `${words.slice(0, 2).join(" ")}...`,
      full,
      truncated: true,
    }
  }
  return { display: full, full, truncated: false }
}

const iosInputClass =
  "h-10 px-3 rounded-[9px] bg-[var(--wa-search)] border border-transparent focus:bg-[var(--wa-surface)] focus:border-[var(--wa-blue)] text-[15px] text-[var(--wa-ink)] placeholder:text-[var(--wa-muted)] outline-none transition-colors"

const HUMAN_AUDIT_LABELS: Record<string, string> = {
  create_account: "New account",
  record_transaction: "Transaction",
  delete_transaction: "Deleted transaction",
  record_transfer: "Transfer",
  manage_debt: "Debt & Loan",
  update_user_profile: "Profile",
  execute_sql_write: "Updated records",
  manual_sql: "Manual edit",
  manual_edit: "Manual edit",
  undo_last_action: "Undo",
}

function formatAuditLabel(toolName: string): string {
  return HUMAN_AUDIT_LABELS[toolName] ?? "Change"
}

function formatCustomTableLabel(name: string): string {
  return name
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

export const DatabaseView: React.FC<DatabaseViewProps> = ({
  engine,
  settings,
  accounts,
  transactions,
  debts,
  schema,
  auditLogs,
  readOnlyOffline = false,
  cloudStatus,
  onRefresh,
  onSyncNow,
}) => {
  const [subTab, setSubTab] = useState<DbSubTab>("ledger")
  const [debtFilter, setDebtFilter] = useState<"open" | "settled" | "all">("open")
  const [statusMsg, setStatusMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null)

  // Ledger states
  const [showAddAccount, setShowAddAccount] = useState(false)
  const [newAccName, setNewAccName] = useState("")
  const [newAccInstitution, setNewAccInstitution] = useState("")
  const [newAccType, setNewAccType] = useState("checking")
  const [newAccCurrency, setNewAccCurrency] = useState(settings.defaultCurrency ?? "")
  const [newAccBalance, setNewAccBalance] = useState("0")
  const [newAccReason, setNewAccReason] = useState("Manual account creation")

  const [editingAccId, setEditingAccId] = useState<string | null>(null)
  const [editAccName, setEditAccName] = useState("")
  const [editAccInst, setEditAccInst] = useState("")
  const [editAccNotes, setEditAccNotes] = useState("")

  const [showAddTx, setShowAddTx] = useState(false)
  const [txAccountId, setTxAccountId] = useState(accounts[0]?.id ?? "")
  const [txType, setTxType] = useState<"expense" | "income" | "reconciliation_adjustment">("expense")
  const [txAmount, setTxAmount] = useState("")
  const [txCategory, setTxCategory] = useState("")
  const [txMerchant, setTxMerchant] = useState("")
  const [txReason, setTxReason] = useState("")

  const [txSearch, setTxSearch] = useState("")
  const [txFilterAccount, setTxFilterAccount] = useState("")

  // Tables Explorer & SQL Console states
  const [selectedTable, setSelectedTable] = useState<string>("accounts")
  const [tableFilter, setTableFilter] = useState("")
  const [editingRowIdx, setEditingRowIdx] = useState<number | null>(null)
  const [editingRowDraft, setEditingRowDraft] = useState<Record<string, string>>({})
  const [showInsertRow, setShowInsertRow] = useState(false)
  const [insertRowDraft, setInsertRowDraft] = useState<Record<string, string>>({})
  const [sqlInput, setSqlInput] = useState("SELECT * FROM accounts;")
  const [sqlReason, setSqlReason] = useState("")
  const [sqlResult, setSqlResult] = useState<SqlQueryResult | null>(null)
  const [sqlWriteFeedback, setSqlWriteFeedback] = useState<string | null>(null)
  const [showSqlConsole, setShowSqlConsole] = useState(false)

  const accountMap = useMemo(() => {
    const m = new Map<string, AccountRow>()
    for (const a of accounts) m.set(a.id, a)
    return m
  }, [accounts])

  const filteredTransactions = useMemo(() => {
    const q = txSearch.trim().toLowerCase()
    return transactions.filter((tx) => {
      if (txFilterAccount && tx.account_id !== txFilterAccount) return false
      if (!q) return true
      return (
        tx.reason.toLowerCase().includes(q) ||
        (tx.category ?? "").toLowerCase().includes(q) ||
        (tx.merchant_or_party ?? "").toLowerCase().includes(q) ||
        tx.type.toLowerCase().includes(q)
      )
    })
  }, [transactions, txSearch, txFilterAccount])

  const openDebtsCount = useMemo(
    () => debts.filter((d) => d.status === "open").length,
    [debts]
  )

  const customTables = useMemo(
    () => schema.filter((t) => !t.isCore),
    [schema]
  )

  const debtSummariesByCurrency = useMemo(() => {
    const map = new Map<string, { currency: string; owedToMe: number; iOwe: number }>()
    for (const d of debts) {
      if (d.status !== "open") continue
      const entry = map.get(d.currency) ?? { currency: d.currency, owedToMe: 0, iOwe: 0 }
      if (d.direction === "owed_to_me") entry.owedToMe += d.remaining_amount
      else entry.iOwe += d.remaining_amount
      map.set(d.currency, entry)
    }
    return Array.from(map.values())
  }, [debts])

  const filteredDebts = useMemo(() => {
    if (debtFilter === "all") return debts
    return debts.filter((d) => d.status === debtFilter)
  }, [debts, debtFilter])

  const activeTableSchema = useMemo(
    () => schema.find((t) => t.name === selectedTable) ?? schema[0] ?? null,
    [schema, selectedTable]
  )

  const activeTableData = useMemo(() => {
    if (!activeTableSchema) return { columns: [], rows: [] as Record<string, unknown>[] }
    try {
      const res = engine.queryReadOnly(
        `SELECT rowid AS __rowid__, * FROM ${quoteIdent(activeTableSchema.name)} LIMIT 300`
      )
      const q = tableFilter.trim().toLowerCase()
      const filtered = q
        ? res.rows.filter((r) =>
            Object.entries(r)
              .filter(([k]) => k !== "__rowid__")
              .some(([, v]) => String(v ?? "").toLowerCase().includes(q))
          )
        : res.rows
      return {
        columns: activeTableSchema.columns.map((c) => c.name),
        rows: filtered,
      }
    } catch {
      return { columns: [], rows: [] }
    }
  }, [engine, activeTableSchema, tableFilter, schema])

  const flash = (type: "ok" | "err", text: string) => {
    setStatusMsg({ type, text })
    setTimeout(() => setStatusMsg(null), 5000)
  }

  const confirmManualBiometric = async (): Promise<boolean> => {
    try {
      const ok = await verifyActionPasskey()
      if (!ok) {
        flash("err", "Biometric verification was cancelled. Nothing was changed.")
        return false
      }
      return true
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Biometric verification failed.")
      return false
    }
  }

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      const currency = normalizeCurrencyCode(newAccCurrency)
      if (!currency) {
        flash("err", "Please specify an explicit currency code (e.g. MAD, USD, EUR).")
        return
      }
      if (!(await confirmManualBiometric())) return
      await engine.createAccount({
        name: newAccName,
        institution: newAccInstitution || null,
        account_type: newAccType,
        currency,
        initial_balance: Number(newAccBalance || 0),
        reason: newAccReason || "Manual opening balance entry",
        actor: "user",
        toolName: "manual_create_account",
      })
      setNewAccName("")
      setNewAccInstitution("")
      setNewAccBalance("0")
      setNewAccReason("Manual account creation")
      setShowAddAccount(false)
      onRefresh()
      flash("ok", "Account created.")
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Failed to create account.")
    }
  }

  const handleSaveAccountEdit = async (acc: AccountRow) => {
    try {
      if (!(await confirmManualBiometric())) return
      await engine.executeWriteSql({
        sql: `UPDATE accounts SET name = ?, institution = ?, notes = ?, updated_at = ? WHERE id = ?`,
        params: [
          editAccName.trim() || acc.name,
          editAccInst.trim() || null,
          editAccNotes.trim() || null,
          new Date().toISOString(),
          acc.id,
        ],
        summary: `Edited account "${acc.name}" metadata`,
        reason: `Manual update of account metadata for "${acc.name}".`,
        actor: "user",
        toolName: "manual_edit_account",
      })
      setEditingAccId(null)
      onRefresh()
      flash("ok", "Account updated.")
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Failed to update account.")
    }
  }

  const handleAddTransaction = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      const accId = txAccountId || accounts[0]?.id
      if (!accId) {
        flash("err", "Create an account first before logging a transaction.")
        return
      }
      if (!(await confirmManualBiometric())) return
      await engine.recordTransaction({
        account_id: accId,
        type: txType,
        amount: Number(txAmount),
        category: txCategory || null,
        merchant_or_party: txMerchant || null,
        reason: txReason,
        user_confirmed_unexplained: txType === "reconciliation_adjustment",
        actor: "user",
        toolName: "manual_record_transaction",
      })
      setTxAmount("")
      setTxCategory("")
      setTxMerchant("")
      setTxReason("")
      setShowAddTx(false)
      onRefresh()
      flash("ok", "Transaction recorded and balance updated.")
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Failed to record transaction.")
    }
  }

  const handleDeleteTransaction = async (tx: TransactionRow) => {
    try {
      if (!(await confirmManualBiometric())) return
      await engine.deleteTransaction(tx.id, "user")
      onRefresh()
      flash("ok", "Transaction deleted and account balance adjusted.")
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Failed to delete transaction.")
    }
  }

  const handleSettleDebt = async (debt: DebtRow) => {
    try {
      if (!(await confirmManualBiometric())) return
      await engine.manageDebt({
        action: "settle",
        debt_id: debt.id,
        reason: `Manually marked debt with ${debt.person} as settled from Database view.`,
        actor: "user",
        toolName: "manual_debt_settle",
      })
      onRefresh()
      flash("ok", `Marked debt with ${debt.person} as settled.`)
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Failed to settle debt.")
    }
  }

  const handleDeleteDebt = async (debt: DebtRow) => {
    try {
      if (!(await confirmManualBiometric())) return
      await engine.manageDebt({
        action: "delete",
        debt_id: debt.id,
        reason: `Manually deleted debt record for ${debt.person} from Database view.`,
        actor: "user",
        toolName: "manual_debt_delete",
      })
      onRefresh()
      flash("ok", `Deleted debt record for ${debt.person}.`)
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Failed to delete debt.")
    }
  }

  const handleStartRowEdit = (idx: number, row: Record<string, unknown>) => {
    setEditingRowIdx(idx)
    const draft: Record<string, string> = {}
    for (const col of activeTableData.columns) {
      const val = row[col]
      draft[col] = val === null || val === undefined ? "" : String(val)
    }
    setEditingRowDraft(draft)
  }

  const handleSaveRowEdit = async (row: Record<string, unknown>) => {
    if (!activeTableSchema) return
    const rowid = row.__rowid__
    const cols = activeTableData.columns
    const setClauses = cols.map((c) => `${quoteIdent(c)} = ?`).join(", ")
    const params: Array<string | number | null> = cols.map((c) => {
      const raw = editingRowDraft[c]
      if (raw === "") {
        const colMeta = activeTableSchema.columns.find((cm) => cm.name === c)
        return colMeta?.notnull ? "" : null
      }
      return raw
    })
    params.push(rowid as string | number)

    try {
      if (!(await confirmManualBiometric())) return
      await engine.executeWriteSql({
        sql: `UPDATE ${quoteIdent(activeTableSchema.name)} SET ${setClauses} WHERE rowid = ?`,
        params,
        summary: `Updated row in "${activeTableSchema.name}"`,
        reason: `Manual inline edit of row (rowid=${String(rowid)}) in table "${activeTableSchema.name}".`,
        actor: "user",
        toolName: "manual_table_edit",
        allowBalanceUpdate: true,
      })
      setEditingRowIdx(null)
      onRefresh()
      flash("ok", `Row updated in ${activeTableSchema.name}.`)
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Failed to update row.")
    }
  }

  const handleDeleteTableRow = async (row: Record<string, unknown>) => {
    if (!activeTableSchema) return
    try {
      if (!(await confirmManualBiometric())) return
      await engine.executeWriteSql({
        sql: `DELETE FROM ${quoteIdent(activeTableSchema.name)} WHERE rowid = ?`,
        params: [row.__rowid__ as number],
        summary: `Deleted row from "${activeTableSchema.name}"`,
        reason: `Manual deletion of row (rowid=${String(row.__rowid__)}) from table "${activeTableSchema.name}".`,
        actor: "user",
        toolName: "manual_table_delete",
      })
      onRefresh()
      flash("ok", `Deleted row from ${activeTableSchema.name}.`)
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Failed to delete row.")
    }
  }

  const handleInsertTableRow = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeTableSchema) return
    const cols = activeTableData.columns.filter((c) => insertRowDraft[c]?.trim() !== "")
    if (cols.length === 0) {
      flash("err", "Enter at least one column value to insert.")
      return
    }
    const colList = cols.map(quoteIdent).join(", ")
    const placeholders = cols.map(() => "?").join(", ")
    const params = cols.map((c) => insertRowDraft[c])

    try {
      if (!(await confirmManualBiometric())) return
      await engine.executeWriteSql({
        sql: `INSERT INTO ${quoteIdent(activeTableSchema.name)} (${colList}) VALUES (${placeholders})`,
        params,
        summary: `Inserted row into "${activeTableSchema.name}"`,
        reason: `Manual row insertion into table "${activeTableSchema.name}".`,
        actor: "user",
        toolName: "manual_table_insert",
      })
      setInsertRowDraft({})
      setShowInsertRow(false)
      onRefresh()
      flash("ok", `Inserted row into ${activeTableSchema.name}.`)
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Insert failed.")
    }
  }

  const handleRunSqlConsole = async () => {
    setSqlResult(null)
    setSqlWriteFeedback(null)
    const trimmed = sqlInput.trim()
    if (!trimmed) return

    const withoutTrailingSemi = trimmed.replace(/;\s*$/, "")
    const isRead =
      /^(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(withoutTrailingSemi) &&
      !withoutTrailingSemi.includes(";")
    try {
      if (isRead) {
        const res = engine.queryReadOnly(trimmed)
        setSqlResult(res)
      } else {
        if (readOnlyOffline) {
          flash("err", "Offline Read-Only Mode: only SELECT / PRAGMA queries are allowed offline.")
          return
        }
        if (!(await confirmManualBiometric())) return
        const res = await engine.executeWriteSql({
          sql: trimmed,
          summary: "Manual SQL Console execution",
          reason: sqlReason.trim() || "Manual SQL Console command executed by user.",
          actor: "user",
          toolName: "manual_sql_console",
          allowBalanceUpdate: true,
        })
        setSqlWriteFeedback(
          `Executed (${res.rowsModified} row(s) modified, tables: ${
            res.affectedTables.join(", ") || "none"
          }). Undo snapshot saved.`
        )
        onRefresh()
      }
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "SQL execution failed.")
    }
  }

  const handleUndoAudit = async (snapshotId: string) => {
    try {
      if (!(await confirmManualBiometric())) return
      const res = await engine.undoSnapshot(snapshotId)
      onRefresh()
      flash("ok", `Restored state before: ${res.restoredSummary}`)
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Unable to restore snapshot.")
    }
  }

  return (
    <div className="min-h-full w-full bg-[var(--wa-chrome)] pb-[84px] md:pb-12">
      {/* Mobile-only Fixed Opaque Header (iOS 26 no-blur rule) */}
      <header className="md:hidden ios-fixed-header bg-[var(--wa-chrome)] border-b border-[var(--wa-divider)]">
        <div className="w-full px-4 flex items-center justify-between gap-2">
          <span className="text-[17px] font-semibold tracking-[-0.35px] text-[var(--wa-ink)]">
            Database
          </span>
          {cloudStatus?.enabled && !readOnlyOffline && onSyncNow ? (
            <button
              type="button"
              onClick={() => void onSyncNow()}
              className="inline-flex items-center gap-1 text-[14px] font-medium text-[var(--wa-blue)] cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Sync</span>
            </button>
          ) : (
            <span className="text-[12px] text-[var(--wa-muted)]">
              {readOnlyOffline ? "Offline" : "Local"}
            </span>
          )}
        </div>
      </header>

      <div className="ios-header-offset w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-4 md:py-4 space-y-5">
        {/* WhatsApp iOS Large Header + Segmented Control */}
        <div className="space-y-3">
          <div className="hidden md:flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-[var(--wa-muted)]">
              {cloudStatus?.enabled
                ? readOnlyOffline
                  ? "Offline Mirror · Read-Only"
                  : cloudStatus.encrypted
                    ? "Encrypted Cloud + Local"
                    : "Cloud + Local Mirror"
                : "On-Device Storage"}
            </span>
            {cloudStatus?.enabled && !readOnlyOffline && onSyncNow && (
              <button
                type="button"
                onClick={() => void onSyncNow()}
                className="inline-flex items-center gap-1 text-[14px] font-medium text-[var(--wa-blue)] hover:opacity-80 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Sync</span>
              </button>
            )}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <h1 className="hidden md:block text-[32px] sm:text-[34px] font-bold tracking-[-0.5px] leading-[1.1] text-[var(--wa-ink)]">
              Database
            </h1>

            {/* iOS Pill Segmented Control */}
            <div
              role="tablist"
              className="grid grid-cols-4 sm:inline-flex bg-[var(--wa-seg-bg)] p-[3px] rounded-[10px] select-none"
            >
              {(
                [
                  { id: "ledger", label: "Ledger" },
                  { id: "debts", label: openDebtsCount > 0 ? `Debts (${openDebtsCount})` : "Debts" },
                  { id: "tables", label: customTables.length > 0 ? `Tables (${customTables.length})` : "Tables" },
                  { id: "audit", label: "History" },
                ] as const
              ).map((t) => {
                const active = subTab === t.id
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setSubTab(t.id)}
                    className={`px-2 sm:px-3 py-1.5 rounded-[8px] text-[13px] font-medium transition-all cursor-pointer whitespace-nowrap ${
                      active
                        ? "bg-[var(--wa-surface)] text-[var(--wa-ink)] shadow-[0_1px_2px_rgba(0,0,0,0.12)]"
                        : "text-[var(--wa-muted)] hover:text-[var(--wa-ink)]"
                    }`}
                  >
                    {t.label}
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        {/* Offline Read-Only Yellow Pill */}
        {readOnlyOffline && (
          <div className="px-4 py-3 rounded-[12px] bg-[var(--wa-banner-bg)] text-[var(--wa-banner-ink)] flex items-start gap-2.5 text-[13px] shadow-[0_1px_1px_rgba(0,0,0,0.08)]">
            <Lock className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              <strong>Offline Read-Only Mode:</strong> You can inspect all accounts, transactions,
              debts, and tables offline. Edits unlock automatically once you reconnect.
            </span>
          </div>
        )}

        {/* Toast feedback */}
        {statusMsg && (
          <div
            className={`px-4 py-2.5 rounded-[12px] text-[13.5px] flex items-center justify-between gap-2 shadow-xs ${
              statusMsg.type === "err"
                ? "bg-[var(--wa-red)]/10 text-[var(--wa-red)] border border-[var(--wa-red)]/25"
                : "bg-[var(--wa-surface)] text-[var(--wa-ink)] border border-[var(--wa-divider)]"
            }`}
          >
            <span className="inline-flex items-center gap-2">
              {statusMsg.type === "err" ? (
                <AlertCircle className="w-4 h-4 shrink-0" />
              ) : (
                <Check className="w-4 h-4 text-[var(--wa-green-text)] shrink-0" />
              )}
              <span>{statusMsg.text}</span>
            </span>
            <button type="button" onClick={() => setStatusMsg(null)} className="cursor-pointer">
              <X className="w-4 h-4 text-[var(--wa-muted)]" />
            </button>
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 1: LEDGER (ACCOUNTS + TRANSACTIONS)                           */}
        {/* ================================================================= */}
        {subTab === "ledger" && (
          <div className="space-y-6">
            {/* Accounts Grouped Card */}
            <section className="space-y-2">
              <div className="px-1 flex items-center justify-between gap-2">
                <h2 className="text-[13px] font-medium uppercase tracking-wide text-[var(--wa-muted)]">
                  Accounts ({accounts.length})
                </h2>
                {!readOnlyOffline && (
                  <button
                    type="button"
                    onClick={() => {
                      setNewAccCurrency(settings.defaultCurrency ?? "")
                      setShowAddAccount((v) => !v)
                    }}
                    className="inline-flex items-center gap-1 text-[14px] font-medium text-[var(--wa-blue)] hover:opacity-80 cursor-pointer"
                  >
                    <Plus
                      className={`w-4 h-4 transition-transform duration-200 ease-out ${
                        showAddAccount ? "rotate-45" : "rotate-0"
                      }`}
                    />
                    <span>{showAddAccount ? "Close" : "New Account"}</span>
                  </button>
                )}
              </div>

              {showAddAccount && !readOnlyOffline && (
                <form
                  onSubmit={handleCreateAccount}
                  className="p-4 rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] grid grid-cols-1 sm:grid-cols-3 gap-2.5"
                >
                  <input
                    required
                    value={newAccName}
                    onChange={(e) => setNewAccName(e.target.value)}
                    placeholder="Account name"
                    className={iosInputClass}
                  />
                  <input
                    value={newAccInstitution}
                    onChange={(e) => setNewAccInstitution(e.target.value)}
                    placeholder="Bank / Institution (optional)"
                    className={iosInputClass}
                  />
                  <select
                    value={newAccType}
                    onChange={(e) => setNewAccType(e.target.value)}
                    className={iosInputClass}
                  >
                    {ACCOUNT_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <input
                    required
                    value={newAccCurrency}
                    onChange={(e) => setNewAccCurrency(e.target.value.toUpperCase())}
                    placeholder="Currency (MAD, USD, EUR)"
                    className={`${iosInputClass} uppercase`}
                  />
                  <input
                    type="number"
                    step="0.01"
                    value={newAccBalance}
                    onChange={(e) => setNewAccBalance(e.target.value)}
                    placeholder="Opening balance"
                    className={`${iosInputClass} tabular-nums`}
                  />
                  <input
                    required
                    value={newAccReason}
                    onChange={(e) => setNewAccReason(e.target.value)}
                    placeholder="Audit note"
                    className={iosInputClass}
                  />
                  <div className="sm:col-span-3 flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowAddAccount(false)}
                      className="px-4 py-1.5 rounded-full text-[14px] text-[var(--wa-muted)] hover:text-[var(--wa-ink)] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-1.5 rounded-full bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] text-white text-[14px] font-medium cursor-pointer"
                    >
                      Create Account
                    </button>
                  </div>
                </form>
              )}

              <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
                {accounts.length === 0 ? (
                  <p className="p-5 text-[15px] text-[var(--wa-muted)]">
                    No accounts yet. Tell Accountant your balances in Chats or tap New Account.
                  </p>
                ) : (
                  accounts.map((acc, idx) => {
                    const isEditing = editingAccId === acc.id
                    return (
                      <div
                        key={acc.id}
                        className={`px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
                          idx > 0 ? "border-t border-[var(--wa-divider)]" : ""
                        }`}
                      >
                        {isEditing ? (
                          <div className="flex-1 grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <input
                              value={editAccName}
                              onChange={(e) => setEditAccName(e.target.value)}
                              className={iosInputClass}
                            />
                            <input
                              value={editAccInst}
                              onChange={(e) => setEditAccInst(e.target.value)}
                              placeholder="Institution"
                              className={iosInputClass}
                            />
                            <input
                              value={editAccNotes}
                              onChange={(e) => setEditAccNotes(e.target.value)}
                              placeholder="Notes"
                              className={iosInputClass}
                            />
                            <div className="sm:col-span-3 flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingAccId(null)}
                                className="px-3.5 py-1 rounded-full text-[13px] text-[var(--wa-muted)] cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleSaveAccountEdit(acc)}
                                className="px-4 py-1 rounded-full bg-[var(--wa-blue)] text-white text-[13px] font-medium cursor-pointer"
                              >
                                Save
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[16px] font-semibold text-[var(--wa-ink)]">
                                  {acc.name}
                                </span>
                                <span className="px-2 py-0.5 rounded-full bg-[var(--wa-search)] text-[11px] font-medium text-[var(--wa-muted)] capitalize">
                                  {acc.account_type}
                                </span>
                              </div>
                              <p className="text-[13px] text-[var(--wa-muted)] truncate">
                                {[acc.institution, acc.notes].filter(Boolean).join(" · ") || "Active account"}
                              </p>
                            </div>

                            <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                              <span
                                dir="ltr"
                                className="text-[17px] font-semibold text-[var(--wa-ink)] tabular-nums"
                              >
                                {formatMoney(acc.balance, acc.currency)}
                              </span>
                              {!readOnlyOffline && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingAccId(acc.id)
                                    setEditAccName(acc.name)
                                    setEditAccInst(acc.institution ?? "")
                                    setEditAccNotes(acc.notes ?? "")
                                  }}
                                  className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--wa-blue)] hover:bg-[var(--wa-search)] cursor-pointer"
                                  title="Edit account"
                                >
                                  <Edit3 className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            </section>

            {/* Transactions Grouped Card */}
            <section className="space-y-2.5">
              <div className="px-1 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[13px] font-medium uppercase tracking-wide text-[var(--wa-muted)]">
                  Transactions ({filteredTransactions.length})
                </h2>
                {accounts.length > 0 && !readOnlyOffline && (
                  <button
                    type="button"
                    onClick={() => {
                      setTxAccountId(accounts[0]?.id ?? "")
                      setShowAddTx((v) => !v)
                    }}
                    className="inline-flex items-center gap-1 text-[14px] font-medium text-[var(--wa-blue)] hover:opacity-80 cursor-pointer"
                  >
                    <Plus
                      className={`w-4 h-4 transition-transform duration-200 ease-out ${
                        showAddTx ? "rotate-45" : "rotate-0"
                      }`}
                    />
                    <span>{showAddTx ? "Close" : "Log Entry"}</span>
                  </button>
                )}
              </div>

              {/* Search + Account Filter */}
              <div className="flex flex-col sm:flex-row gap-2">
                <div className="flex-1 flex items-center gap-2 bg-[var(--wa-search)] rounded-[10px] px-3 py-1.5">
                  <Search className="w-4 h-4 text-[var(--wa-muted)] shrink-0" />
                  <input
                    value={txSearch}
                    onChange={(e) => setTxSearch(e.target.value)}
                    placeholder="Search reason, category, merchant..."
                    className="flex-1 min-w-0 bg-transparent text-[15px] text-[var(--wa-ink)] placeholder:text-[var(--wa-muted)] outline-none"
                  />
                </div>
                <select
                  value={txFilterAccount}
                  onChange={(e) => setTxFilterAccount(e.target.value)}
                  className="h-[38px] px-3 rounded-[10px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] text-[14px] text-[var(--wa-ink)] outline-none"
                >
                  <option value="">All Accounts</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>

              {showAddTx && accounts.length > 0 && !readOnlyOffline && (
                <form
                  onSubmit={handleAddTransaction}
                  className="p-4 rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] grid grid-cols-1 sm:grid-cols-3 gap-2.5"
                >
                  <select
                    value={txAccountId || accounts[0]?.id}
                    onChange={(e) => setTxAccountId(e.target.value)}
                    className={iosInputClass}
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.currency})
                      </option>
                    ))}
                  </select>
                  <select
                    value={txType}
                    onChange={(e) =>
                      setTxType(e.target.value as "expense" | "income" | "reconciliation_adjustment")
                    }
                    className={iosInputClass}
                  >
                    <option value="expense">Expense</option>
                    <option value="income">Income</option>
                    <option value="reconciliation_adjustment">Adjustment (+/-)</option>
                  </select>
                  <input
                    required
                    type="number"
                    step="0.01"
                    value={txAmount}
                    onChange={(e) => setTxAmount(e.target.value)}
                    placeholder="Amount"
                    className={`${iosInputClass} tabular-nums`}
                  />
                  <input
                    value={txCategory}
                    onChange={(e) => setTxCategory(e.target.value)}
                    placeholder="Category"
                    className={iosInputClass}
                  />
                  <input
                    value={txMerchant}
                    onChange={(e) => setTxMerchant(e.target.value)}
                    placeholder="Merchant / Party (optional)"
                    className={iosInputClass}
                  />
                  <input
                    required
                    value={txReason}
                    onChange={(e) => setTxReason(e.target.value)}
                    placeholder="Reason / Note"
                    className={iosInputClass}
                  />
                  <div className="sm:col-span-3 flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowAddTx(false)}
                      className="px-4 py-1.5 rounded-full text-[14px] text-[var(--wa-muted)] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-1.5 rounded-full bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] text-white text-[14px] font-medium cursor-pointer"
                    >
                      Save Entry
                    </button>
                  </div>
                </form>
              )}

              <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
                {filteredTransactions.length === 0 ? (
                  <p className="p-5 text-[15px] text-[var(--wa-muted)]">No transactions recorded yet.</p>
                ) : (
                  filteredTransactions.map((tx, idx) => {
                    const acc = accountMap.get(tx.account_id)
                    const isPos = tx.amount > 0
                    return (
                      <div
                        key={tx.id}
                        className={`wa-virtual-row px-4 py-3 flex items-start justify-between gap-3 ${
                          idx > 0 ? "border-t border-[var(--wa-divider)]" : ""
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5 flex-1">
                          <p className="text-[15px] font-medium text-[var(--wa-ink)] leading-snug">
                            {tx.reason}
                          </p>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-[var(--wa-muted)]">
                            <span>{acc?.name ?? "Account"}</span>
                            <span>·</span>
                            <span>{formatOccurredPrecision(tx.occurred_at)}</span>
                            {(tx.category || tx.merchant_or_party) && (
                              <>
                                <span>·</span>
                                <span>
                                  {[tx.category, tx.merchant_or_party].filter(Boolean).join(" / ")}
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <span
                            dir="ltr"
                            className={`text-[15.5px] font-semibold tabular-nums ${
                              isPos ? "text-[var(--wa-green-text)]" : "text-[var(--wa-ink)]"
                            }`}
                          >
                            {formatMoney(tx.amount, tx.currency, true)}
                          </span>
                          <div className="flex items-center gap-2">
                            {tx.balance_after !== null && (
                              <span dir="ltr" className="text-[11.5px] text-[var(--wa-muted)] tabular-nums">
                                Bal {tx.balance_after.toFixed(2)}
                              </span>
                            )}
                            {!readOnlyOffline && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteTransaction(tx)}
                                className="text-[var(--wa-muted)] hover:text-[var(--wa-red)] transition-colors cursor-pointer"
                                title="Delete transaction"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
            </section>

            {/* Extra Tracking Tables (custom AI or user tables) */}
            {customTables.length > 0 && (
              <section className="space-y-2">
                <div className="px-1 flex items-center justify-between gap-2">
                  <h2 className="text-[13px] font-medium uppercase tracking-wide text-[var(--wa-muted)]">
                    Extra Tracking Tables ({customTables.length})
                  </h2>
                </div>
                <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] divide-y divide-[var(--wa-divider)] overflow-hidden">
                  {customTables.map((tbl) => (
                    <button
                      key={tbl.name}
                      type="button"
                      onClick={() => {
                        setSelectedTable(tbl.name)
                        setEditingRowIdx(null)
                        setShowInsertRow(false)
                        setSubTab("tables")
                      }}
                      className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[var(--wa-hover)] active:bg-[var(--wa-hover)] transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-[15.5px] font-medium text-[var(--wa-ink)] truncate">
                          {formatCustomTableLabel(tbl.name)}
                        </div>
                        <div className="text-[12.5px] text-[var(--wa-muted)] truncate">
                          {tbl.rowCount} {tbl.rowCount === 1 ? "entry" : "entries"} · Tap to view or edit
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[var(--wa-muted)] shrink-0" />
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 2: DEBTS & LOANS                                              */}
        {/* ================================================================= */}
        {subTab === "debts" && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-1">
              <p className="text-[13px] text-[var(--wa-muted)]">
                Tell Accountant in Chats whenever you borrow, lend, or repay money.
              </p>
              <div className="inline-flex bg-[var(--wa-seg-bg)] p-[2px] rounded-[8px] self-start sm:self-auto">
                {(["open", "settled", "all"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setDebtFilter(f)}
                    className={`px-3 py-1 rounded-[6px] text-[12px] font-medium capitalize cursor-pointer transition-colors ${
                      debtFilter === f ? "bg-[var(--wa-surface)] text-[var(--wa-ink)] shadow-xs" : "text-[var(--wa-muted)]"
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            {debtSummariesByCurrency.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {debtSummariesByCurrency.map((sum) => (
                  <div
                    key={sum.currency}
                    className="p-4 rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] space-y-2"
                  >
                    <p className="text-[12px] font-semibold uppercase tracking-wide text-[var(--wa-muted)]">
                      Open Summary ({sum.currency})
                    </p>
                    <div className="flex items-baseline justify-between">
                      <span className="text-[14px] text-[var(--wa-muted)]">Owed to you</span>
                      <span className="text-[16px] font-semibold text-[var(--wa-green-text)] tabular-nums" dir="ltr">
                        {formatMoney(sum.owedToMe, sum.currency)}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between">
                      <span className="text-[14px] text-[var(--wa-muted)]">You owe</span>
                      <span className="text-[16px] font-semibold text-[var(--wa-ink)] tabular-nums" dir="ltr">
                        {formatMoney(sum.iOwe, sum.currency)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
              {filteredDebts.length === 0 ? (
                <p className="p-5 text-[15px] text-[var(--wa-muted)]">
                  {debts.length === 0
                    ? "No debts or loans recorded yet."
                    : `No ${debtFilter} debts match this filter.`}
                </p>
              ) : (
                filteredDebts.map((debt, idx) => {
                  const linkedAcc = debt.account_id ? accountMap.get(debt.account_id) : null
                  const isSettled = debt.status === "settled"
                  return (
                    <div
                      key={debt.id}
                      className={`px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
                        idx > 0 ? "border-t border-[var(--wa-divider)]" : ""
                      }`}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[16px] font-semibold text-[var(--wa-ink)]">
                            {debt.person}
                          </span>
                          <span
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                              isSettled
                                ? "bg-[var(--wa-search)] text-[var(--wa-muted)]"
                                : debt.direction === "owed_to_me"
                                  ? "bg-[var(--wa-bubble-out)] text-[var(--wa-green-text)]"
                                  : "bg-[var(--wa-red)]/12 text-[var(--wa-red)]"
                            }`}
                          >
                            {isSettled
                              ? "Settled"
                              : debt.direction === "owed_to_me"
                                ? "Owed to you"
                                : "You owe"}
                          </span>
                          <span className="text-[12px] text-[var(--wa-muted)]">
                            {formatOccurredPrecision(debt.occurred_at)}
                            {linkedAcc ? ` · ${linkedAcc.name}` : ""}
                          </span>
                        </div>
                        <p className="text-[13.5px] text-[var(--wa-muted)]">{debt.reason}</p>
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                        <div className="text-right">
                          <p
                            className={`text-[16.5px] font-semibold tabular-nums ${
                              isSettled
                                ? "text-[var(--wa-muted)] line-through"
                                : debt.direction === "owed_to_me"
                                  ? "text-[var(--wa-green-text)]"
                                  : "text-[var(--wa-ink)]"
                            }`}
                            dir="ltr"
                          >
                            {formatMoney(
                              isSettled ? debt.original_amount : debt.remaining_amount,
                              debt.currency
                            )}
                          </p>
                          {!isSettled && debt.remaining_amount < debt.original_amount && (
                            <p className="text-[11.5px] text-[var(--wa-muted)] tabular-nums" dir="ltr">
                              of {formatMoney(debt.original_amount, debt.currency)}
                            </p>
                          )}
                        </div>

                        {!readOnlyOffline && (
                          <div className="flex items-center gap-1.5">
                            {!isSettled && (
                              <button
                                type="button"
                                onClick={() => void handleSettleDebt(debt)}
                                className="px-3 py-1 rounded-full bg-[var(--wa-chrome)] hover:bg-[var(--wa-blue)] hover:text-white text-[12px] font-medium text-[var(--wa-blue)] transition-colors cursor-pointer"
                              >
                                Settle
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleDeleteDebt(debt)}
                              className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--wa-muted)] hover:text-[var(--wa-red)] hover:bg-[var(--wa-search)] cursor-pointer"
                              title="Delete debt"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 3: TABLES & SQL EXPLORER                                      */}
        {/* ================================================================= */}
        {subTab === "tables" && (
          <div className="space-y-5">
            {/* Table selector pills */}
            <div className="flex flex-wrap items-center gap-1.5">
              {schema.map((tbl) => {
                const active = activeTableSchema?.name === tbl.name
                return (
                  <button
                    key={tbl.name}
                    type="button"
                    onClick={() => {
                      setSelectedTable(tbl.name)
                      setEditingRowIdx(null)
                      setShowInsertRow(false)
                    }}
                    className={`px-3 py-1.5 rounded-full text-[13px] font-medium flex items-center gap-1.5 cursor-pointer transition-colors ${
                      active
                        ? "bg-[var(--wa-blue)] text-white"
                        : "bg-[var(--wa-surface)] border border-[var(--wa-divider)] text-[var(--wa-ink)] hover:border-[var(--wa-blue)]"
                    }`}
                  >
                    <span>{tbl.name}</span>
                    <span
                      className={`text-[11px] px-1.5 py-0.5 rounded-full ${
                        active ? "bg-[var(--wa-surface)]/25 text-white" : "bg-[var(--wa-search)] text-[var(--wa-muted)]"
                      }`}
                    >
                      {tbl.rowCount}
                    </span>
                  </button>
                )
              })}
            </div>

            {activeTableSchema && (
              <section className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
                <div className="px-4 py-3 border-b border-[var(--wa-divider)] flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[15px] font-semibold text-[var(--wa-ink)]">
                      {activeTableSchema.name}{" "}
                      <span className="text-[13px] font-normal text-[var(--wa-muted)]">
                        ({activeTableSchema.rowCount} {activeTableSchema.rowCount === 1 ? "row" : "rows"}
                        {!activeTableSchema.isCore ? " · Custom" : ""})
                      </span>
                    </h2>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      value={tableFilter}
                      onChange={(e) => setTableFilter(e.target.value)}
                      placeholder="Filter rows..."
                      className="h-8 px-3 rounded-[8px] bg-[var(--wa-search)] text-[13px] text-[var(--wa-ink)] placeholder:text-[var(--wa-muted)] outline-none w-36 sm:w-48"
                    />
                    {activeTableSchema.name !== "audit_log" && !readOnlyOffline && (
                      <button
                        type="button"
                        onClick={() => {
                          setInsertRowDraft({})
                          setShowInsertRow((v) => !v)
                        }}
                        className="inline-flex items-center gap-1 h-8 px-3 rounded-full bg-[var(--wa-blue)] text-white text-[12.5px] font-medium cursor-pointer"
                      >
                        <Plus
                          className={`w-3.5 h-3.5 transition-transform duration-200 ease-out ${
                            showInsertRow ? "rotate-45" : "rotate-0"
                          }`}
                        />
                        <span>{showInsertRow ? "Close" : "Add Row"}</span>
                      </button>
                    )}
                  </div>
                </div>

                {showInsertRow && activeTableSchema.name !== "audit_log" && !readOnlyOffline && (
                  <form
                    onSubmit={handleInsertTableRow}
                    className="p-4 border-b border-[var(--wa-divider)] bg-[var(--wa-tabbar)] grid grid-cols-1 sm:grid-cols-3 gap-2.5"
                  >
                    {activeTableData.columns.map((col) => (
                      <div key={col} className="space-y-1">
                        <label className="block text-[11px] font-medium text-[var(--wa-muted)]">{col}</label>
                        <input
                          value={insertRowDraft[col] ?? ""}
                          onChange={(e) =>
                            setInsertRowDraft((prev) => ({ ...prev, [col]: e.target.value }))
                          }
                          className="w-full h-9 px-2.5 rounded-[8px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] focus:border-[var(--wa-blue)] text-[13px] outline-none"
                        />
                      </div>
                    ))}
                    <div className="sm:col-span-3 flex justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowInsertRow(false)}
                        className="px-3.5 py-1 rounded-full text-[13px] text-[var(--wa-muted)] cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="px-4 py-1 rounded-full bg-[var(--wa-blue)] text-white text-[13px] font-medium cursor-pointer"
                      >
                        Insert
                      </button>
                    </div>
                  </form>
                )}

                <div data-no-swipe="true" className="overflow-x-auto">
                  <table className="w-full text-[13px] border-collapse" dir="ltr">
                    <thead>
                      <tr className="border-b border-[var(--wa-divider)] bg-[var(--wa-tabbar)]">
                        {activeTableData.columns.map((col) => (
                          <th
                            key={col}
                            className="py-2 px-3 text-left text-[11.5px] font-semibold uppercase tracking-wide text-[var(--wa-muted)] whitespace-nowrap"
                          >
                            {col}
                          </th>
                        ))}
                        {activeTableSchema.name !== "audit_log" && !readOnlyOffline && (
                          <th className="py-2 px-3 text-right text-[11.5px] font-semibold uppercase text-[var(--wa-muted)]">
                            Actions
                          </th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--wa-divider)]">
                      {activeTableData.rows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={activeTableData.columns.length + 1}
                            className="py-6 text-center text-[var(--wa-muted)]"
                          >
                            Empty table.
                          </td>
                        </tr>
                      ) : (
                        activeTableData.rows.map((row, idx) => {
                          const isEditing = editingRowIdx === idx
                          return (
                            <tr key={String(row.__rowid__ ?? idx)} className="hover:bg-[var(--wa-surface-hover)]">
                              {activeTableData.columns.map((col) => {
                                const isNull = row[col] === null || row[col] === undefined
                                const cell = isNull ? null : formatCompactCell(col, row[col])
                                return (
                                  <td
                                    key={col}
                                    title={cell?.full}
                                    className="py-2.5 px-3 align-middle whitespace-nowrap text-[var(--wa-ink)]"
                                  >
                                    {isEditing ? (
                                      <input
                                        value={editingRowDraft[col] ?? ""}
                                        onChange={(e) =>
                                          setEditingRowDraft((p) => ({
                                            ...p,
                                            [col]: e.target.value,
                                          }))
                                        }
                                        className="min-w-[130px] w-full px-2 py-1 rounded-[6px] border border-[var(--wa-blue)] bg-[var(--wa-surface)] text-[13px] outline-none"
                                      />
                                    ) : isNull ? (
                                      <span className="text-[11px] text-[var(--wa-muted)]">NULL</span>
                                    ) : cell?.truncated ? (
                                      <span
                                        title={cell.full}
                                        className="cursor-help underline decoration-dotted decoration-[var(--wa-muted)] underline-offset-2"
                                      >
                                        {cell.display}
                                      </span>
                                    ) : (
                                      cell?.display
                                    )}
                                  </td>
                                )
                              })}
                              {activeTableSchema.name !== "audit_log" && !readOnlyOffline && (
                                <td className="py-2.5 px-3 text-right whitespace-nowrap align-middle">
                                  {isEditing ? (
                                    <div className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => void handleSaveRowEdit(row)}
                                        className="px-2.5 py-0.5 rounded-full bg-[var(--wa-blue)] text-white text-[12px] font-medium cursor-pointer"
                                      >
                                        Save
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingRowIdx(null)}
                                        className="px-2 py-0.5 rounded-full text-[12px] text-[var(--wa-muted)] cursor-pointer"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  ) : (
                                    <div className="inline-flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() => handleStartRowEdit(idx, row)}
                                        className="text-[var(--wa-blue)] hover:opacity-75 cursor-pointer"
                                        title="Edit row"
                                      >
                                        <Edit3 className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleDeleteTableRow(row)}
                                        className="text-[var(--wa-muted)] hover:text-[var(--wa-red)] cursor-pointer"
                                        title="Delete row"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  )}
                                </td>
                              )}
                            </tr>
                          )
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* Collapsible Advanced Query Card (hidden by default to keep UI clean) */}
            <section className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
              <button
                type="button"
                onClick={() => setShowSqlConsole((v) => !v)}
                className="w-full px-4 py-3 flex items-center justify-between text-[14px] font-medium text-[var(--wa-muted)] hover:text-[var(--wa-ink)] hover:bg-[var(--wa-surface-hover)] cursor-pointer transition-colors"
              >
                <span>Advanced Query Console</span>
                <span className="text-[12px] text-[var(--wa-blue)]">
                  {showSqlConsole ? "Hide" : "Open"}
                </span>
              </button>

              {showSqlConsole && (
                <div className="px-4 pb-4 pt-1 border-t border-[var(--wa-divider)] space-y-3">
                  <textarea
                    dir="ltr"
                    rows={3}
                    value={sqlInput}
                    onChange={(e) => setSqlInput(e.target.value)}
                    placeholder="SELECT * FROM accounts;"
                    className="w-full p-3 rounded-[9px] bg-[var(--wa-search)] focus:bg-[var(--wa-surface)] border border-transparent focus:border-[var(--wa-blue)] font-mono text-[13px] text-[var(--wa-ink)] outline-none"
                  />
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
                    <input
                      value={sqlReason}
                      onChange={(e) => setSqlReason(e.target.value)}
                      placeholder="Audit note (optional for read)"
                      className={`${iosInputClass} flex-1`}
                    />
                    <button
                      type="button"
                      onClick={() => void handleRunSqlConsole()}
                      className="inline-flex items-center justify-center gap-1.5 h-10 px-5 rounded-full bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] text-white text-[14px] font-medium cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>Run</span>
                    </button>
                  </div>

                  {sqlWriteFeedback && (
                    <p className="p-3 rounded-[9px] bg-[var(--wa-chrome)] text-[13px] text-[var(--wa-ink)]">
                      {sqlWriteFeedback}
                    </p>
                  )}

                  {sqlResult && (
                    <div data-no-swipe="true" className="overflow-x-auto rounded-[9px] border border-[var(--wa-divider)]">
                      <table className="w-full text-[12.5px] border-collapse" dir="ltr">
                        <thead>
                          <tr className="border-b border-[var(--wa-divider)] bg-[var(--wa-tabbar)]">
                            {sqlResult.columns.map((c) => (
                              <th key={c} className="py-2 px-3 text-left text-[11px] font-semibold uppercase text-[var(--wa-muted)]">
                                {c}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--wa-divider)]">
                          {sqlResult.rows.map((r, i) => (
                            <tr key={i}>
                              {sqlResult.columns.map((c) => {
                                const isNull = r[c] === null || r[c] === undefined
                                const cell = isNull ? null : formatCompactCell(c, r[c])
                                return (
                                  <td
                                    key={c}
                                    title={cell?.full}
                                    className="py-2 px-3 whitespace-nowrap font-mono text-[12px] text-[var(--wa-ink)]"
                                  >
                                    {isNull ? (
                                      <span className="text-[var(--wa-muted)]">NULL</span>
                                    ) : cell?.truncated ? (
                                      <span
                                        title={cell.full}
                                        className="cursor-help underline decoration-dotted decoration-[var(--wa-muted)] underline-offset-2"
                                      >
                                        {cell.display}
                                      </span>
                                    ) : (
                                      cell?.display
                                    )}
                                  </td>
                                )
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 4: CHANGE HISTORY & 1-TAP UNDO                                */}
        {/* ================================================================= */}
        {subTab === "audit" && (
          <section className="space-y-2">
            <h2 className="px-1 text-[13px] font-medium uppercase tracking-wide text-[var(--wa-muted)]">
              Change History &amp; Undo ({auditLogs.length})
            </h2>

            <div className="rounded-[12px] bg-[var(--wa-surface)] border border-[var(--wa-divider)] overflow-hidden">
              {auditLogs.length === 0 ? (
                <p className="p-5 text-[15px] text-[var(--wa-muted)]">No database changes recorded yet.</p>
              ) : (
                auditLogs.map((log, idx) => (
                  <div
                    key={log.id}
                    className={`px-4 py-3.5 space-y-2 ${idx > 0 ? "border-t border-[var(--wa-divider)]" : ""}`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                          <span
                            className={`px-2 py-0.5 rounded-full font-semibold ${
                              log.actor === "ai"
                                ? "bg-[var(--wa-blue)] text-white"
                                : "bg-[var(--wa-search)] text-[var(--wa-ink)]"
                            }`}
                          >
                            {log.actor === "ai" ? "AI" : "You"}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-[var(--wa-search)] text-[var(--wa-muted)]">
                            {formatAuditLabel(log.tool_name)}
                          </span>
                          <span className="text-[var(--wa-muted)]">
                            {log.created_at.replace("T", " ").slice(0, 19)}
                          </span>
                        </div>
                        <p className="text-[15px] font-semibold text-[var(--wa-ink)]">{log.summary}</p>
                        <p className="text-[13px] text-[var(--wa-muted)]">{log.reason}</p>
                      </div>

                      {log.snapshot_id && !readOnlyOffline && (
                        <button
                          type="button"
                          onClick={() => void handleUndoAudit(log.snapshot_id!)}
                          className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--wa-chrome)] hover:bg-[var(--wa-blue)] hover:text-white text-[12.5px] font-medium text-[var(--wa-blue)] transition-colors cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Restore</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  )
}

export default React.memo(DatabaseView)

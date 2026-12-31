import React, { useMemo, useState } from "react"
import { motion } from "motion/react"
import {
  AlertCircle,
  Check,
  Database,
  Edit3,
  HandCoins,
  History,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Table2,
  Trash2,
  X,
} from "lucide-react"
import type { CloudSyncStatusInfo, TraceSqliteEngine } from "@/db/sqliteEngine"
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
import GlyphButton from "./GlyphButton"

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

  // Ledger tab states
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

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      const currency = normalizeCurrencyCode(newAccCurrency)
      if (!currency) {
        flash("err", "Please specify an explicit currency code (e.g. MAD, USD, EUR).")
        return
      }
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
      flash("ok", "Account created locally.")
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Failed to create account.")
    }
  }

  const handleSaveAccountEdit = async (acc: AccountRow) => {
    try {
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
      await engine.deleteTransaction(tx.id, "user")
      onRefresh()
      flash("ok", "Transaction deleted and account balance adjusted.")
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Failed to delete transaction.")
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
          flash(
            "err",
            "Offline Read-Only Mode: only SELECT / PRAGMA read queries are allowed while offline."
          )
          return
        }
        const res = await engine.executeWriteSql({
          sql: trimmed,
          summary: "Manual SQL Console execution",
          reason: sqlReason.trim() || "Manual SQL Console command executed by user.",
          actor: "user",
          toolName: "manual_sql_console",
          allowBalanceUpdate: true,
        })
        setSqlWriteFeedback(
          `Executed successfully (${res.rowsModified} row(s) modified, tables: ${
            res.affectedTables.join(", ") || "none"
          }). Undo snapshot saved.`
        )
        onRefresh()
      }
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "SQL execution failed.")
    }
  }

  const openDebtsCount = useMemo(
    () => debts.filter((d) => d.status === "open").length,
    [debts]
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

  const handleSettleDebt = async (debt: DebtRow) => {
    try {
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

  const handleUndoAudit = async (snapshotId: string) => {
    try {
      const res = await engine.undoSnapshot(snapshotId)
      onRefresh()
      flash("ok", `Restored state before: ${res.restoredSummary}`)
    } catch (err) {
      flash("err", err instanceof Error ? err.message : "Unable to restore snapshot.")
    }
  }

  return (
    <div className="flex-1 w-full max-w-[100rem] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      {/* Header + Offline badge + Sub-tab switcher */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-neutral-200 pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <p className="font-departure text-[11px] uppercase tracking-[0.14em] text-[#0052ff]">
              {cloudStatus?.enabled
                ? readOnlyOffline
                  ? "OFFLINE MIRROR · READ-ONLY"
                  : cloudStatus.encrypted
                    ? "E2EE AES-256 CLOUD + LOCAL MIRROR"
                    : "TURSO CLOUD + LOCAL MIRROR"
                : "100% OFFLINE · ON-DEVICE SQLITE 3"}
            </p>
            {cloudStatus?.enabled && !readOnlyOffline && onSyncNow && (
              <button
                type="button"
                onClick={() => void onSyncNow()}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 border border-neutral-200 hover:border-[#0052ff] font-departure text-[9px] uppercase text-neutral-500 hover:text-[#0052ff] cursor-pointer"
                title="Sync now with Turso"
              >
                <RefreshCw className="w-2.5 h-2.5" />
                <span>SYNC</span>
              </button>
            )}
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-black tracking-tight text-neutral-950">
            Database &amp; Ledger
          </h1>
        </div>

        <div
          role="tablist"
          className="relative inline-flex flex-wrap items-center bg-neutral-100 p-1 border border-neutral-200 select-none self-start sm:self-auto"
        >
          {(
            [
              { id: "ledger", label: "LEDGER", icon: Database },
              {
                id: "debts",
                label: openDebtsCount > 0 ? `DEBTS (${openDebtsCount})` : "DEBTS & LOANS",
                icon: HandCoins,
              },
              { id: "tables", label: `TABLES (${schema.length})`, icon: Table2 },
              { id: "audit", label: "AUDIT & UNDO", icon: History },
            ] as const
          ).map((t) => {
            const Icon = t.icon
            const active = subTab === t.id
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSubTab(t.id)}
                className={`relative inline-flex items-center gap-1.5 px-3 py-1.5 font-departure text-[11px] uppercase tracking-wider z-10 cursor-pointer transition-colors ${
                  active ? "text-white font-bold" : "text-neutral-600 hover:text-neutral-950"
                }`}
              >
                {active && (
                  <motion.div
                    layoutId="dbSubTab"
                    className="absolute inset-0 bg-[#0052ff] z-[-1]"
                    transition={{ type: "spring", stiffness: 500, damping: 35 }}
                  />
                )}
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Strict Offline Read-Only Banner */}
      {readOnlyOffline && (
        <div className="px-4 py-3 border-s-2 border-amber-600 border-y border-e border-amber-300 bg-amber-50/70 flex items-start gap-2.5 text-xs text-amber-900">
          <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-departure text-[11px] uppercase tracking-wider font-bold">
              OFFLINE · READ-ONLY MODE
            </p>
            <p className="text-amber-800">
              You can browse all cached accounts, transactions, tables, and run read-only SELECT queries offline. Editing, deleting, adding records, and Undo are locked until your internet connection returns so your cloud database stays conflict-free.
            </p>
          </div>
        </div>
      )}

      {/* Status notification */}
      {statusMsg && (
        <div
          className={`px-3.5 py-2.5 border text-xs flex items-center justify-between gap-2 ${
            statusMsg.type === "err"
              ? "border-red-500 bg-red-50 text-red-700"
              : "border-neutral-950 bg-neutral-50 text-neutral-900"
          }`}
        >
          <span className="inline-flex items-center gap-2">
            {statusMsg.type === "err" ? (
              <AlertCircle className="w-4 h-4 shrink-0" />
            ) : (
              <Check className="w-4 h-4 text-emerald-600 shrink-0" />
            )}
            <span>{statusMsg.text}</span>
          </span>
          <button type="button" onClick={() => setStatusMsg(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 1: LEDGER (ACCOUNTS + TRANSACTIONS)                           */}
      {/* ================================================================= */}
      {subTab === "ledger" && (
        <div className="space-y-8">
          {/* Accounts Ledger */}
          <section className="border-t-2 border-neutral-950 pt-4 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-departure text-xs uppercase tracking-widest text-neutral-600">
                ACCOUNTS ({accounts.length})
              </h2>
              {!readOnlyOffline && (
                <button
                  type="button"
                  onClick={() => {
                    setNewAccCurrency(settings.defaultCurrency ?? "")
                    setShowAddAccount((v) => !v)
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-neutral-950 bg-white hover:bg-neutral-950 hover:text-white font-departure text-[11px] uppercase tracking-wider transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>NEW ACCOUNT</span>
                </button>
              )}
            </div>

            {showAddAccount && !readOnlyOffline && (
              <form
                onSubmit={handleCreateAccount}
                className="p-4 border border-neutral-950 bg-neutral-50/70 grid grid-cols-1 sm:grid-cols-3 gap-3"
              >
                <input
                  required
                  value={newAccName}
                  onChange={(e) => setNewAccName(e.target.value)}
                  placeholder="Account name (e.g. Main Cash)"
                  className="h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm outline-none"
                />
                <input
                  value={newAccInstitution}
                  onChange={(e) => setNewAccInstitution(e.target.value)}
                  placeholder="Bank / Institution (optional)"
                  className="h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm outline-none"
                />
                <select
                  value={newAccType}
                  onChange={(e) => setNewAccType(e.target.value)}
                  className="h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm outline-none"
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
                  placeholder="Currency (e.g. MAD, USD, EUR)"
                  className="h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm font-departure uppercase outline-none"
                />
                <input
                  type="number"
                  step="0.01"
                  value={newAccBalance}
                  onChange={(e) => setNewAccBalance(e.target.value)}
                  placeholder="Opening balance"
                  className="h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm font-departure outline-none"
                />
                <input
                  required
                  value={newAccReason}
                  onChange={(e) => setNewAccReason(e.target.value)}
                  placeholder="Audit note / reason"
                  className="h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm outline-none"
                />
                <div className="sm:col-span-3 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddAccount(false)}
                    className="h-9 px-3 border border-neutral-300 bg-white font-departure text-[11px] uppercase cursor-pointer"
                  >
                    CANCEL
                  </button>
                  <GlyphButton type="submit" variant="reversed" className="h-9 px-4 text-[11px]">
                    CREATE ACCOUNT
                  </GlyphButton>
                </div>
              </form>
            )}

            {accounts.length === 0 ? (
              <p className="py-6 text-sm text-neutral-500 border-t border-b border-neutral-200">
                No accounts yet. Tell Trace your balance in Chat or add an account manually above.
              </p>
            ) : (
              <div className="divide-y divide-neutral-200 border-t border-b border-neutral-200">
                {accounts.map((acc) => {
                  const isEditing = editingAccId === acc.id
                  return (
                    <div key={acc.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      {isEditing ? (
                        <div className="flex-1 grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <input
                            value={editAccName}
                            onChange={(e) => setEditAccName(e.target.value)}
                            className="h-9 px-2.5 border border-neutral-300 text-sm outline-none focus:border-[#0052ff]"
                            placeholder="Name"
                          />
                          <input
                            value={editAccInst}
                            onChange={(e) => setEditAccInst(e.target.value)}
                            className="h-9 px-2.5 border border-neutral-300 text-sm outline-none focus:border-[#0052ff]"
                            placeholder="Institution"
                          />
                          <input
                            value={editAccNotes}
                            onChange={(e) => setEditAccNotes(e.target.value)}
                            className="h-9 px-2.5 border border-neutral-300 text-sm outline-none focus:border-[#0052ff]"
                            placeholder="Notes"
                          />
                          <div className="sm:col-span-3 flex gap-2">
                            <button
                              type="button"
                              onClick={() => void handleSaveAccountEdit(acc)}
                              className="px-3 py-1 bg-[#0052ff] text-white font-departure text-[10px] uppercase cursor-pointer"
                            >
                              SAVE
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingAccId(null)}
                              className="px-3 py-1 border border-neutral-300 font-departure text-[10px] uppercase cursor-pointer"
                            >
                              CANCEL
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="space-y-0.5 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-neutral-950 text-sm sm:text-base">
                                {acc.name}
                              </span>
                              <span className="px-1.5 py-0.5 bg-neutral-100 border border-neutral-200 font-departure text-[10px] uppercase text-neutral-600">
                                {acc.account_type}
                              </span>
                            </div>
                            <p className="text-xs text-neutral-500">
                              {[acc.institution, acc.notes].filter(Boolean).join(" · ") || acc.id}
                            </p>
                          </div>

                          <div className="flex items-center justify-between sm:justify-end gap-4">
                            <span
                              dir="ltr"
                              className="font-departure text-base sm:text-lg font-bold text-neutral-950 tabular-nums"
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
                                className="p-1.5 border border-neutral-200 hover:border-[#0052ff] text-neutral-500 hover:text-[#0052ff] transition-colors cursor-pointer"
                                title="Edit account details"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          {/* Transactions Ledger */}
          <section className="border-t-2 border-neutral-950 pt-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-departure text-xs uppercase tracking-widest text-neutral-600">
                TRANSACTIONS ({filteredTransactions.length})
              </h2>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    value={txSearch}
                    onChange={(e) => setTxSearch(e.target.value)}
                    placeholder="Search reason, category..."
                    className="h-9 pl-8 pr-3 border border-neutral-300 focus:border-[#0052ff] text-xs outline-none bg-white w-44 sm:w-56"
                  />
                </div>
                <select
                  value={txFilterAccount}
                  onChange={(e) => setTxFilterAccount(e.target.value)}
                  className="h-9 px-2.5 border border-neutral-300 focus:border-[#0052ff] text-xs outline-none bg-white"
                >
                  <option value="">All Accounts</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                {accounts.length > 0 && !readOnlyOffline && (
                  <button
                    type="button"
                    onClick={() => {
                      setTxAccountId(accounts[0]?.id ?? "")
                      setShowAddTx((v) => !v)
                    }}
                    className="inline-flex items-center gap-1.5 h-9 px-3 border border-neutral-950 bg-white hover:bg-neutral-950 hover:text-white font-departure text-[11px] uppercase tracking-wider transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>LOG ENTRY</span>
                  </button>
                )}
              </div>
            </div>

            {showAddTx && accounts.length > 0 && !readOnlyOffline && (
              <form
                onSubmit={handleAddTransaction}
                className="p-4 border border-neutral-950 bg-neutral-50/70 grid grid-cols-1 sm:grid-cols-3 gap-3"
              >
                <select
                  value={txAccountId || accounts[0]?.id}
                  onChange={(e) => setTxAccountId(e.target.value)}
                  className="h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm outline-none"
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
                  className="h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm outline-none"
                >
                  <option value="expense">Expense</option>
                  <option value="income">Income</option>
                  <option value="reconciliation_adjustment">Reconciliation Adjustment (+/-)</option>
                </select>
                <input
                  required
                  type="number"
                  step="0.01"
                  value={txAmount}
                  onChange={(e) => setTxAmount(e.target.value)}
                  placeholder="Amount"
                  className="h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm font-departure outline-none"
                />
                <input
                  value={txCategory}
                  onChange={(e) => setTxCategory(e.target.value)}
                  placeholder="Category (e.g. Groceries)"
                  className="h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm outline-none"
                />
                <input
                  value={txMerchant}
                  onChange={(e) => setTxMerchant(e.target.value)}
                  placeholder="Merchant / Party (optional)"
                  className="h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm outline-none"
                />
                <input
                  required
                  value={txReason}
                  onChange={(e) => setTxReason(e.target.value)}
                  placeholder="Required audit reason"
                  className="h-10 px-3 bg-white border border-neutral-300 focus:border-[#0052ff] text-sm outline-none"
                />
                <div className="sm:col-span-3 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddTx(false)}
                    className="h-9 px-3 border border-neutral-300 bg-white font-departure text-[11px] uppercase cursor-pointer"
                  >
                    CANCEL
                  </button>
                  <GlyphButton type="submit" variant="reversed" className="h-9 px-4 text-[11px]">
                    RECORD ENTRY
                  </GlyphButton>
                </div>
              </form>
            )}

            {filteredTransactions.length === 0 ? (
              <p className="py-6 text-sm text-neutral-500 border-t border-b border-neutral-200">
                No transactions match this filter yet.
              </p>
            ) : (
              <div className="divide-y divide-neutral-200 border-t border-b border-neutral-200">
                {filteredTransactions.map((tx) => {
                  const acc = accountMap.get(tx.account_id)
                  const isPos = tx.amount > 0
                  return (
                    <div
                      key={tx.id}
                      className="py-3 grid grid-cols-1 sm:grid-cols-12 gap-2 sm:gap-4 items-start"
                    >
                      <div className="sm:col-span-3 space-y-0.5">
                        <span className="font-departure text-[11px] text-neutral-500 block">
                          {formatOccurredPrecision(tx.occurred_at)}
                        </span>
                        <span className="text-xs font-medium text-neutral-900 block">
                          {acc?.name ?? tx.account_id}
                        </span>
                        <span className="inline-block px-1.5 py-0.5 bg-neutral-100 border border-neutral-200 font-departure text-[9px] uppercase text-neutral-600">
                          {tx.type.replace(/_/g, " ")}
                        </span>
                      </div>

                      <div className="sm:col-span-6 space-y-0.5">
                        <p className="text-sm text-neutral-900 leading-snug">{tx.reason}</p>
                        <p className="text-xs text-neutral-500">
                          {[tx.category, tx.merchant_or_party].filter(Boolean).join(" · ") || "—"}
                        </p>
                      </div>

                      <div className="sm:col-span-3 flex sm:flex-col items-center sm:items-end justify-between gap-1">
                        <span
                          dir="ltr"
                          className={`font-departure text-sm font-bold tabular-nums ${
                            isPos ? "text-emerald-700" : "text-neutral-950"
                          }`}
                        >
                          {formatMoney(tx.amount, tx.currency, true)}
                        </span>
                        <div className="flex items-center gap-2">
                          {tx.balance_after !== null && (
                            <span
                              dir="ltr"
                              className="font-departure text-[10px] text-neutral-400 tabular-nums"
                            >
                              BAL {tx.balance_after.toFixed(2)}
                            </span>
                          )}
                          {!readOnlyOffline && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteTransaction(tx)}
                              className="p-1 text-neutral-400 hover:text-red-600 transition-colors cursor-pointer"
                              title="Delete transaction and adjust balance"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: TABLES & SQL EXPLORER (ALL CORE + CUSTOM AI TABLES)        */}
      {/* ================================================================= */}
      {/* ================================================================= */}
      {/* TAB 2: DEBTS & LOANS                                              */}
      {/* ================================================================= */}
      {subTab === "debts" && (
        <div className="space-y-6">
          {/* Live Summary Strip */}
          <div className="border-t-2 border-neutral-950 pt-4 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="font-departure text-xs uppercase tracking-widest text-neutral-600">
                  DEBTS &amp; LOANS OVERVIEW
                </h2>
                <p className="text-xs text-neutral-500 mt-1">
                  Tell Accountant in Chat to record new loans, log repayments, or ask about balances owed.
                </p>
              </div>

              <div className="inline-flex items-center border border-neutral-200 bg-neutral-100 p-0.5 self-start sm:self-auto">
                {(["open", "settled", "all"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setDebtFilter(f)}
                    className={`px-2.5 py-1 font-departure text-[10px] uppercase tracking-wider cursor-pointer transition-colors ${
                      debtFilter === f
                        ? "bg-neutral-950 text-white font-bold"
                        : "text-neutral-600 hover:text-neutral-950"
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
                    className="p-3.5 border border-neutral-200 bg-neutral-50/60 space-y-2"
                  >
                    <p className="font-departure text-[10px] uppercase tracking-wider text-neutral-400">
                      OPEN SUMMARY ({sum.currency})
                    </p>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs text-neutral-600">Owed to you</span>
                      <span className="font-departure text-sm font-bold text-emerald-700 tabular-nums" dir="ltr">
                        {formatMoney(sum.owedToMe, sum.currency)}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs text-neutral-600">You owe</span>
                      <span className="font-departure text-sm font-bold text-neutral-950 tabular-nums" dir="ltr">
                        {formatMoney(sum.iOwe, sum.currency)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {filteredDebts.length === 0 ? (
              <div className="py-8 text-sm text-neutral-500 border-t border-b border-neutral-200">
                {debts.length === 0
                  ? "No debts or loans recorded yet. Tell Accountant in Chat whenever you borrow, lend, or repay money."
                  : `No ${debtFilter} debts or loans match this filter.`}
              </div>
            ) : (
              <div className="divide-y divide-neutral-200 border-t border-b border-neutral-200">
                {filteredDebts.map((debt) => {
                  const linkedAcc = debt.account_id ? accountMap.get(debt.account_id) : null
                  const isSettled = debt.status === "settled"
                  return (
                    <div
                      key={debt.id}
                      className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-display text-base font-bold text-neutral-950">
                            {debt.person}
                          </span>
                          <span
                            className={`font-departure text-[10px] uppercase tracking-wider px-1.5 py-0.5 border ${
                              isSettled
                                ? "border-neutral-200 bg-neutral-100 text-neutral-500"
                                : debt.direction === "owed_to_me"
                                  ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                                  : "border-neutral-950 bg-neutral-950 text-white"
                            }`}
                          >
                            {isSettled
                              ? "SETTLED"
                              : debt.direction === "owed_to_me"
                                ? "OWED TO YOU"
                                : "YOU OWE"}
                          </span>
                          <span className="font-departure text-[10px] text-neutral-400">
                            {formatOccurredPrecision(debt.occurred_at)}
                          </span>
                          {linkedAcc && (
                            <span className="font-departure text-[10px] text-neutral-500">
                              · {linkedAcc.name}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-neutral-600">{debt.reason}</p>
                      </div>

                      <div className="flex items-center gap-3 self-end sm:self-center shrink-0">
                        <div className="text-right">
                          <p
                            className={`font-departure text-base font-bold tabular-nums ${
                              isSettled
                                ? "text-neutral-400 line-through"
                                : debt.direction === "owed_to_me"
                                  ? "text-emerald-700"
                                  : "text-neutral-950"
                            }`}
                            dir="ltr"
                          >
                            {formatMoney(
                              isSettled ? debt.original_amount : debt.remaining_amount,
                              debt.currency
                            )}
                          </p>
                          {!isSettled && debt.remaining_amount < debt.original_amount && (
                            <p className="font-departure text-[10px] text-neutral-400 tabular-nums" dir="ltr">
                              of {formatMoney(debt.original_amount, debt.currency)}
                            </p>
                          )}
                        </div>

                        {!readOnlyOffline && (
                          <div className="flex items-center gap-1">
                            {!isSettled && (
                              <button
                                type="button"
                                onClick={() => void handleSettleDebt(debt)}
                                title="Mark as settled (without modifying account balance)"
                                className="px-2 py-1 border border-neutral-300 hover:border-emerald-600 hover:text-emerald-700 font-departure text-[10px] uppercase cursor-pointer"
                              >
                                SETTLE
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleDeleteDebt(debt)}
                              title="Delete debt record"
                              className="p-1.5 border border-neutral-200 hover:border-red-500 text-neutral-400 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === "tables" && (
        <div className="space-y-6">
          {/* Table selector strip */}
          <div className="flex flex-wrap items-center gap-2">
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
                  className={`px-3 py-1.5 border font-departure text-xs flex items-center gap-2 cursor-pointer transition-colors ${
                    active
                      ? "bg-neutral-950 border-neutral-950 text-white"
                      : "bg-white border-neutral-300 text-neutral-700 hover:border-[#0052ff]"
                  }`}
                >
                  <span>{tbl.name}</span>
                  <span
                    className={`text-[10px] px-1 ${
                      active ? "bg-white/20 text-white" : "bg-neutral-100 text-neutral-500"
                    }`}
                  >
                    {tbl.rowCount}
                  </span>
                  {!tbl.isCore && (
                    <span className="text-[9px] uppercase text-[#70aaff] font-bold">AI</span>
                  )}
                </button>
              )
            })}
          </div>

          {activeTableSchema && (
            <section className="border-t-2 border-neutral-950 pt-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-departure text-sm font-bold text-neutral-950">
                    {activeTableSchema.name}{" "}
                    <span className="text-xs font-normal text-neutral-500">
                      ({activeTableSchema.rowCount} rows · {activeTableSchema.columns.length} cols)
                    </span>
                  </h2>
                  <p className="font-departure text-[10px] text-neutral-500 mt-0.5 break-all">
                    {activeTableSchema.columns.map((c) => `${c.name}:${c.type || "ANY"}`).join(" · ")}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    value={tableFilter}
                    onChange={(e) => setTableFilter(e.target.value)}
                    placeholder="Filter rows..."
                    className="h-8 px-2.5 border border-neutral-300 focus:border-[#0052ff] text-xs outline-none bg-white w-36 sm:w-48"
                  />
                  {activeTableSchema.name !== "audit_log" && !readOnlyOffline && (
                    <button
                      type="button"
                      onClick={() => {
                        setInsertRowDraft({})
                        setShowInsertRow((v) => !v)
                      }}
                      className="inline-flex items-center gap-1 h-8 px-2.5 border border-neutral-950 bg-white hover:bg-neutral-950 hover:text-white font-departure text-[10px] uppercase cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>ADD ROW</span>
                    </button>
                  )}
                </div>
              </div>

              {showInsertRow && activeTableSchema.name !== "audit_log" && !readOnlyOffline && (
                <form
                  onSubmit={handleInsertTableRow}
                  className="p-3.5 border border-neutral-950 bg-neutral-50 grid grid-cols-1 sm:grid-cols-3 gap-2.5"
                >
                  {activeTableData.columns.map((col) => (
                    <div key={col} className="space-y-1">
                      <label className="block font-departure text-[10px] uppercase text-neutral-500">
                        {col}
                      </label>
                      <input
                        value={insertRowDraft[col] ?? ""}
                        onChange={(e) =>
                          setInsertRowDraft((prev) => ({ ...prev, [col]: e.target.value }))
                        }
                        className="w-full h-9 px-2.5 bg-white border border-neutral-300 focus:border-[#0052ff] text-xs outline-none"
                      />
                    </div>
                  ))}
                  <div className="sm:col-span-3 flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowInsertRow(false)}
                      className="h-8 px-3 border border-neutral-300 bg-white font-departure text-[10px] uppercase cursor-pointer"
                    >
                      CANCEL
                    </button>
                    <button
                      type="submit"
                      className="h-8 px-4 bg-[#0052ff] text-white font-departure text-[10px] uppercase cursor-pointer"
                    >
                      INSERT ROW
                    </button>
                  </div>
                </form>
              )}

              <div className="overflow-x-auto border border-neutral-200 bg-white">
                <table className="w-full text-xs border-collapse" dir="ltr">
                  <thead>
                    <tr className="border-b border-neutral-950 bg-neutral-50">
                      {activeTableData.columns.map((col) => (
                        <th
                          key={col}
                          className="py-2 px-2.5 text-left font-departure text-[10px] uppercase tracking-wider text-neutral-600 whitespace-nowrap"
                        >
                          {col}
                        </th>
                      ))}
                      {activeTableSchema.name !== "audit_log" && !readOnlyOffline && (
                        <th className="py-2 px-2.5 text-right font-departure text-[10px] uppercase text-neutral-500">
                          ACTIONS
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {activeTableData.rows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={activeTableData.columns.length + 1}
                          className="py-6 text-center text-neutral-500"
                        >
                          Empty table.
                        </td>
                      </tr>
                    ) : (
                      activeTableData.rows.map((row, idx) => {
                        const isEditing = editingRowIdx === idx
                        return (
                          <tr key={String(row.__rowid__ ?? idx)} className="hover:bg-neutral-50/70">
                            {activeTableData.columns.map((col) => {
                              const isNull = row[col] === null || row[col] === undefined
                              const cell = isNull ? null : formatCompactCell(col, row[col])
                              return (
                                <td
                                  key={col}
                                  title={cell?.full}
                                  className="py-2 px-2.5 align-middle whitespace-nowrap text-neutral-800"
                                >
                                  {isEditing ? (
                                    <input
                                      value={editingRowDraft[col] ?? ""}
                                      onChange={(e) =>
                                        setEditingRowDraft((p) => ({ ...p, [col]: e.target.value }))
                                      }
                                      className="min-w-[140px] w-full px-1.5 py-1 border border-[#0052ff] bg-white text-xs outline-none"
                                    />
                                  ) : isNull ? (
                                    <span className="font-departure text-[10px] text-neutral-300">
                                      NULL
                                    </span>
                                  ) : cell?.truncated ? (
                                    <span
                                      title={cell.full}
                                      className="cursor-help underline decoration-dotted decoration-neutral-400 underline-offset-2"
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
                              <td className="py-2 px-2.5 text-right whitespace-nowrap align-middle">
                                {isEditing ? (
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => void handleSaveRowEdit(row)}
                                      className="px-2 py-0.5 bg-[#0052ff] text-white font-departure text-[10px] cursor-pointer"
                                    >
                                      SAVE
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingRowIdx(null)}
                                      className="px-2 py-0.5 border border-neutral-300 font-departure text-[10px] cursor-pointer"
                                    >
                                      X
                                    </button>
                                  </div>
                                ) : (
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleStartRowEdit(idx, row)}
                                      className="text-neutral-400 hover:text-[#0052ff] cursor-pointer"
                                      title="Edit row"
                                    >
                                      <Edit3 className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteTableRow(row)}
                                      className="text-neutral-400 hover:text-red-600 cursor-pointer"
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

          {/* Offline SQL Console */}
          <section className="border-t-2 border-neutral-950 pt-4 space-y-3">
            <h2 className="font-departure text-xs uppercase tracking-widest text-neutral-600">
              OFFLINE SQL CONSOLE
            </h2>
            <textarea
              dir="ltr"
              rows={3}
              value={sqlInput}
              onChange={(e) => setSqlInput(e.target.value)}
              placeholder="SELECT * FROM accounts;"
              className="w-full p-3 border border-neutral-300 focus:border-[#0052ff] font-departure text-xs bg-white outline-none"
            />
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
              <input
                value={sqlReason}
                onChange={(e) => setSqlReason(e.target.value)}
                placeholder="Audit reason (optional for SELECT, recommended for write SQL)"
                className="flex-1 h-9 px-3 border border-neutral-300 focus:border-[#0052ff] text-xs outline-none bg-white"
              />
              <GlyphButton
                variant="standard"
                onClick={() => void handleRunSqlConsole()}
                className="h-9 px-4 text-[11px]"
              >
                <Play className="w-3 h-3" />
                <span>EXECUTE SQL</span>
              </GlyphButton>
            </div>

            {sqlWriteFeedback && (
              <p className="p-2.5 border border-neutral-950 bg-neutral-50 font-departure text-xs text-neutral-800">
                {sqlWriteFeedback}
              </p>
            )}

            {sqlResult && (
              <div className="overflow-x-auto border border-neutral-200 bg-white">
                <table className="w-full text-xs border-collapse" dir="ltr">
                  <thead>
                    <tr className="border-b border-neutral-950 bg-neutral-50">
                      {sqlResult.columns.map((c) => (
                        <th key={c} className="py-1.5 px-2.5 text-left font-departure text-[10px] uppercase text-neutral-600">
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {sqlResult.rows.map((r, i) => (
                      <tr key={i}>
                        {sqlResult.columns.map((c) => {
                          const isNull = r[c] === null || r[c] === undefined
                          const cell = isNull ? null : formatCompactCell(c, r[c])
                          return (
                            <td
                              key={c}
                              title={cell?.full}
                              className="py-1.5 px-2.5 whitespace-nowrap font-departure text-[11px] text-neutral-800"
                            >
                              {isNull ? (
                                <span className="text-neutral-300">NULL</span>
                              ) : cell?.truncated ? (
                                <span
                                  title={cell.full}
                                  className="cursor-help underline decoration-dotted decoration-neutral-400 underline-offset-2"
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
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: AUDIT LOG & 1-TAP UNDO                                     */}
      {/* ================================================================= */}
      {subTab === "audit" && (
        <section className="border-t-2 border-neutral-950 pt-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-departure text-xs uppercase tracking-widest text-neutral-600">
              CHANGE LEDGER &amp; SNAPSHOT UNDO ({auditLogs.length})
            </h2>
          </div>

          {auditLogs.length === 0 ? (
            <p className="py-6 text-sm text-neutral-500 border-t border-b border-neutral-200">
              No database mutations recorded yet.
            </p>
          ) : (
            <div className="divide-y divide-neutral-200 border-t border-b border-neutral-200">
              {auditLogs.map((log) => (
                <div key={log.id} className="py-3.5 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 font-departure text-[10px] uppercase ${
                            log.actor === "ai"
                              ? "bg-[#0052ff] text-white"
                              : "bg-neutral-950 text-white"
                          }`}
                        >
                          {log.actor}
                        </span>
                        <span className="px-1.5 py-0.5 border border-neutral-200 bg-neutral-50 font-departure text-[10px] uppercase text-neutral-700">
                          {log.tool_name}
                        </span>
                        <span className="font-departure text-[10px] text-neutral-400">
                          {log.created_at.replace("T", " ").slice(0, 19)}
                        </span>
                      </div>
                      <p className="text-sm font-semibold text-neutral-950">{log.summary}</p>
                      <p className="text-xs text-neutral-600">{log.reason}</p>
                    </div>

                    {log.snapshot_id && !readOnlyOffline && (
                      <button
                        type="button"
                        onClick={() => void handleUndoAudit(log.snapshot_id!)}
                        className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 border border-neutral-950 bg-white hover:bg-[#0052ff] hover:border-[#0052ff] hover:text-white font-departure text-[10px] uppercase tracking-wider transition-colors cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>RESTORE BEFORE THIS</span>
                      </button>
                    )}
                  </div>

                  {log.sql_executed && (
                    <pre
                      dir="ltr"
                      className="p-2 bg-neutral-50 border border-neutral-200 font-departure text-[10px] text-neutral-600 overflow-x-auto whitespace-pre-wrap"
                    >
                      {log.sql_executed}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  )
}

export default DatabaseView

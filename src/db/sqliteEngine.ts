import initSqlJs, { type Database, type SqlJsStatic } from "sql.js"
import Decimal from "decimal.js"
import { CORE_TABLES, INITIAL_SCHEMA_SQL } from "./schema"
import {
  createDefaultPersistence,
  requestPersistentStorage,
  type PersistenceAdapter,
} from "./persistence"
import { exactAdd, roundMoney } from "@/lib/calculator"
import { normalizeCurrencyCode } from "@/lib/rtl"
import type {
  AccountRow,
  AccountType,
  AuditLogRow,
  ColumnInfo,
  ForeignKeyInfo,
  FullJsonBackup,
  SqlQueryResult,
  TableSchemaInfo,
  TransactionRow,
  TransactionType,
} from "@/types"
import { loadSettings, updateSettings } from "@/lib/storage"

const MAX_QUERY_ROWS = 500
const SQLITE_HEADER = "SQLite format 3\0"

function makeId(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : Math.random().toString(36).slice(2, 14)
  return `${prefix}_${rand}`
}

function slugifyId(prefix: string, name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24)
  const suffix = Math.random().toString(36).slice(2, 6)
  return slug ? `${prefix}_${slug}_${suffix}` : makeId(prefix)
}

function stripLeadingComments(sql: string): string {
  let s = sql.trim()
  while (true) {
    if (s.startsWith("--")) {
      const nl = s.indexOf("\n")
      s = nl === -1 ? "" : s.slice(nl + 1).trim()
    } else if (s.startsWith("/*")) {
      const end = s.indexOf("*/")
      s = end === -1 ? "" : s.slice(end + 2).trim()
    } else {
      break
    }
  }
  return s
}

function isReadOnlySql(sql: string): boolean {
  const cleaned = stripLeadingComments(sql)
  if (!cleaned) return false
  // Disallow stacked statements in read-only queries (ignore trailing single semicolon)
  const withoutTrailingSemi = cleaned.replace(/;\s*$/, "")
  if (withoutTrailingSemi.includes(";")) {
    return false
  }
  const firstWord = withoutTrailingSemi.split(/\s+/)[0]?.toUpperCase() ?? ""
  if (firstWord === "SELECT" || firstWord === "WITH" || firstWord === "EXPLAIN") {
    return !/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|VACUUM|REINDEX)\b/i.test(
      withoutTrailingSemi
    )
  }
  if (firstWord === "PRAGMA") {
    // Allow read-only PRAGMAs (no assignment '=')
    return !withoutTrailingSemi.includes("=")
  }
  return false
}

function extractAffectedTables(sql: string): string[] {
  const found = new Set<string>()
  const regex =
    /\b(?:INTO|UPDATE|FROM|TABLE(?:\s+IF\s+(?:NOT\s+)?EXISTS)?|JOIN)\s+[`"\[]?([A-Za-z_][A-Za-z0-9_]*)[`"\]]?/gi
  let m: RegExpExecArray | null
  while ((m = regex.exec(sql)) !== null) {
    if (m[1]) found.add(m[1])
  }
  return Array.from(found)
}

function hasProtectedAuditMutation(sql: string): boolean {
  return /\b(DROP|ALTER|DELETE\s+FROM|TRUNCATE|UPDATE)\b[\s\S]{0,60}\baudit_log\b/i.test(sql)
}

function hasDirectAccountBalanceMutation(sql: string): boolean {
  return /\bUPDATE\b[\s\S]{0,80}\baccounts\b[\s\S]{0,120}\bSET\b[\s\S]{0,120}\bbalance\s*=/i.test(sql)
}

function validateReason(reason: string): string {
  const trimmed = (reason ?? "").trim()
  if (trimmed.length < 3) {
    throw new Error("An audit reason (paraphrased accountant note) is required for every database write.")
  }
  return trimmed
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64")
  }
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"))
  }
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function isValidSqliteHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false
  for (let i = 0; i < 16; i++) {
    if (bytes[i] !== SQLITE_HEADER.charCodeAt(i)) return false
  }
  return true
}

export interface CreateAccountInput {
  id?: string
  name: string
  institution?: string | null
  account_type?: AccountType | string
  currency: string
  initial_balance?: number
  notes?: string | null
  reason: string
  actor?: "ai" | "user"
  toolName?: string
}

export interface RecordTransactionInput {
  account_id: string
  type: Exclude<TransactionType, "transfer_in" | "transfer_out">
  /** Positive magnitude or signed delta; normalized based on type */
  amount: number
  category?: string | null
  merchant_or_party?: string | null
  reason: string
  occurred_at?: string
  /** Strictly required to be true when type === 'reconciliation_adjustment' */
  user_confirmed_unexplained?: boolean
  actor?: "ai" | "user"
  toolName?: string
}

export interface RecordTransferInput {
  from_account_id: string
  to_account_id: string
  amount: number
  destination_amount?: number
  reason: string
  occurred_at?: string
  actor?: "ai" | "user"
  toolName?: string
}

type ChangeListener = () => void

export class TraceSqliteEngine {
  private SQL: SqlJsStatic | null = null
  private db: Database | null = null
  private persistence: PersistenceAdapter
  private initPromise: Promise<void> | null = null
  private listeners = new Set<ChangeListener>()
  private wasmLocateFile?: (file: string) => string

  constructor(options?: {
    persistence?: PersistenceAdapter
    wasmLocateFile?: (file: string) => string
  }) {
    this.persistence = options?.persistence ?? createDefaultPersistence()
    this.wasmLocateFile = options?.wasmLocateFile
  }

  subscribe(listener: ChangeListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emitChange(): void {
    for (const fn of this.listeners) {
      try {
        fn()
      } catch {
        // ignore
      }
    }
  }

  getPersistence(): PersistenceAdapter {
    return this.persistence
  }

  async init(): Promise<void> {
    if (this.db) return
    if (!this.initPromise) {
      this.initPromise = this._initInternal()
    }
    return this.initPromise
  }

  private async _initInternal(): Promise<void> {
    if (typeof window !== "undefined" && !this.wasmLocateFile) {
      const base = (import.meta.env?.BASE_URL ?? "/").replace(/\/?$/, "/")
      const wasmUrl = new URL(`${base}wasm/sql-wasm-browser.wasm`, window.location.origin).href
      const res = await fetch(wasmUrl)
      if (!res.ok) {
        throw new Error(`Failed to fetch SQLite WASM (${res.status}) from ${wasmUrl}`)
      }
      const wasmBinary = await res.arrayBuffer()
      this.SQL = await initSqlJs({ wasmBinary })
    } else {
      const locateFile = this.wasmLocateFile ?? ((file: string) => file)
      this.SQL = await initSqlJs({ locateFile })
    }
    await requestPersistentStorage()

    const savedBytes = await this.persistence.loadSqliteBytes()
    if (savedBytes && isValidSqliteHeader(savedBytes)) {
      this.db = new this.SQL.Database(savedBytes)
      this.db.run("PRAGMA foreign_keys = ON;")
      // Ensure core tables exist if an older/custom DB was imported
      this.db.run(INITIAL_SCHEMA_SQL)
    } else {
      this.db = new this.SQL.Database()
      this.db.run(INITIAL_SCHEMA_SQL)
      await this.persist()
    }
    this.emitChange()
  }

  private requireDb(): Database {
    if (!this.db) {
      throw new Error("Trace SQLite engine is not initialized yet. Call init() first.")
    }
    return this.db
  }

  private async persist(): Promise<void> {
    const db = this.requireDb()
    const bytes = db.export()
    await this.persistence.saveSqliteBytes(bytes)
    this.emitChange()
  }

  private async capturePreWriteSnapshot(batchId: string, summary: string): Promise<string> {
    const db = this.requireDb()
    const snapshotId = makeId("snap")
    const bytes = db.export()
    await this.persistence.saveSnapshot({
      id: snapshotId,
      batchId,
      summary,
      createdAt: new Date().toISOString(),
      bytes,
    })
    return snapshotId
  }

  private runQueryInternal(
    sql: string,
    params: Array<string | number | null | Uint8Array> = [],
    maxRows = MAX_QUERY_ROWS
  ): SqlQueryResult {
    const db = this.requireDb()
    const stmt = db.prepare(sql)
    try {
      if (params.length > 0) {
        stmt.bind(params)
      }
      const columns = stmt.getColumnNames()
      const rows: Record<string, unknown>[] = []
      let truncated = false

      while (stmt.step()) {
        if (rows.length >= maxRows) {
          truncated = true
          break
        }
        rows.push(stmt.getAsObject())
      }

      return {
        columns,
        rows,
        rowCount: rows.length,
        truncated,
      }
    } finally {
      stmt.free()
    }
  }

  queryReadOnly(
    sql: string,
    params: Array<string | number | null> = [],
    maxRows = MAX_QUERY_ROWS
  ): SqlQueryResult {
    if (!isReadOnlySql(sql)) {
      throw new Error(
        "query_sql only permits single read-only SELECT, WITH, PRAGMA, or EXPLAIN queries. Use a write tool for modifications."
      )
    }
    return this.runQueryInternal(sql, params, maxRows)
  }

  getSchemaInfo(): TableSchemaInfo[] {
    const tablesRes = this.runQueryInternal(
      `SELECT name, sql FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY CASE name
         WHEN 'accounts' THEN 1
         WHEN 'transactions' THEN 2
         WHEN 'financial_notes' THEN 3
         WHEN 'audit_log' THEN 99
         ELSE 50
       END, name ASC`
    )

    return tablesRes.rows.map((row) => {
      const name = String(row.name)
      const quoted = `"${name.replace(/"/g, '""')}"`
      const colRes = this.runQueryInternal(`PRAGMA table_info(${quoted})`)
      const fkRes = this.runQueryInternal(`PRAGMA foreign_key_list(${quoted})`)
      const countRes = this.runQueryInternal(`SELECT COUNT(*) AS cnt FROM ${quoted}`)
      const rowCount = Number(countRes.rows[0]?.cnt ?? 0)

      return {
        name,
        sql: String(row.sql ?? ""),
        rowCount,
        columns: colRes.rows as unknown as ColumnInfo[],
        foreignKeys: fkRes.rows as unknown as ForeignKeyInfo[],
        isCore: CORE_TABLES.has(name),
      }
    })
  }

  listAccounts(includeArchived = false): AccountRow[] {
    const sql = includeArchived
      ? `SELECT * FROM accounts ORDER BY is_archived ASC, updated_at DESC, name ASC`
      : `SELECT * FROM accounts WHERE is_archived = 0 ORDER BY updated_at DESC, name ASC`
    return this.runQueryInternal(sql).rows as unknown as AccountRow[]
  }

  getAccountById(id: string): AccountRow | null {
    const res = this.runQueryInternal(`SELECT * FROM accounts WHERE id = ? LIMIT 1`, [id])
    return (res.rows[0] as unknown as AccountRow) ?? null
  }

  listTransactions(options?: {
    accountId?: string
    type?: string
    search?: string
    limit?: number
  }): TransactionRow[] {
    const clauses: string[] = []
    const params: Array<string | number | null> = []

    if (options?.accountId) {
      clauses.push("account_id = ?")
      params.push(options.accountId)
    }
    if (options?.type) {
      clauses.push("type = ?")
      params.push(options.type)
    }
    if (options?.search?.trim()) {
      const like = `%${options.search.trim()}%`
      clauses.push("(reason LIKE ? OR category LIKE ? OR merchant_or_party LIKE ?)")
      params.push(like, like, like)
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : ""
    const limit = Math.min(Math.max(options?.limit ?? 200, 1), 1000)
    const sql = `SELECT * FROM transactions ${where} ORDER BY occurred_at DESC, created_at DESC LIMIT ${limit}`
    return this.runQueryInternal(sql, params, limit).rows as unknown as TransactionRow[]
  }

  listAuditLogs(limit = 100): AuditLogRow[] {
    const safeLimit = Math.min(Math.max(limit, 1), 500)
    const res = this.runQueryInternal(
      `SELECT * FROM audit_log ORDER BY id DESC LIMIT ${safeLimit}`,
      [],
      safeLimit
    )
    return res.rows as unknown as AuditLogRow[]
  }

  getBalancesByCurrency(): Array<{ currency: string; total: number; accountCount: number }> {
    const accounts = this.listAccounts(false)
    const grouped = new Map<string, { total: Decimal; count: number }>()
    for (const acc of accounts) {
      const existing = grouped.get(acc.currency) ?? { total: new Decimal(0), count: 0 }
      existing.total = existing.total.plus(new Decimal(acc.balance))
      existing.count += 1
      grouped.set(acc.currency, existing)
    }
    return Array.from(grouped.entries()).map(([currency, val]) => ({
      currency,
      total: roundMoney(val.total, 2),
      accountCount: val.count,
    }))
  }

  async createAccount(input: CreateAccountInput): Promise<{
    account: AccountRow
    openingTransaction: TransactionRow | null
    batchId: string
    snapshotId: string
  }> {
    const db = this.requireDb()
    const name = (input.name ?? "").trim()
    if (!name) throw new Error("Account name is required")
    const currency = normalizeCurrencyCode(input.currency ?? "")
    if (!/^[A-Z]{3,5}$/.test(currency)) {
      throw new Error(
        `Valid currency code is required (e.g. MAD, USD, EUR). Received: "${input.currency ?? ""}"`
      )
    }
    const reason = validateReason(input.reason)
    const initialBalance = roundMoney(input.initial_balance ?? 0, 2)
    const now = new Date().toISOString()
    const accountId = input.id?.trim() || slugifyId("acc", name)
    const batchId = makeId("batch")
    const actor = input.actor ?? "ai"
    const toolName = input.toolName ?? "create_account"
    const summary = `Created account "${name}" (${currency}) with balance ${initialBalance.toFixed(2)}`
    const snapshotId = await this.capturePreWriteSnapshot(batchId, summary)

    const executedStatements: string[] = []
    let openingTx: TransactionRow | null = null

    db.run("BEGIN TRANSACTION;")
    try {
      db.run(
        `INSERT INTO accounts (id, name, institution, account_type, currency, balance, is_archived, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        [
          accountId,
          name,
          input.institution?.trim() || null,
          input.account_type?.trim() || "checking",
          currency,
          initialBalance,
          input.notes?.trim() || null,
          now,
          now,
        ]
      )
      executedStatements.push(`INSERT INTO accounts (id='${accountId}', name='${name}', currency='${currency}', balance=${initialBalance})`)

      if (initialBalance !== 0) {
        const txId = makeId("tx")
        db.run(
          `INSERT INTO transactions
            (id, account_id, counterparty_account_id, type, amount, balance_after, currency, category, merchant_or_party, reason, occurred_at, created_at, audit_batch_id)
           VALUES (?, ?, NULL, 'opening_balance', ?, ?, ?, 'Opening Balance', ?, ?, ?, ?, ?)`,
          [
            txId,
            accountId,
            initialBalance,
            initialBalance,
            currency,
            input.institution?.trim() || null,
            reason,
            now,
            now,
            batchId,
          ]
        )
        executedStatements.push(`INSERT INTO transactions (id='${txId}', type='opening_balance', amount=${initialBalance})`)
        openingTx = this.runQueryInternal(`SELECT * FROM transactions WHERE id = ?`, [txId])
          .rows[0] as unknown as TransactionRow
      }

      db.run(
        `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
         VALUES (?, ?, ?, 'account_create', ?, ?, ?, ?, ?, ?)`,
        [
          batchId,
          actor,
          toolName,
          summary,
          reason,
          executedStatements.join(";\n"),
          JSON.stringify(initialBalance !== 0 ? ["accounts", "transactions"] : ["accounts"]),
          snapshotId,
          now,
        ]
      )

      db.run("COMMIT;")
    } catch (err) {
      db.run("ROLLBACK;")
      throw err
    }

    await this.persist()
    const account = this.getAccountById(accountId)!
    return { account, openingTransaction: openingTx, batchId, snapshotId }
  }

  async recordTransaction(input: RecordTransactionInput): Promise<{
    transaction: TransactionRow
    account: AccountRow
    balanceBefore: number
    balanceAfter: number
    delta: number
    batchId: string
    snapshotId: string
  }> {
    const db = this.requireDb()
    const account = this.getAccountById(input.account_id)
    if (!account) {
      throw new Error(`Account "${input.account_id}" not found. Inspect accounts before writing.`)
    }
    if (!Number.isFinite(input.amount) || input.amount === 0) {
      throw new Error("Transaction amount must be a non-zero finite number.")
    }

    if (input.type === "reconciliation_adjustment" && input.user_confirmed_unexplained !== true) {
      throw new Error(
        "STRICT ACCOUNTANT RULE VIOLATION: reconciliation_adjustment requires user_confirmed_unexplained=true AFTER questioning the user and receiving explicit confirmation."
      )
    }

    const reason = validateReason(input.reason)

    // Normalize signed delta cleanly by transaction type
    let signedDelta: number
    if (input.type === "expense") {
      signedDelta = -Math.abs(roundMoney(input.amount, 2))
    } else if (input.type === "income") {
      signedDelta = Math.abs(roundMoney(input.amount, 2))
    } else {
      // opening_balance or reconciliation_adjustment keeps explicit sign
      signedDelta = roundMoney(input.amount, 2)
    }

    const balanceBefore = roundMoney(account.balance, 2)
    const balanceAfter = exactAdd(balanceBefore, signedDelta, 2)
    const now = new Date().toISOString()
    const occurredAt = input.occurred_at?.trim() || now
    const txId = makeId("tx")
    const batchId = makeId("batch")
    const actor = input.actor ?? "ai"
    const toolName = input.toolName ?? "record_transaction"
    const signStr = signedDelta >= 0 ? `+${signedDelta.toFixed(2)}` : signedDelta.toFixed(2)
    const summary = `${input.type.replace(/_/g, " ")} ${signStr} ${account.currency} on "${account.name}" (${balanceBefore.toFixed(2)} -> ${balanceAfter.toFixed(2)})`
    const snapshotId = await this.capturePreWriteSnapshot(batchId, summary)

    const sqlTrace = [
      `INSERT INTO transactions (id='${txId}', account_id='${account.id}', type='${input.type}', amount=${signedDelta}, balance_after=${balanceAfter})`,
      `UPDATE accounts SET balance=${balanceAfter} WHERE id='${account.id}'`,
    ].join(";\n")

    db.run("BEGIN TRANSACTION;")
    try {
      db.run(
        `INSERT INTO transactions
          (id, account_id, counterparty_account_id, type, amount, balance_after, currency, category, merchant_or_party, reason, occurred_at, created_at, audit_batch_id)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          txId,
          account.id,
          input.type,
          signedDelta,
          balanceAfter,
          account.currency,
          input.category?.trim() || (input.type === "reconciliation_adjustment" ? "Reconciliation" : null),
          input.merchant_or_party?.trim() || null,
          reason,
          occurredAt,
          now,
          batchId,
        ]
      )

      db.run(`UPDATE accounts SET balance = ?, updated_at = ? WHERE id = ?`, [
        balanceAfter,
        now,
        account.id,
      ])

      db.run(
        `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          batchId,
          actor,
          toolName,
          input.type === "reconciliation_adjustment" ? "reconciliation" : "transaction_record",
          summary,
          reason,
          sqlTrace,
          JSON.stringify(["transactions", "accounts"]),
          snapshotId,
          now,
        ]
      )

      db.run("COMMIT;")
    } catch (err) {
      db.run("ROLLBACK;")
      throw err
    }

    await this.persist()
    const updatedAccount = this.getAccountById(account.id)!
    const transaction = this.runQueryInternal(`SELECT * FROM transactions WHERE id = ?`, [txId])
      .rows[0] as unknown as TransactionRow

    return {
      transaction,
      account: updatedAccount,
      balanceBefore,
      balanceAfter,
      delta: signedDelta,
      batchId,
      snapshotId,
    }
  }

  async recordTransfer(input: RecordTransferInput): Promise<{
    fromAccount: AccountRow
    toAccount: AccountRow
    outTransaction: TransactionRow
    inTransaction: TransactionRow
    batchId: string
    snapshotId: string
  }> {
    const db = this.requireDb()
    if (input.from_account_id === input.to_account_id) {
      throw new Error("Source and destination accounts must be different for a transfer.")
    }
    const fromAcc = this.getAccountById(input.from_account_id)
    const toAcc = this.getAccountById(input.to_account_id)
    if (!fromAcc) throw new Error(`Source account "${input.from_account_id}" not found.`)
    if (!toAcc) throw new Error(`Destination account "${input.to_account_id}" not found.`)

    const outMag = Math.abs(roundMoney(input.amount, 2))
    if (!Number.isFinite(outMag) || outMag <= 0) {
      throw new Error("Transfer amount must be positive.")
    }

    if (fromAcc.currency !== toAcc.currency && (typeof input.destination_amount !== "number" || input.destination_amount <= 0)) {
      throw new Error(
        `Cross-currency transfer (${fromAcc.currency} -> ${toAcc.currency}) requires explicit positive destination_amount.`
      )
    }

    const inMag =
      fromAcc.currency === toAcc.currency
        ? outMag
        : Math.abs(roundMoney(input.destination_amount!, 2))

    const reason = validateReason(input.reason)
    const fromAfter = exactAdd(fromAcc.balance, -outMag, 2)
    const toAfter = exactAdd(toAcc.balance, inMag, 2)
    const now = new Date().toISOString()
    const occurredAt = input.occurred_at?.trim() || now
    const outTxId = makeId("tx")
    const inTxId = makeId("tx")
    const batchId = makeId("batch")
    const actor = input.actor ?? "ai"
    const toolName = input.toolName ?? "record_transfer"
    const summary = `Transfer ${outMag.toFixed(2)} ${fromAcc.currency} from "${fromAcc.name}" to "${toAcc.name}" (${inMag.toFixed(2)} ${toAcc.currency})`
    const snapshotId = await this.capturePreWriteSnapshot(batchId, summary)

    const sqlTrace = [
      `INSERT INTO transactions (id='${outTxId}', account_id='${fromAcc.id}', type='transfer_out', amount=${-outMag}, balance_after=${fromAfter})`,
      `INSERT INTO transactions (id='${inTxId}', account_id='${toAcc.id}', type='transfer_in', amount=${inMag}, balance_after=${toAfter})`,
      `UPDATE accounts SET balance=${fromAfter} WHERE id='${fromAcc.id}'`,
      `UPDATE accounts SET balance=${toAfter} WHERE id='${toAcc.id}'`,
    ].join(";\n")

    db.run("BEGIN TRANSACTION;")
    try {
      db.run(
        `INSERT INTO transactions
          (id, account_id, counterparty_account_id, type, amount, balance_after, currency, category, merchant_or_party, reason, occurred_at, created_at, audit_batch_id)
         VALUES (?, ?, ?, 'transfer_out', ?, ?, ?, 'Transfer', ?, ?, ?, ?, ?)`,
        [
          outTxId,
          fromAcc.id,
          toAcc.id,
          -outMag,
          fromAfter,
          fromAcc.currency,
          toAcc.name,
          reason,
          occurredAt,
          now,
          batchId,
        ]
      )

      db.run(
        `INSERT INTO transactions
          (id, account_id, counterparty_account_id, type, amount, balance_after, currency, category, merchant_or_party, reason, occurred_at, created_at, audit_batch_id)
         VALUES (?, ?, ?, 'transfer_in', ?, ?, ?, 'Transfer', ?, ?, ?, ?, ?)`,
        [
          inTxId,
          toAcc.id,
          fromAcc.id,
          inMag,
          toAfter,
          toAcc.currency,
          fromAcc.name,
          reason,
          occurredAt,
          now,
          batchId,
        ]
      )

      db.run(`UPDATE accounts SET balance = ?, updated_at = ? WHERE id = ?`, [
        fromAfter,
        now,
        fromAcc.id,
      ])
      db.run(`UPDATE accounts SET balance = ?, updated_at = ? WHERE id = ?`, [
        toAfter,
        now,
        toAcc.id,
      ])

      db.run(
        `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
         VALUES (?, ?, ?, 'transfer', ?, ?, ?, ?, ?, ?)`,
        [
          batchId,
          actor,
          toolName,
          summary,
          reason,
          sqlTrace,
          JSON.stringify(["transactions", "accounts"]),
          snapshotId,
          now,
        ]
      )

      db.run("COMMIT;")
    } catch (err) {
      db.run("ROLLBACK;")
      throw err
    }

    await this.persist()
    return {
      fromAccount: this.getAccountById(fromAcc.id)!,
      toAccount: this.getAccountById(toAcc.id)!,
      outTransaction: this.runQueryInternal(`SELECT * FROM transactions WHERE id = ?`, [outTxId])
        .rows[0] as unknown as TransactionRow,
      inTransaction: this.runQueryInternal(`SELECT * FROM transactions WHERE id = ?`, [inTxId])
        .rows[0] as unknown as TransactionRow,
      batchId,
      snapshotId,
    }
  }

  async deleteTransaction(
    txId: string,
    actor: "ai" | "user" = "user"
  ): Promise<{ deleted: TransactionRow; updatedAccount: AccountRow | null; snapshotId: string }> {
    const db = this.requireDb()
    const tx = this.runQueryInternal(`SELECT * FROM transactions WHERE id = ? LIMIT 1`, [txId])
      .rows[0] as unknown as TransactionRow | undefined
    if (!tx) {
      throw new Error(`Transaction "${txId}" not found.`)
    }
    const acc = this.getAccountById(tx.account_id)
    const batchId = makeId("batch")
    const summary = `Deleted transaction ${tx.id} (${tx.amount.toFixed(2)} ${tx.currency})`
    const reason = `Deleted transaction "${tx.reason}" (${tx.amount.toFixed(2)} ${tx.currency}) and reconciled account balance.`
    const snapshotId = await this.capturePreWriteSnapshot(batchId, summary)
    const now = new Date().toISOString()

    db.run("BEGIN TRANSACTION;")
    try {
      db.run(`DELETE FROM transactions WHERE id = ?`, [tx.id])
      let nextBal: number | null = null
      if (acc) {
        nextBal = exactAdd(acc.balance, -tx.amount, 2)
        db.run(`UPDATE accounts SET balance = ?, updated_at = ? WHERE id = ?`, [
          nextBal,
          now,
          acc.id,
        ])
      }
      db.run(
        `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
         VALUES (?, ?, 'delete_transaction', 'transaction_delete', ?, ?, ?, ?, ?, ?)`,
        [
          batchId,
          actor,
          summary,
          reason,
          `DELETE FROM transactions WHERE id='${tx.id}'${acc && nextBal !== null ? `; UPDATE accounts SET balance=${nextBal} WHERE id='${acc.id}'` : ""}`,
          JSON.stringify(acc ? ["transactions", "accounts"] : ["transactions"]),
          snapshotId,
          now,
        ]
      )
      db.run("COMMIT;")
    } catch (err) {
      db.run("ROLLBACK;")
      throw err
    }

    await this.persist()
    return {
      deleted: tx,
      updatedAccount: acc ? this.getAccountById(acc.id) : null,
      snapshotId,
    }
  }

  async executeWriteSql(input: {
    sql: string
    params?: Array<string | number | null>
    summary: string
    reason: string
    actor?: "ai" | "user"
    toolName?: string
    allowBalanceUpdate?: boolean
  }): Promise<{
    rowsModified: number
    affectedTables: string[]
    batchId: string
    snapshotId: string
  }> {
    const db = this.requireDb()
    const sql = (input.sql ?? "").trim()
    if (!sql) throw new Error("SQL statement cannot be empty.")

    if (hasProtectedAuditMutation(sql)) {
      throw new Error("Modifying or dropping the protected audit_log table is prohibited.")
    }

    if (!input.allowBalanceUpdate && hasDirectAccountBalanceMutation(sql)) {
      throw new Error(
        "Direct UPDATE of accounts.balance via execute_sql_write is blocked to keep transactions and balances reconciled. Use record_transaction or record_transfer instead."
      )
    }

    const reason = validateReason(input.reason)
    const summary = (input.summary ?? "").trim() || "Executed SQL modification"
    const actor = input.actor ?? "ai"
    const toolName = input.toolName ?? "execute_sql_write"
    const batchId = makeId("batch")
    const affectedTables = extractAffectedTables(sql)
    const isDdl = /\b(CREATE|ALTER|DROP)\s+(TABLE|INDEX|VIEW|TRIGGER)\b/i.test(sql)
    const snapshotId = await this.capturePreWriteSnapshot(batchId, summary)
    const now = new Date().toISOString()

    let rowsModified = 0
    db.run("BEGIN TRANSACTION;")
    try {
      if (input.params && input.params.length > 0) {
        db.run(sql, input.params)
      } else {
        db.run(sql)
      }
      rowsModified = db.getRowsModified()

      db.run(
        `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          batchId,
          actor,
          toolName,
          isDdl ? "schema_ddl" : "sql_write",
          summary,
          reason,
          sql,
          JSON.stringify(affectedTables),
          snapshotId,
          now,
        ]
      )
      db.run("COMMIT;")
    } catch (err) {
      try {
        db.run("ROLLBACK;")
      } catch {
        // ignore if SQLite auto-rolled back
      }
      throw err
    }

    await this.persist()
    return { rowsModified, affectedTables, batchId, snapshotId }
  }

  async undoSnapshot(snapshotId: string): Promise<{ restoredSummary: string }> {
    if (!this.SQL) throw new Error("SQLite engine not initialized")
    const snap = await this.persistence.getSnapshot(snapshotId)
    if (!snap) {
      throw new Error("Undo snapshot not found or expired.")
    }
    if (!isValidSqliteHeader(snap.bytes)) {
      throw new Error("Corrupted undo snapshot.")
    }

    const oldDb = this.db
    const restoredDb = new this.SQL.Database(snap.bytes)
    restoredDb.run("PRAGMA foreign_keys = ON;")

    // Record the undo operation inside the restored DB's audit_log so there's a clear paper trail
    const now = new Date().toISOString()
    try {
      restoredDb.run(
        `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
         VALUES (?, 'user', 'undo_snapshot', 'undo', ?, ?, NULL, '[]', NULL, ?)`,
        [
          makeId("undo"),
          `Reverted database state before: ${snap.summary}`,
          `User triggered 1-tap Undo restoring pre-write snapshot (${snapshotId}).`,
          now,
        ]
      )
    } catch {
      // ignore if schema differed
    }

    this.db = restoredDb
    oldDb?.close()
    await this.persist()
    return { restoredSummary: snap.summary }
  }

  exportSqliteBytes(): Uint8Array {
    return this.requireDb().export()
  }

  async importSqliteBytes(bytes: Uint8Array, sourceLabel = "Imported .sqlite file"): Promise<void> {
    if (!this.SQL) throw new Error("SQLite engine not initialized")
    if (!isValidSqliteHeader(bytes)) {
      throw new Error("File is not a valid SQLite 3 database.")
    }

    // Validate database opens cleanly before replacing current DB
    const candidate = new this.SQL.Database(bytes)
    try {
      candidate.run("PRAGMA foreign_keys = ON;")
      candidate.run(INITIAL_SCHEMA_SQL)
      // Quick integrity check
      const check = candidate.exec("PRAGMA quick_check;")
      const status = check[0]?.values?.[0]?.[0]
      if (status !== "ok") {
        throw new Error(`SQLite integrity check failed: ${String(status)}`)
      }
    } catch (err) {
      candidate.close()
      throw err
    }

    // Capture Undo snapshot of current state before swapping
    await this.capturePreWriteSnapshot(makeId("import"), `Before importing ${sourceLabel}`)

    const oldDb = this.db
    this.db = candidate
    oldDb?.close()
    await this.persist()
  }

  async exportFullJsonBackup(): Promise<FullJsonBackup> {
    const settings = loadSettings()
    const chatMessages = await this.persistence.loadChatMessages()
    const schema = this.getSchemaInfo()
    const tables: Record<string, Record<string, unknown>[]> = {}

    for (const tbl of schema) {
      const quoted = `"${tbl.name.replace(/"/g, '""')}"`
      const res = this.runQueryInternal(`SELECT * FROM ${quoted}`, [], 100000)
      tables[tbl.name] = res.rows
    }

    return {
      format: "trace-backup-v1",
      exportedAt: new Date().toISOString(),
      sqliteBase64: bytesToBase64(this.exportSqliteBytes()),
      tables,
      // Explicitly includes ONLY non-secret profile & currency preferences — NEVER apiKey!
      profile: { ...settings.profile },
      defaultCurrency: settings.defaultCurrency,
      chatMessages,
    }
  }

  async importFullJsonBackup(rawJson: string): Promise<{ restoredMessages: number }> {
    let parsed: FullJsonBackup
    try {
      parsed = JSON.parse(rawJson) as FullJsonBackup
    } catch {
      throw new Error("Invalid JSON backup file.")
    }

    if (parsed.format !== "trace-backup-v1" || typeof parsed.sqliteBase64 !== "string") {
      throw new Error("Unrecognized backup format. Expected a Trace JSON backup file.")
    }

    const sqliteBytes = base64ToBytes(parsed.sqliteBase64)
    await this.importSqliteBytes(sqliteBytes, "Trace JSON backup")

    if (parsed.profile || parsed.defaultCurrency !== undefined) {
      updateSettings({
        defaultCurrency: parsed.defaultCurrency ?? null,
        profile: parsed.profile,
      })
    }

    let restoredMessages = 0
    if (Array.isArray(parsed.chatMessages)) {
      await this.persistence.saveChatMessages(parsed.chatMessages)
      restoredMessages = parsed.chatMessages.length
    }

    return { restoredMessages }
  }

  async factoryResetDatabase(): Promise<void> {
    if (!this.SQL) throw new Error("SQLite engine not initialized")
    const oldDb = this.db
    this.db = new this.SQL.Database()
    this.db.run(INITIAL_SCHEMA_SQL)
    oldDb?.close()
    await this.persistence.clearAllSqliteAndSnapshots()
    await this.persist()
  }

  close(): void {
    this.db?.close()
    this.db = null
    this.initPromise = null
  }
}

export const dbEngine = new TraceSqliteEngine()

import initSqlJs, { type Database, type SqlJsStatic } from "sql.js"
import Decimal from "decimal.js"
import { CORE_TABLES, DEBTS_INDEX_SQL, DEBTS_TABLE_SQL, INITIAL_SCHEMA_SQL } from "./schema"
import {
  createDefaultPersistence,
  requestPersistentStorage,
  type PersistenceAdapter,
} from "./persistence"
import {
  appendEncryptedWalOpToTurso,
  clearAllVoiceAudioInTurso,
  deleteVoiceAudioFromTurso,
  executeTursoWriteTransaction,
  fetchTursoRevisionAndStats,
  fetchVoiceAudioFromTurso,
  inspectTursoWalStatus,
  pullEncryptedWalOpsSince,
  pullFullStateFromTurso,
  pullLatestEncryptedCheckpointAndOps,
  pullLegacyV1VaultFromTurso,
  pushChatMessagesToTurso,
  pushFullStateToTurso,
  pushMetaToTurso,
  uploadVoiceAudioToTurso,
  WAL_COMPACTION_THRESHOLD,
  writeEncryptedWalCheckpointToTurso,
  type EncryptedCheckpointBundle,
  type EncryptedWalOp,
  type LegacyV1VaultBundle,
  type SyncedVoicePrefs,
  type TursoConfig,
  type TursoFullState,
  type TursoStatement,
} from "./tursoSync"
import { exactAdd, roundMoney } from "@/lib/calculator"
import { normalizeCurrencyCode } from "@/lib/rtl"
import type {
  AccountRow,
  AccountType,
  AudioBlobRecord,
  AuditLogRow,
  ChatMessage,
  CloudSyncState,
  ColumnInfo,
  DebtDirection,
  DebtRow,
  DebtStatus,
  ForeignKeyInfo,
  FullJsonBackup,
  SqlQueryResult,
  TableSchemaInfo,
  TransactionRow,
  TransactionType,
} from "@/types"
import { isTursoConfigured, isTursoE2eeEnabled, loadSettings, updateSettings } from "@/lib/storage"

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

/** Splits top-level semicolon-separated SQL statements safely while respecting quotes/comments */
function splitTopLevelSql(sql: string): string[] {
  const out: string[] = []
  let buf = ""
  let inSingle = false
  let inDouble = false
  let i = 0

  while (i < sql.length) {
    const ch = sql[i]
    const next = sql[i + 1]

    if (!inSingle && !inDouble && ch === "-" && next === "-") {
      const nl = sql.indexOf("\n", i)
      if (nl === -1) break
      i = nl + 1
      continue
    }
    if (!inSingle && !inDouble && ch === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2)
      if (end === -1) break
      i = end + 2
      continue
    }

    if (ch === "'" && !inDouble) {
      buf += ch
      if (inSingle && next === "'") {
        buf += next
        i += 2
        continue
      }
      inSingle = !inSingle
      i++
      continue
    }

    if (ch === '"' && !inSingle) {
      buf += ch
      if (inDouble && next === '"') {
        buf += next
        i += 2
        continue
      }
      inDouble = !inDouble
      i++
      continue
    }

    if (ch === ";" && !inSingle && !inDouble) {
      const trimmed = buf.trim()
      if (trimmed) out.push(trimmed)
      buf = ""
      i++
      continue
    }

    buf += ch
    i++
  }

  const tail = buf.trim()
  if (tail) out.push(tail)
  return out
}

/**
 * Strips SQL comments and quoted string/identifier contents so read-only safety
 * checks inspect ONLY real SQL keywords and never false-positive on words like
 * "update", "create", or semicolons inside search literals.
 */
function stripSqlLiteralsAndComments(sql: string): string {
  let out = ""
  let i = 0
  while (i < sql.length) {
    const ch = sql[i]
    const next = sql[i + 1]

    if (ch === "-" && next === "-") {
      const nl = sql.indexOf("\n", i)
      if (nl === -1) break
      out += " "
      i = nl + 1
      continue
    }
    if (ch === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2)
      if (end === -1) break
      out += " "
      i = end + 2
      continue
    }
    if (ch === "'" || ch === '"') {
      const quote = ch
      out += " '' "
      i++
      while (i < sql.length) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      continue
    }
    out += ch
    i++
  }
  return out
}

/**
 * Normalizes common non-SQLite read query idioms (ILIKE, NOW(), Postgres ::casts,
 * fenced code blocks) strictly OUTSIDE quoted literals so AI read queries don't
 * stumble on dialect differences.
 */
export function normalizeReadOnlySql(rawSql: string): string {
  let sql = rawSql.trim()
  // Strip accidental markdown fences
  if (sql.startsWith("```")) {
    sql = sql.replace(/^```(?:sql|sqlite)?\s*/i, "").replace(/\s*```$/, "").trim()
  }

  let out = ""
  let buf = ""
  let i = 0

  const flushCodeSegment = () => {
    if (!buf) return
    const normalized = buf
      // Postgres ILIKE -> SQLite LIKE (ASCII case-insensitive by default in SQLite)
      .replace(/\bILIKE\b/gi, "LIKE")
      // MySQL / Postgres NOW() -> SQLite local datetime
      .replace(/\bNOW\s*\(\s*\)/gi, "datetime('now','localtime')")
      // CURRENT_DATE() / CURRENT_TIMESTAMP() with parens -> bare SQLite keywords
      .replace(/\bCURRENT_DATE\s*\(\s*\)/gi, "CURRENT_DATE")
      .replace(/\bCURRENT_TIMESTAMP\s*\(\s*\)/gi, "CURRENT_TIMESTAMP")
      // Postgres ::type casts -> remove cast suffix
      .replace(/::\s*(?:text|varchar|int|integer|bigint|numeric|decimal|real|float|double\s+precision|boolean|date|timestamp)\b/gi, "")
    out += normalized
    buf = ""
  }

  while (i < sql.length) {
    const ch = sql[i]
    const next = sql[i + 1]

    if (ch === "-" && next === "-") {
      flushCodeSegment()
      const nl = sql.indexOf("\n", i)
      if (nl === -1) {
        out += sql.slice(i)
        break
      }
      out += sql.slice(i, nl + 1)
      i = nl + 1
      continue
    }
    if (ch === "/" && next === "*") {
      flushCodeSegment()
      const end = sql.indexOf("*/", i + 2)
      if (end === -1) {
        out += sql.slice(i)
        break
      }
      out += sql.slice(i, end + 2)
      i = end + 2
      continue
    }
    if (ch === "'" || ch === '"') {
      flushCodeSegment()
      const quote = ch
      let lit = ch
      i++
      while (i < sql.length) {
        lit += sql[i]
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            lit += sql[i + 1]
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      out += lit
      continue
    }
    buf += ch
    i++
  }
  flushCodeSegment()
  return out.trim()
}

function isReadOnlySql(sql: string): boolean {
  const cleaned = stripLeadingComments(sql)
  if (!cleaned) return false
  const stripped = stripSqlLiteralsAndComments(cleaned).trim()
  if (!stripped) return false
  const withoutTrailingSemi = stripped.replace(/;\s*$/, "")
  if (withoutTrailingSemi.includes(";")) {
    return false
  }
  const firstWord = withoutTrailingSemi.split(/\s+/)[0]?.toUpperCase() ?? ""
  if (firstWord === "SELECT" || firstWord === "WITH" || firstWord === "EXPLAIN") {
    // Allow SQLite scalar REPLACE(...) while blocking REPLACE INTO and all write DDL/DML
    return !/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|DETACH|VACUUM|REINDEX)\b|\bREPLACE\s+INTO\b/i.test(
      withoutTrailingSemi
    )
  }
  if (firstWord === "PRAGMA") {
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
  return /\b(DROP|ALTER|DELETE\s+FROM|TRUNCATE|UPDATE)\b[\s\S]{0,60}\b(?:audit_log|_trace_meta|_trace_chat_messages|_trace_vault|_trace_vault_checkpoints|_trace_vault_ops|_trace_vault_audio)\b/i.test(
    sql
  )
}

function hasDirectAccountBalanceMutation(sql: string): boolean {
  return /\bUPDATE\b[\s\S]{0,80}\baccounts\b[\s\S]{0,120}\bSET\b[\s\S]{0,120}\bbalance\s*=/i.test(sql)
}

function hasDirectTransactionDeletion(sql: string): boolean {
  return /\bDELETE\s+FROM\s+"?transactions"?\b/i.test(sql)
}

export function validateWriteSqlGuards(sql: string, allowBalanceUpdate = false): string | null {
  const trimmed = (sql ?? "").trim()
  if (!trimmed) return "SQL statement cannot be empty."

  if (hasProtectedAuditMutation(trimmed)) {
    return "Modifying or dropping the protected audit_log table is prohibited."
  }

  if (!allowBalanceUpdate && hasDirectAccountBalanceMutation(trimmed)) {
    return "Direct UPDATE of accounts.balance via execute_sql_write is blocked to keep transactions and balances reconciled. Use record_transaction, record_transfer, or delete_transaction instead."
  }

  if (!allowBalanceUpdate && hasDirectTransactionDeletion(trimmed)) {
    return "Deleting transactions directly via execute_sql_write is blocked to keep account balances reconciled. Use delete_transaction instead."
  }

  return null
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

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

export interface CreateAccountInput {
  id?: string
  name: string
  institution?: string | null
  account_type?: AccountType | string
  currency: string
  initial_balance?: number
  occurred_at?: string
  notes?: string | null
  reason: string
  actor?: "ai" | "user"
  toolName?: string
}

export interface RecordTransactionInput {
  account_id: string
  type: Exclude<TransactionType, "transfer_in" | "transfer_out">
  amount: number
  category?: string | null
  merchant_or_party?: string | null
  reason: string
  occurred_at?: string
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

export interface ManageDebtInput {
  action: "create" | "repayment" | "settle" | "delete"
  debt_id?: string
  person?: string
  direction?: DebtDirection
  amount?: number
  currency?: string
  account_id?: string | null
  occurred_at?: string
  reason: string
  actor?: "ai" | "user"
  toolName?: string
}

export interface CloudSyncStatusInfo {
  enabled: boolean
  encrypted: boolean
  state: CloudSyncState
  readOnlyOffline: boolean
  error: string | null
  lastSyncedAt: string | null
  revision: number | null
}

type ChangeListener = () => void

export class TraceSqliteEngine {
  private SQL: SqlJsStatic | null = null
  private db: Database | null = null
  private persistence: PersistenceAdapter
  private initPromise: Promise<void> | null = null
  private listeners = new Set<ChangeListener>()
  private wasmLocateFile?: (file: string) => string
  private fetchImpl: typeof fetch
  private onlineOverride: boolean | null = null

  private cloudState: CloudSyncState = "local_only"
  private cloudError: string | null = null
  private syncedRevision: number | null = null
  private opsSinceLastCheckpoint = 0
  private syncedChatHashes = new Map<string, string>()
  private cloudOpChain: Promise<unknown> = Promise.resolve()
  private syncInFlight = false

  private enqueueCloudOp<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.cloudOpChain.then(fn, fn)
    this.cloudOpChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async setSyncedSeq(seq: number | null): Promise<void> {
    this.syncedRevision = seq
    await this.persistence.saveSyncedSeq(seq)
  }

  private snapshotChatHashes(messages: ChatMessage[]): void {
    this.syncedChatHashes.clear()
    for (const m of messages) {
      this.syncedChatHashes.set(m.id, JSON.stringify(m))
    }
  }

  constructor(options?: {
    persistence?: PersistenceAdapter
    wasmLocateFile?: (file: string) => string
    fetchImpl?: typeof fetch
  }) {
    this.persistence = options?.persistence ?? createDefaultPersistence()
    this.wasmLocateFile = options?.wasmLocateFile
    this.fetchImpl = options?.fetchImpl ?? ((...args) => fetch(...args))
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

  setOnlineOverride(online: boolean | null): void {
    this.onlineOverride = online
    this.refreshCloudStateForNetwork()
  }

  isOnline(): boolean {
    if (this.onlineOverride !== null) return this.onlineOverride
    if (typeof navigator !== "undefined" && typeof navigator.onLine === "boolean") {
      return navigator.onLine
    }
    return true
  }

  getTursoConfig(): TursoConfig | null {
    const settings = loadSettings()
    if (!isTursoConfigured(settings)) return null
    return {
      url: settings.tursoUrl.trim(),
      authToken: settings.tursoAuthToken.trim(),
    }
  }

  isCloudEnabled(): boolean {
    return this.getTursoConfig() !== null
  }

  isE2eeEnabled(): boolean {
    return isTursoE2eeEnabled(loadSettings())
  }

  private getEncryptionKey(): string {
    return loadSettings().tursoEncryptionKey.trim()
  }

  isReadOnlyOffline(): boolean {
    return this.isCloudEnabled() && !this.isOnline()
  }

  assertWritable(): void {
    if (this.isReadOnlyOffline()) {
      throw new Error(
        "Offline Read-Only Mode: database cannot be modified without an internet connection while Cloud Sync is enabled."
      )
    }
  }

  refreshCloudStateForNetwork(): void {
    if (!this.isCloudEnabled()) {
      this.cloudState = "local_only"
      this.cloudError = null
    } else if (!this.isOnline()) {
      this.cloudState = "offline_readonly"
      this.cloudError = null
    } else if (this.cloudState === "offline_readonly" || this.cloudState === "local_only") {
      this.cloudState = "synced"
    }
    this.emitChange()
  }

  getCloudSyncStatus(): CloudSyncStatusInfo {
    const settings = loadSettings()
    const enabled = isTursoConfigured(settings)
    const encrypted = isTursoE2eeEnabled(settings)
    const readOnlyOffline = enabled && !this.isOnline()
    const state: CloudSyncState = !enabled
      ? "local_only"
      : readOnlyOffline
        ? "offline_readonly"
        : this.cloudState === "local_only"
          ? "synced"
          : this.cloudState

    return {
      enabled,
      encrypted,
      state,
      readOnlyOffline,
      error: this.cloudError,
      lastSyncedAt: settings.tursoLastSyncedAt,
      revision: this.syncedRevision,
    }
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
      this.db.run(INITIAL_SCHEMA_SQL)
      this.syncedRevision = await this.persistence.loadSyncedSeq()
    } else {
      this.db = new this.SQL.Database()
      this.db.run(INITIAL_SCHEMA_SQL)
      await this.persist()
    }

    const existingChat = await this.persistence.loadChatMessages()
    this.snapshotChatHashes(existingChat)

    this.refreshCloudStateForNetwork()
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

  private restoreLocalBytesInMemory(bytes: Uint8Array): void {
    if (!this.SQL) return
    const oldDb = this.db
    const restored = new this.SQL.Database(bytes)
    restored.run("PRAGMA foreign_keys = ON;")
    this.db = restored
    oldDb?.close()
  }

  private async capturePreWriteSnapshot(
    batchId: string,
    summary: string
  ): Promise<{ snapshotId: string; preBytes: Uint8Array }> {
    const db = this.requireDb()
    const snapshotId = makeId("snap")
    const preBytes = db.export()
    await this.persistence.saveSnapshot({
      id: snapshotId,
      batchId,
      summary,
      createdAt: new Date().toISOString(),
      bytes: preBytes,
    })
    return { snapshotId, preBytes }
  }

  private getSyncedVoicePrefs(): SyncedVoicePrefs {
    const vt = loadSettings().voiceTranscription
    return {
      language: vt.language,
      wordTimestamps: vt.wordTimestamps,
      speakerLabels: vt.speakerLabels,
      smartTranscription: vt.smartTranscription,
      customVocabulary: [...vt.customVocabulary],
    }
  }

  private async buildEncryptedCheckpointBundle(
    chatMessagesOverride?: ChatMessage[]
  ): Promise<EncryptedCheckpointBundle> {
    const settings = loadSettings()
    const chatMessages = chatMessagesOverride ?? (await this.persistence.loadChatMessages())
    return {
      format: "trace-e2ee-checkpoint-v2",
      sqliteBase64: bytesToBase64(this.requireDb().export()),
      profile: { ...settings.profile },
      defaultCurrency: settings.defaultCurrency,
      customInstructions: settings.customInstructions,
      systemPromptOverrides: settings.systemPromptOverrides,
      aiMemories: settings.aiMemories,
      tokenUsageTotals: settings.tokenUsageTotals,
      voicePrefs: this.getSyncedVoicePrefs(),
      chatMessages,
    }
  }

  private async applyCheckpointBundle(
    bundle: EncryptedCheckpointBundle | LegacyV1VaultBundle,
    seq: number | null
  ): Promise<void> {
    if (!this.SQL) throw new Error("SQLite engine not initialized")
    const bytes = base64ToBytes(bundle.sqliteBase64)
    if (!isValidSqliteHeader(bytes)) {
      throw new Error("Decrypted vault does not contain a valid SQLite 3 database.")
    }

    const candidate = new this.SQL.Database(bytes)
    try {
      candidate.run("PRAGMA foreign_keys = ON;")
      candidate.run(INITIAL_SCHEMA_SQL)
    } catch (err) {
      candidate.close()
      throw err
    }

    const oldDb = this.db
    this.db = candidate
    oldDb?.close()

    const chatList = Array.isArray(bundle.chatMessages) ? bundle.chatMessages : []
    await this.persistence.saveSqliteBytes(this.db.export())
    await this.persistence.saveChatMessages(chatList)
    this.snapshotChatHashes(chatList)

    const currentSettings = loadSettings()
    const checkpointBundle = bundle as EncryptedCheckpointBundle
    updateSettings({
      tursoLastSyncedAt: new Date().toISOString(),
      defaultCurrency: bundle.defaultCurrency ?? null,
      ...(typeof checkpointBundle.customInstructions === "string"
        ? { customInstructions: checkpointBundle.customInstructions }
        : {}),
      ...(checkpointBundle.systemPromptOverrides
        ? { systemPromptOverrides: checkpointBundle.systemPromptOverrides }
        : {}),
      ...(Array.isArray(checkpointBundle.aiMemories)
        ? { aiMemories: checkpointBundle.aiMemories }
        : {}),
      ...(checkpointBundle.tokenUsageTotals
        ? { tokenUsageTotals: checkpointBundle.tokenUsageTotals }
        : {}),
      ...(checkpointBundle.voicePrefs
        ? {
            voiceTranscription: {
              ...currentSettings.voiceTranscription,
              ...checkpointBundle.voicePrefs,
              apiKey: currentSettings.voiceTranscription.apiKey,
            },
          }
        : {}),
      profile: bundle.profile
        ? { ...currentSettings.profile, ...bundle.profile }
        : currentSettings.profile,
    })

    if (seq !== null) {
      await this.setSyncedSeq(seq)
    }
    this.opsSinceLastCheckpoint = 0
    this.cloudState = "synced"
    this.cloudError = null
    this.emitChange()
  }

  private async replayEncryptedWalOpsLocally(
    ops: Array<{ seq: number; op: EncryptedWalOp }>
  ): Promise<void> {
    if (ops.length === 0) return
    const db = this.requireDb()
    let chatMessages = await this.persistence.loadChatMessages()
    let chatMutated = false
    let dbMutated = false
    let lastSeq = this.syncedRevision ?? 0

    for (const entry of ops) {
      const { seq, op } = entry
      if (op.kind === "sql_tx") {
        db.run("BEGIN TRANSACTION;")
        try {
          for (const stmt of op.statements) {
            if (stmt.args && stmt.args.length > 0) {
              db.run(stmt.sql, stmt.args)
            } else {
              db.run(stmt.sql)
            }
          }
          db.run("COMMIT;")
          dbMutated = true
        } catch (err) {
          try {
            db.run("ROLLBACK;")
          } catch {
            // ignore
          }
          throw err
        }
      } else if (op.kind === "meta_update") {
        const currentSettings = loadSettings()
        updateSettings({
          defaultCurrency: op.defaultCurrency ?? null,
          ...(typeof op.customInstructions === "string"
            ? { customInstructions: op.customInstructions }
            : {}),
          ...(op.systemPromptOverrides
            ? { systemPromptOverrides: op.systemPromptOverrides }
            : {}),
          ...(Array.isArray(op.aiMemories) ? { aiMemories: op.aiMemories } : {}),
          ...(op.tokenUsageTotals ? { tokenUsageTotals: op.tokenUsageTotals } : {}),
          ...(op.voicePrefs
            ? {
                voiceTranscription: {
                  ...currentSettings.voiceTranscription,
                  ...op.voicePrefs,
                  apiKey: currentSettings.voiceTranscription.apiKey,
                },
              }
            : {}),
          profile: { ...currentSettings.profile, ...op.profile },
        })
      } else if (op.kind === "chat_clear") {
        chatMessages = []
        chatMutated = true
      } else if (op.kind === "chat_upsert") {
        const byId = new Map<string, ChatMessage>(chatMessages.map((m) => [m.id, m]))
        if (Array.isArray(op.deletedIds)) {
          for (const id of op.deletedIds) {
            byId.delete(id)
          }
        }
        for (const incoming of op.messages) {
          byId.set(incoming.id, incoming)
        }
        chatMessages = Array.from(byId.values()).sort((a, b) =>
          a.createdAt.localeCompare(b.createdAt)
        )
        chatMutated = true
      }
      lastSeq = seq
    }

    if (dbMutated) {
      await this.persistence.saveSqliteBytes(db.export())
    }
    if (chatMutated) {
      await this.persistence.saveChatMessages(chatMessages)
      this.snapshotChatHashes(chatMessages)
    }

    await this.setSyncedSeq(lastSeq)
    this.opsSinceLastCheckpoint += ops.length
    updateSettings({ tursoLastSyncedAt: new Date().toISOString() })
    this.cloudState = "synced"
    this.cloudError = null
    this.emitChange()
  }

  /**
   * Appends ONE tiny AES-256-GCM encrypted delta op to `_trace_vault_ops` (zero full-DB re-upload!).
   * Automatically compacts into a rolling checkpoint every WAL_COMPACTION_THRESHOLD ops.
   */
  private async appendEncryptedWalOpOrBootstrap(
    config: TursoConfig,
    op: EncryptedWalOp,
    chatMessagesOverride?: ChatMessage[]
  ): Promise<number> {
    const key = this.getEncryptionKey()
    if (this.syncedRevision === null) {
      const bundle = await this.buildEncryptedCheckpointBundle(chatMessagesOverride)
      const { nextSeq } = await writeEncryptedWalCheckpointToTurso(
        config,
        bundle,
        key,
        { expectedHeadSeq: null, scrubLegacyTables: true },
        this.fetchImpl
      )
      this.opsSinceLastCheckpoint = 0
      return nextSeq
    }

    const { nextSeq } = await appendEncryptedWalOpToTurso(
      config,
      op,
      this.syncedRevision,
      key,
      this.fetchImpl
    )
    this.opsSinceLastCheckpoint += 1

    if (this.opsSinceLastCheckpoint >= WAL_COMPACTION_THRESHOLD) {
      try {
        const bundle = await this.buildEncryptedCheckpointBundle(chatMessagesOverride)
        const compacted = await writeEncryptedWalCheckpointToTurso(
          config,
          bundle,
          key,
          { expectedHeadSeq: nextSeq, scrubLegacyTables: false },
          this.fetchImpl
        )
        this.opsSinceLastCheckpoint = 0
        return compacted.nextSeq
      } catch {
        // Compaction is best-effort optimization; the op itself is already durably committed
      }
    }

    return nextSeq
  }

  /**
   * Commits incremental SQLite statements to Turso when Cloud Sync is enabled.
   * - In E2EE mode: appends ONE tiny AES-256-GCM encrypted delta op to `_trace_vault_ops`
   *   (zero full-DB re-upload, atomic SQLite sequence lock).
   * - In standard mode: runs incremental SQL transaction directly on Turso.
   * If cloud write fails, immediately restores local SQLite from `preBytes` so local never diverges.
   */
  private async commitIncrementalToCloudOrRollback(
    statements: TursoStatement[],
    preBytes: Uint8Array
  ): Promise<void> {
    const config = this.getTursoConfig()
    if (!config) return

    return this.enqueueCloudOp(async () => {
      this.cloudState = "syncing"
      this.cloudError = null
      this.emitChange()

      try {
        if (this.isE2eeEnabled()) {
          const nextSeq = await this.appendEncryptedWalOpOrBootstrap(config, {
            format: "trace-e2ee-op-v2",
            kind: "sql_tx",
            statements,
          })
          await this.setSyncedSeq(nextSeq)
        } else {
          const { nextRevision } = await executeTursoWriteTransaction(
            config,
            statements,
            this.fetchImpl
          )
          await this.setSyncedSeq(nextRevision)
        }
        this.cloudState = "synced"
        this.cloudError = null
        updateSettings({ tursoLastSyncedAt: new Date().toISOString() })
      } catch (err) {
        this.restoreLocalBytesInMemory(preBytes)
        this.cloudState = this.isOnline() ? "error" : "offline_readonly"
        const message = err instanceof Error ? err.message : "Cloud sync failed."
        this.cloudError = message
        this.emitChange()
        throw new Error(
          `Cloud sync failed — no changes were saved locally or remotely. (${message})`
        )
      }
    })
  }

  private buildLocalFullSnapshotPayload(chatMessages: ChatMessage[]): {
    tables: Array<{
      name: string
      sql: string
      columns: string[]
      rows: Record<string, unknown>[]
    }>
    indexes: string[]
    profile: ReturnType<typeof loadSettings>["profile"]
    defaultCurrency: string | null
    chatMessages: ChatMessage[]
  } {
    const settings = loadSettings()
    const schema = this.getSchemaInfo()
    const tables = schema.map((tbl) => {
      const res = this.runQueryInternal(`SELECT * FROM ${quoteIdent(tbl.name)}`, [], 100000)
      return {
        name: tbl.name,
        sql: tbl.sql,
        columns: tbl.columns.map((c) => c.name),
        rows: res.rows,
      }
    })

    const idxRes = this.runQueryInternal(
      `SELECT sql FROM sqlite_master
       WHERE type = 'index' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND tbl_name NOT LIKE '_trace_%'`
    )
    const indexes = idxRes.rows.map((r) => String(r.sql ?? "").trim()).filter(Boolean)

    return {
      tables,
      indexes,
      profile: { ...settings.profile },
      defaultCurrency: settings.defaultCurrency,
      chatMessages,
    }
  }

  private async pushFullStateToCloudOrRollback(preBytes: Uint8Array): Promise<void> {
    const config = this.getTursoConfig()
    if (!config) return

    return this.enqueueCloudOp(async () => {
      this.cloudState = "syncing"
      this.cloudError = null
      this.emitChange()

      try {
        if (this.isE2eeEnabled()) {
          const bundle = await this.buildEncryptedCheckpointBundle()
          const { nextSeq } = await writeEncryptedWalCheckpointToTurso(
            config,
            bundle,
            this.getEncryptionKey(),
            { expectedHeadSeq: this.syncedRevision, scrubLegacyTables: true },
            this.fetchImpl
          )
          this.opsSinceLastCheckpoint = 0
          await this.setSyncedSeq(nextSeq)
        } else {
          const chatMessages = await this.persistence.loadChatMessages()
          const payload = this.buildLocalFullSnapshotPayload(chatMessages)
          const { nextRevision } = await pushFullStateToTurso(config, payload, this.fetchImpl)
          await this.setSyncedSeq(nextRevision)
        }
        this.cloudState = "synced"
        this.cloudError = null
        updateSettings({ tursoLastSyncedAt: new Date().toISOString() })
      } catch (err) {
        this.restoreLocalBytesInMemory(preBytes)
        this.cloudState = this.isOnline() ? "error" : "offline_readonly"
        const message = err instanceof Error ? err.message : "Cloud full sync failed."
        this.cloudError = message
        this.emitChange()
        throw new Error(`Cloud sync failed — local state was restored. (${message})`)
      }
    })
  }

  private async applyPulledTursoState(state: TursoFullState): Promise<void> {
    if (!this.SQL) throw new Error("SQLite engine not initialized")
    const freshDb = new this.SQL.Database()
    try {
      freshDb.run("PRAGMA foreign_keys = OFF;")
      freshDb.run("BEGIN TRANSACTION;")
      for (const tbl of state.tables) {
        freshDb.run(tbl.sql)
        if (tbl.rows.length > 0 && tbl.columns.length > 0) {
          const colList = tbl.columns.map(quoteIdent).join(", ")
          const placeholders = tbl.columns.map(() => "?").join(", ")
          const insertSql = `INSERT INTO ${quoteIdent(tbl.name)} (${colList}) VALUES (${placeholders})`
          for (const row of tbl.rows) {
            const vals = tbl.columns.map((c) => {
              const v = row[c]
              if (v === null || v === undefined) return null
              if (typeof v === "number" || typeof v === "string") return v
              return String(v)
            })
            freshDb.run(insertSql, vals)
          }
        }
      }
      for (const idxSql of state.indexes) {
        freshDb.run(idxSql)
      }
      freshDb.run("COMMIT;")
      freshDb.run("PRAGMA foreign_keys = ON;")
      freshDb.run(INITIAL_SCHEMA_SQL)
    } catch (err) {
      freshDb.close()
      throw err
    }

    const oldDb = this.db
    this.db = freshDb
    oldDb?.close()

    await this.persistence.saveSqliteBytes(this.db.export())
    await this.persistence.saveChatMessages(state.chatMessages)
    this.snapshotChatHashes(state.chatMessages)

    const currentSettings = loadSettings()
    updateSettings({
      tursoLastSyncedAt: new Date().toISOString(),
      ...(state.hasDefaultCurrencyMeta ? { defaultCurrency: state.defaultCurrency } : {}),
      ...(state.profile ? { profile: { ...currentSettings.profile, ...state.profile } } : {}),
    })

    await this.setSyncedSeq(state.revision)
    this.cloudState = "synced"
    this.cloudError = null
    this.emitChange()
  }

  /**
   * Smart Cloud Sync:
   * - E2EE v2 WAL Mode:
   *   - Auto-migrates plaintext or v1 `_trace_vault` into `_trace_vault_checkpoints` + `_trace_vault_ops` and scrubs legacy tables.
   *   - If local device already has the latest checkpoint (`syncedSeq >= latestCheckpointSeq`), downloads ONLY missing tiny encrypted ops (`WHERE seq > syncedSeq`).
   *   - If brand-new device or behind a compaction checkpoint, downloads latest checkpoint + trailing ops.
   */
  async syncWithCloud(
    mode: "auto" | "pull" | "push" = "auto",
    options?: { silent?: boolean }
  ): Promise<{
    action: "local_only" | "offline_readonly" | "up_to_date" | "pulled" | "pushed"
    revision: number | null
    encrypted?: boolean
    incrementalOpsReplayed?: number
    scrubbedTables?: string[]
  }> {
    const silent = Boolean(options?.silent)
    const config = this.getTursoConfig()
    if (!config) {
      if (this.cloudState !== "local_only") {
        this.cloudState = "local_only"
        this.cloudError = null
        this.emitChange()
      }
      return { action: "local_only", revision: null }
    }

    if (!this.isOnline()) {
      if (this.cloudState !== "offline_readonly") {
        this.cloudState = "offline_readonly"
        this.cloudError = null
        this.emitChange()
      }
      return { action: "offline_readonly", revision: this.syncedRevision }
    }

    if (this.syncInFlight && silent) {
      return { action: "up_to_date", revision: this.syncedRevision }
    }

    this.syncInFlight = true
    const prevState = this.cloudState
    if (!silent) {
      this.cloudState = "syncing"
      this.cloudError = null
      this.emitChange()
    }

    try {
      const walStatus = await inspectTursoWalStatus(config, this.fetchImpl)
      const e2ee = this.isE2eeEnabled()

      // Guard: never overwrite an encrypted cloud vault from a device without the key!
      if ((walStatus.hasWal || walStatus.hasLegacyV1Vault) && !e2ee) {
        throw new Error(
          "This Turso database contains an End-to-End Encrypted vault. Enter your Secret Encryption Key in Settings to unlock and sync."
        )
      }

      if (e2ee) {
        const key = this.getEncryptionKey()

        if (mode === "push") {
          const bundle = await this.buildEncryptedCheckpointBundle()
          const { nextSeq, scrubbedTables } = await writeEncryptedWalCheckpointToTurso(
            config,
            bundle,
            key,
            { expectedHeadSeq: null, scrubLegacyTables: true },
            this.fetchImpl
          )
          this.opsSinceLastCheckpoint = 0
          await this.setSyncedSeq(nextSeq)
          this.cloudState = "synced"
          this.cloudError = null
          updateSettings({ tursoLastSyncedAt: new Date().toISOString() })
          this.emitChange()
          return { action: "pushed", revision: nextSeq, encrypted: true, scrubbedTables }
        }

        if (mode === "pull") {
          if (!walStatus.hasWal) {
            if (walStatus.hasLegacyV1Vault) {
              const v1 = await pullLegacyV1VaultFromTurso(config, key, this.fetchImpl)
              await this.applyCheckpointBundle(v1, null)
              const bundle = await this.buildEncryptedCheckpointBundle()
              const { nextSeq, scrubbedTables } = await writeEncryptedWalCheckpointToTurso(
                config,
                bundle,
                key,
                { expectedHeadSeq: null, scrubLegacyTables: true },
                this.fetchImpl
              )
              await this.setSyncedSeq(nextSeq)
              return { action: "pulled", revision: nextSeq, encrypted: true, scrubbedTables }
            }
            throw new Error("No encrypted vault exists on Turso yet. Push your local ledger first.")
          }
          const pulled = await pullLatestEncryptedCheckpointAndOps(config, key, this.fetchImpl)
          await this.applyCheckpointBundle(pulled.checkpoint, pulled.checkpointSeq)
          await this.replayEncryptedWalOpsLocally(pulled.trailingOps)
          this.opsSinceLastCheckpoint = pulled.trailingOps.length
          return {
            action: "pulled",
            revision: pulled.headSeq,
            encrypted: true,
            incrementalOpsReplayed: pulled.trailingOps.length,
          }
        }

        // E2EE mode === "auto"
        if (!walStatus.hasWal) {
          const chatMessages = await this.persistence.loadChatMessages()
          const localHasData =
            this.listAccounts(true).length > 0 ||
            this.getSchemaInfo().filter((t) => !t.isCore).length > 0 ||
            chatMessages.length > 0

          // Seamless migration from legacy v1 `_trace_vault` or legacy plaintext tables!
          if (!localHasData && walStatus.hasLegacyV1Vault) {
            const v1 = await pullLegacyV1VaultFromTurso(config, key, this.fetchImpl)
            await this.applyCheckpointBundle(v1, null)
          } else if (!localHasData && walStatus.legacyTables.length > 0) {
            const legacy = await pullFullStateFromTurso(config, this.fetchImpl)
            await this.applyPulledTursoState(legacy)
          }

          const bundle = await this.buildEncryptedCheckpointBundle()
          const { nextSeq, scrubbedTables } = await writeEncryptedWalCheckpointToTurso(
            config,
            bundle,
            key,
            { expectedHeadSeq: null, scrubLegacyTables: true },
            this.fetchImpl
          )
          this.opsSinceLastCheckpoint = 0
          await this.setSyncedSeq(nextSeq)
          this.cloudState = "synced"
          this.cloudError = null
          updateSettings({ tursoLastSyncedAt: new Date().toISOString() })
          this.emitChange()
          return { action: "pushed", revision: nextSeq, encrypted: true, scrubbedTables }
        }

        // Fast-path 1: Already at exact headSeq -> ZERO download!
        if (this.syncedRevision !== null && this.syncedRevision === walStatus.headSeq) {
          this.opsSinceLastCheckpoint = walStatus.opsSinceCheckpoint
          this.cloudState = "synced"
          this.cloudError = null
          if (!silent || prevState !== "synced") {
            updateSettings({ tursoLastSyncedAt: new Date().toISOString() })
            this.emitChange()
          }
          return {
            action: "up_to_date",
            revision: walStatus.headSeq,
            encrypted: true,
            incrementalOpsReplayed: 0,
          }
        }

        // Fast-path 2: Incremental WAL replay (ONLY missing encrypted ops, ZERO checkpoint download!)
        if (
          this.syncedRevision !== null &&
          this.syncedRevision >= walStatus.latestCheckpointSeq &&
          this.syncedRevision < walStatus.headSeq
        ) {
          const ops = await pullEncryptedWalOpsSince(
            config,
            this.syncedRevision,
            key,
            this.fetchImpl
          )
          await this.replayEncryptedWalOpsLocally(ops)
          this.opsSinceLastCheckpoint = walStatus.opsSinceCheckpoint
          return {
            action: "pulled",
            revision: walStatus.headSeq,
            encrypted: true,
            incrementalOpsReplayed: ops.length,
          }
        }

        // Cold boot / new device / behind compaction checkpoint: download latest checkpoint + trailing ops
        const pulled = await pullLatestEncryptedCheckpointAndOps(config, key, this.fetchImpl)
        await this.applyCheckpointBundle(pulled.checkpoint, pulled.checkpointSeq)
        await this.replayEncryptedWalOpsLocally(pulled.trailingOps)
        this.opsSinceLastCheckpoint = pulled.trailingOps.length
        return {
          action: "pulled",
          revision: pulled.headSeq,
          encrypted: true,
          incrementalOpsReplayed: pulled.trailingOps.length,
        }
      }

      // Standard (non-E2EE) Turso mode
      const chatMessages = await this.persistence.loadChatMessages()

      if (mode === "push") {
        const payload = this.buildLocalFullSnapshotPayload(chatMessages)
        const { nextRevision } = await pushFullStateToTurso(config, payload, this.fetchImpl)
        await this.setSyncedSeq(nextRevision)
        this.cloudState = "synced"
        this.cloudError = null
        updateSettings({ tursoLastSyncedAt: new Date().toISOString() })
        this.emitChange()
        return { action: "pushed", revision: nextRevision, encrypted: false }
      }

      if (mode === "pull") {
        const state = await pullFullStateFromTurso(config, this.fetchImpl)
        await this.applyPulledTursoState(state)
        return { action: "pulled", revision: state.revision, encrypted: false }
      }

      const remoteStats = await fetchTursoRevisionAndStats(config, this.fetchImpl)
      const cloudIsEmpty =
        remoteStats.revision === 0 &&
        remoteStats.accountCount === 0 &&
        remoteStats.transactionCount === 0 &&
        remoteStats.customTableCount === 0 &&
        remoteStats.chatCount === 0

      const localAccounts = this.listAccounts(true).length
      const localCustomTables = this.getSchemaInfo().filter((t) => !t.isCore).length
      const settings = loadSettings()
      const localHasProfileOrCurrency = Boolean(
        settings.defaultCurrency ||
          settings.profile.fullName ||
          settings.profile.gender ||
          settings.profile.dateOfBirth
      )
      const localHasData =
        localAccounts > 0 ||
        localCustomTables > 0 ||
        chatMessages.length > 0 ||
        localHasProfileOrCurrency

      if (cloudIsEmpty && localHasData) {
        const payload = this.buildLocalFullSnapshotPayload(chatMessages)
        const { nextRevision } = await pushFullStateToTurso(config, payload, this.fetchImpl)
        await this.setSyncedSeq(nextRevision)
        this.cloudState = "synced"
        this.cloudError = null
        updateSettings({ tursoLastSyncedAt: new Date().toISOString() })
        this.emitChange()
        return { action: "pushed", revision: nextRevision, encrypted: false }
      }

      if (this.syncedRevision !== null && remoteStats.revision === this.syncedRevision) {
        this.cloudState = "synced"
        this.cloudError = null
        if (!silent || prevState !== "synced") {
          updateSettings({ tursoLastSyncedAt: new Date().toISOString() })
          this.emitChange()
        }
        return { action: "up_to_date", revision: remoteStats.revision, encrypted: false }
      }

      const state = await pullFullStateFromTurso(config, this.fetchImpl)
      await this.applyPulledTursoState(state)
      return { action: "pulled", revision: state.revision, encrypted: false }
    } catch (err) {
      this.cloudState = this.isOnline() ? "error" : "offline_readonly"
      this.cloudError = err instanceof Error ? err.message : "Cloud sync error."
      this.emitChange()
      throw err
    } finally {
      this.syncInFlight = false
    }
  }

  async syncMetaToCloud(): Promise<void> {
    const config = this.getTursoConfig()
    if (!config) return
    this.assertWritable()
    return this.enqueueCloudOp(async () => {
      const settings = loadSettings()
      if (this.isE2eeEnabled()) {
        const nextSeq = await this.appendEncryptedWalOpOrBootstrap(config, {
          format: "trace-e2ee-op-v2",
          kind: "meta_update",
          profile: { ...settings.profile },
          defaultCurrency: settings.defaultCurrency,
          customInstructions: settings.customInstructions,
          systemPromptOverrides: settings.systemPromptOverrides,
          aiMemories: settings.aiMemories,
          tokenUsageTotals: settings.tokenUsageTotals,
          voicePrefs: this.getSyncedVoicePrefs(),
        })
        await this.setSyncedSeq(nextSeq)
      } else {
        const { nextRevision } = await pushMetaToTurso(
          config,
          settings.profile,
          settings.defaultCurrency,
          this.fetchImpl
        )
        await this.setSyncedSeq(nextRevision)
      }
      this.cloudState = "synced"
      this.cloudError = null
      updateSettings({ tursoLastSyncedAt: new Date().toISOString() })
      this.emitChange()
    })
  }

  /**
   * Saves a recorded voice clip locally in IndexedDB and uploads it on-demand
   * (AES-256-GCM encrypted when E2EE is on) to Turso `_trace_vault_audio`.
   */
  async saveVoiceAudio(record: AudioBlobRecord): Promise<void> {
    await this.persistence.saveAudioBlob(record)
    const config = this.getTursoConfig()
    if (!config || !this.isOnline()) return
    const encryptionKey = loadSettings().tursoEncryptionKey.trim() || undefined
    await uploadVoiceAudioToTurso(
      config,
      {
        id: record.id,
        mimeType: record.mimeType,
        base64Data: bytesToBase64(record.bytes),
        createdAt: record.createdAt,
        encryptionKey,
      },
      this.fetchImpl
    )
  }

  /**
   * Loads a voice clip from local IndexedDB first (0ms), or lazily fetches & decrypts
   * it from Turso `_trace_vault_audio` on demand and caches it locally for future plays.
   */
  async loadVoiceAudio(audioId: string): Promise<AudioBlobRecord | null> {
    const local = await this.persistence.getAudioBlob(audioId)
    if (local) return local

    const config = this.getTursoConfig()
    if (!config || !this.isOnline()) return null
    const encryptionKey = loadSettings().tursoEncryptionKey.trim() || undefined
    const remote = await fetchVoiceAudioFromTurso(config, audioId, encryptionKey, this.fetchImpl)
    if (!remote) return null

    const record: AudioBlobRecord = {
      id: remote.id,
      mimeType: remote.mimeType,
      bytes: base64ToBytes(remote.base64Data),
      createdAt: remote.createdAt,
    }
    await this.persistence.saveAudioBlob(record)
    return record
  }

  async deleteVoiceAudio(ids: string[]): Promise<void> {
    if (ids.length === 0) return
    await this.persistence.deleteAudioBlobs(ids)
    const config = this.getTursoConfig()
    if (!config || !this.isOnline()) return
    await deleteVoiceAudioFromTurso(config, ids, this.fetchImpl)
  }

  async clearAllVoiceAudio(): Promise<void> {
    await this.persistence.clearAudioBlobs()
    const config = this.getTursoConfig()
    if (!config || !this.isOnline()) return
    await clearAllVoiceAudioInTurso(config, this.fetchImpl)
  }

  async syncChatMessagesToCloud(messages: ChatMessage[]): Promise<void> {
    const config = this.getTursoConfig()
    if (!config) return
    if (!this.isOnline()) return
    return this.enqueueCloudOp(async () => {
      try {
        if (this.isE2eeEnabled()) {
          if (messages.length === 0) {
            if (this.syncedChatHashes.size === 0) return
            const nextSeq = await this.appendEncryptedWalOpOrBootstrap(
              config,
              { format: "trace-e2ee-op-v2", kind: "chat_clear" },
              []
            )
            this.syncedChatHashes.clear()
            await this.setSyncedSeq(nextSeq)
          } else {
            // Compute minimal delta: newly added/modified messages + deleted message IDs
            const nextIds = new Set<string>()
            const changed: ChatMessage[] = []
            for (const m of messages) {
              nextIds.add(m.id)
              const serialized = JSON.stringify(m)
              if (this.syncedChatHashes.get(m.id) !== serialized) {
                changed.push(m)
              }
            }
            const deletedIds: string[] = []
            for (const oldId of this.syncedChatHashes.keys()) {
              if (!nextIds.has(oldId)) {
                deletedIds.push(oldId)
              }
            }
            if (changed.length === 0 && deletedIds.length === 0) return

            const nextSeq = await this.appendEncryptedWalOpOrBootstrap(
              config,
              {
                format: "trace-e2ee-op-v2",
                kind: "chat_upsert",
                messages: changed,
                ...(deletedIds.length > 0 ? { deletedIds } : {}),
              },
              messages
            )
            this.snapshotChatHashes(messages)
            await this.setSyncedSeq(nextSeq)
          }
        } else {
          const { nextRevision } = await pushChatMessagesToTurso(config, messages, this.fetchImpl)
          this.snapshotChatHashes(messages)
          await this.setSyncedSeq(nextRevision)
        }
        this.cloudState = "synced"
        this.cloudError = null
        updateSettings({ tursoLastSyncedAt: new Date().toISOString() })
        this.emitChange()
      } catch (err) {
        this.cloudState = this.isOnline() ? "error" : "offline_readonly"
        this.cloudError = err instanceof Error ? err.message : "Failed to sync chat history."
        this.emitChange()
      }
    })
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
    const normalized = normalizeReadOnlySql(sql)
    if (!isReadOnlySql(normalized)) {
      throw new Error(
        "query_sql only permits single read-only SELECT, WITH, PRAGMA, or EXPLAIN queries. Use a write tool for modifications."
      )
    }
    return this.runQueryInternal(normalized, params, maxRows)
  }

  getSchemaInfo(): TableSchemaInfo[] {
    const tablesRes = this.runQueryInternal(
      `SELECT name, sql FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_trace_%'
       ORDER BY CASE name
         WHEN 'accounts' THEN 1
         WHEN 'transactions' THEN 2
         WHEN 'debts' THEN 3
         WHEN 'financial_notes' THEN 4
         WHEN 'audit_log' THEN 99
         ELSE 50
       END, name ASC`
    )

    return tablesRes.rows.map((row) => {
      const name = String(row.name)
      const quoted = quoteIdent(name)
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
    this.assertWritable()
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
    const { snapshotId, preBytes } = await this.capturePreWriteSnapshot(batchId, summary)

    const executedStatements: string[] = []
    const cloudStmts: TursoStatement[] = []
    let openingTx: TransactionRow | null = null

    const insertAccountSql = `INSERT INTO accounts (id, name, institution, account_type, currency, balance, is_archived, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
    const insertAccountArgs: Array<string | number | null> = [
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

    db.run("BEGIN TRANSACTION;")
    try {
      db.run(insertAccountSql, insertAccountArgs)
      cloudStmts.push({ sql: insertAccountSql, args: insertAccountArgs })
      executedStatements.push(
        `INSERT INTO accounts (id='${accountId}', name='${name}', currency='${currency}', balance=${initialBalance})`
      )

      if (initialBalance !== 0) {
        const txId = makeId("tx")
        const occurredAt = input.occurred_at?.trim() || now
        const insertTxSql = `INSERT INTO transactions
            (id, account_id, counterparty_account_id, type, amount, balance_after, currency, category, merchant_or_party, reason, occurred_at, created_at, audit_batch_id)
           VALUES (?, ?, NULL, 'opening_balance', ?, ?, ?, 'Opening Balance', ?, ?, ?, ?, ?)`
        const insertTxArgs: Array<string | number | null> = [
          txId,
          accountId,
          initialBalance,
          initialBalance,
          currency,
          input.institution?.trim() || null,
          reason,
          occurredAt,
          now,
          batchId,
        ]
        db.run(insertTxSql, insertTxArgs)
        cloudStmts.push({ sql: insertTxSql, args: insertTxArgs })
        executedStatements.push(
          `INSERT INTO transactions (id='${txId}', type='opening_balance', amount=${initialBalance})`
        )
        openingTx = this.runQueryInternal(`SELECT * FROM transactions WHERE id = ?`, [txId])
          .rows[0] as unknown as TransactionRow
      }

      const auditSql = `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
         VALUES (?, ?, ?, 'account_create', ?, ?, ?, ?, ?, ?)`
      const auditArgs: Array<string | number | null> = [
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
      db.run(auditSql, auditArgs)
      cloudStmts.push({ sql: auditSql, args: auditArgs })

      db.run("COMMIT;")
    } catch (err) {
      db.run("ROLLBACK;")
      throw err
    }

    await this.commitIncrementalToCloudOrRollback(cloudStmts, preBytes)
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
    this.assertWritable()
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

    let signedDelta: number
    if (input.type === "expense") {
      signedDelta = -Math.abs(roundMoney(input.amount, 2))
    } else if (input.type === "income") {
      signedDelta = Math.abs(roundMoney(input.amount, 2))
    } else {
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
    const { snapshotId, preBytes } = await this.capturePreWriteSnapshot(batchId, summary)

    const sqlTrace = [
      `INSERT INTO transactions (id='${txId}', account_id='${account.id}', type='${input.type}', amount=${signedDelta}, balance_after=${balanceAfter})`,
      `UPDATE accounts SET balance=${balanceAfter} WHERE id='${account.id}'`,
    ].join(";\n")

    const insertTxSql = `INSERT INTO transactions
          (id, account_id, counterparty_account_id, type, amount, balance_after, currency, category, merchant_or_party, reason, occurred_at, created_at, audit_batch_id)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    const insertTxArgs: Array<string | number | null> = [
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
    const updateAccSql = `UPDATE accounts SET balance = ?, updated_at = ? WHERE id = ?`
    const updateAccArgs: Array<string | number | null> = [balanceAfter, now, account.id]
    const auditSql = `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    const auditArgs: Array<string | number | null> = [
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

    db.run("BEGIN TRANSACTION;")
    try {
      db.run(insertTxSql, insertTxArgs)
      db.run(updateAccSql, updateAccArgs)
      db.run(auditSql, auditArgs)
      db.run("COMMIT;")
    } catch (err) {
      db.run("ROLLBACK;")
      throw err
    }

    await this.commitIncrementalToCloudOrRollback(
      [
        { sql: insertTxSql, args: insertTxArgs },
        { sql: updateAccSql, args: updateAccArgs },
        { sql: auditSql, args: auditArgs },
      ],
      preBytes
    )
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
    this.assertWritable()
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

    if (
      fromAcc.currency !== toAcc.currency &&
      (typeof input.destination_amount !== "number" || input.destination_amount <= 0)
    ) {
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
    const { snapshotId, preBytes } = await this.capturePreWriteSnapshot(batchId, summary)

    const sqlTrace = [
      `INSERT INTO transactions (id='${outTxId}', account_id='${fromAcc.id}', type='transfer_out', amount=${-outMag}, balance_after=${fromAfter})`,
      `INSERT INTO transactions (id='${inTxId}', account_id='${toAcc.id}', type='transfer_in', amount=${inMag}, balance_after=${toAfter})`,
      `UPDATE accounts SET balance=${fromAfter} WHERE id='${fromAcc.id}'`,
      `UPDATE accounts SET balance=${toAfter} WHERE id='${toAcc.id}'`,
    ].join(";\n")

    const outSql = `INSERT INTO transactions
          (id, account_id, counterparty_account_id, type, amount, balance_after, currency, category, merchant_or_party, reason, occurred_at, created_at, audit_batch_id)
         VALUES (?, ?, ?, 'transfer_out', ?, ?, ?, 'Transfer', ?, ?, ?, ?, ?)`
    const outArgs: Array<string | number | null> = [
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
    const inSql = `INSERT INTO transactions
          (id, account_id, counterparty_account_id, type, amount, balance_after, currency, category, merchant_or_party, reason, occurred_at, created_at, audit_batch_id)
         VALUES (?, ?, ?, 'transfer_in', ?, ?, ?, 'Transfer', ?, ?, ?, ?, ?)`
    const inArgs: Array<string | number | null> = [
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
    const updSql = `UPDATE accounts SET balance = ?, updated_at = ? WHERE id = ?`
    const updFromArgs: Array<string | number | null> = [fromAfter, now, fromAcc.id]
    const updToArgs: Array<string | number | null> = [toAfter, now, toAcc.id]
    const auditSql = `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
         VALUES (?, ?, ?, 'transfer', ?, ?, ?, ?, ?, ?)`
    const auditArgs: Array<string | number | null> = [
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

    db.run("BEGIN TRANSACTION;")
    try {
      db.run(outSql, outArgs)
      db.run(inSql, inArgs)
      db.run(updSql, updFromArgs)
      db.run(updSql, updToArgs)
      db.run(auditSql, auditArgs)
      db.run("COMMIT;")
    } catch (err) {
      db.run("ROLLBACK;")
      throw err
    }

    await this.commitIncrementalToCloudOrRollback(
      [
        { sql: outSql, args: outArgs },
        { sql: inSql, args: inArgs },
        { sql: updSql, args: updFromArgs },
        { sql: updSql, args: updToArgs },
        { sql: auditSql, args: auditArgs },
      ],
      preBytes
    )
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

  hasDebtsTable(): boolean {
    if (!this.db) return false
    const res = this.runQueryInternal(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'debts' LIMIT 1`
    )
    return res.rows.length > 0
  }

  listDebts(status?: DebtStatus): DebtRow[] {
    if (!this.hasDebtsTable()) return []
    const sql = status
      ? `SELECT * FROM debts WHERE status = ? ORDER BY occurred_at DESC, updated_at DESC`
      : `SELECT * FROM debts ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, occurred_at DESC, updated_at DESC`
    const res = this.runQueryInternal(sql, status ? [status] : [], 500)
    return res.rows as unknown as DebtRow[]
  }

  getDebtById(id: string): DebtRow | null {
    if (!this.hasDebtsTable()) return null
    const res = this.runQueryInternal(`SELECT * FROM debts WHERE id = ? LIMIT 1`, [id])
    return (res.rows[0] as unknown as DebtRow) ?? null
  }

  async manageDebt(input: ManageDebtInput): Promise<{
    debt: DebtRow
    linkedAccount: AccountRow | null
    linkedTransaction: TransactionRow | null
    balanceBefore: number | null
    balanceAfter: number | null
    balanceDelta: number | null
    batchId: string
    snapshotId: string
  }> {
    this.assertWritable()
    const db = this.requireDb()
    const reason = validateReason(input.reason)
    const now = new Date().toISOString()
    const occurredAt = input.occurred_at?.trim() || now
    const batchId = makeId("batch")
    const actor = input.actor ?? "ai"
    const toolName = input.toolName ?? "manage_debt"

    const findTargetDebt = (): DebtRow => {
      if (input.debt_id?.trim()) {
        const found = this.getDebtById(input.debt_id.trim())
        if (!found) throw new Error(`Debt "${input.debt_id}" not found.`)
        return found
      }
      const personQuery = (input.person ?? "").trim().toLowerCase()
      if (!personQuery) {
        throw new Error("Specify either debt_id or person to identify the debt.")
      }
      const candidates = this.listDebts("open").filter((d) => {
        const nameMatch = d.person.trim().toLowerCase() === personQuery
        const dirMatch = input.direction ? d.direction === input.direction : true
        return nameMatch && dirMatch
      })
      if (candidates.length === 0) {
        throw new Error(`No open debt found for "${input.person}".`)
      }
      if (candidates.length > 1) {
        throw new Error(
          `Multiple open debts match "${input.person}". Specify debt_id or direction to disambiguate.`
        )
      }
      return candidates[0]
    }

    const linkedAcc = input.account_id?.trim() ? this.getAccountById(input.account_id.trim()) : null
    if (input.account_id?.trim() && !linkedAcc) {
      throw new Error(`Linked account "${input.account_id}" not found.`)
    }

    const cloudStmts: TursoStatement[] = [
      { sql: DEBTS_TABLE_SQL },
      { sql: DEBTS_INDEX_SQL },
    ]
    const affectedTables = new Set<string>(["debts"])

    let targetDebtId = ""
    let deletedDebtCopy: DebtRow | null = null
    let linkedTxId: string | null = null
    let balanceBefore: number | null = null
    let balanceAfter: number | null = null
    let balanceDelta: number | null = null
    let summary = ""
    let sqlTrace = ""

    if (input.action === "create") {
      const person = (input.person ?? "").trim()
      if (!person) throw new Error("Person or counterparty name is required to create a debt.")
      if (input.direction !== "owed_to_me" && input.direction !== "i_owe") {
        throw new Error("Direction must be 'owed_to_me' or 'i_owe'.")
      }
      const mag = Math.abs(roundMoney(Number(input.amount), 2))
      if (!Number.isFinite(mag) || mag <= 0) {
        throw new Error("Debt amount must be a positive number.")
      }
      const currency = normalizeCurrencyCode(
        input.currency?.trim() || linkedAcc?.currency || ""
      )
      if (!currency) {
        throw new Error("Currency is required for a debt record.")
      }
      if (linkedAcc && linkedAcc.currency !== currency) {
        throw new Error(
          `Linked account "${linkedAcc.name}" uses ${linkedAcc.currency}, which does not match debt currency ${currency}.`
        )
      }

      targetDebtId = slugifyId("debt", person)
      const dirLabel = input.direction === "i_owe" ? `Borrowed from ${person}` : `Lent to ${person}`
      summary = `${dirLabel}: ${mag.toFixed(2)} ${currency}`
      const { snapshotId, preBytes } = await this.capturePreWriteSnapshot(batchId, summary)

      const insertDebtSql = `INSERT INTO debts
        (id, person, direction, original_amount, remaining_amount, currency, status, account_id, reason, occurred_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)`
      const insertDebtArgs: Array<string | number | null> = [
        targetDebtId,
        person,
        input.direction,
        mag,
        mag,
        currency,
        linkedAcc?.id ?? null,
        reason,
        occurredAt,
        now,
        now,
      ]
      cloudStmts.push({ sql: insertDebtSql, args: insertDebtArgs })
      sqlTrace = `INSERT INTO debts (id='${targetDebtId}', person='${person}', direction='${input.direction}', amount=${mag} ${currency})`

      if (linkedAcc) {
        linkedTxId = makeId("tx")
        balanceBefore = linkedAcc.balance
        // Borrowing adds money into the account; lending removes money from the account
        const txType: TransactionType = input.direction === "i_owe" ? "income" : "expense"
        balanceDelta = input.direction === "i_owe" ? mag : -mag
        balanceAfter = exactAdd(balanceBefore, balanceDelta, 2)
        const category = input.direction === "i_owe" ? "Debt Borrowed" : "Debt Lent"

        cloudStmts.push({
          sql: `INSERT INTO transactions
            (id, account_id, counterparty_account_id, type, amount, balance_after, currency, category, merchant_or_party, reason, occurred_at, created_at, audit_batch_id)
            VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [
            linkedTxId,
            linkedAcc.id,
            txType,
            balanceDelta,
            balanceAfter,
            linkedAcc.currency,
            category,
            person,
            reason,
            occurredAt,
            now,
            batchId,
          ],
        })
        cloudStmts.push({
          sql: `UPDATE accounts SET balance = ?, updated_at = ? WHERE id = ?`,
          args: [balanceAfter, now, linkedAcc.id],
        })
        affectedTables.add("transactions")
        affectedTables.add("accounts")
        sqlTrace += `;\nUPDATE accounts SET balance=${balanceAfter} WHERE id='${linkedAcc.id}'`
      }

      const auditSql = `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
        VALUES (?, ?, ?, 'debt_create', ?, ?, ?, ?, ?, ?)`
      const auditArgs: Array<string | number | null> = [
        batchId,
        actor,
        toolName,
        summary,
        reason,
        sqlTrace,
        JSON.stringify(Array.from(affectedTables)),
        snapshotId,
        now,
      ]
      cloudStmts.push({ sql: auditSql, args: auditArgs })

      db.run("BEGIN TRANSACTION;")
      try {
        for (const stmt of cloudStmts) {
          if (stmt.args && stmt.args.length > 0) db.run(stmt.sql, stmt.args)
          else db.run(stmt.sql)
        }
        db.run("COMMIT;")
      } catch (err) {
        db.run("ROLLBACK;")
        throw err
      }

      await this.commitIncrementalToCloudOrRollback(cloudStmts, preBytes)
      await this.persist()

      return {
        debt: this.getDebtById(targetDebtId)!,
        linkedAccount: linkedAcc ? this.getAccountById(linkedAcc.id) : null,
        linkedTransaction: linkedTxId
          ? (this.runQueryInternal(`SELECT * FROM transactions WHERE id = ?`, [linkedTxId])
              .rows[0] as unknown as TransactionRow)
          : null,
        balanceBefore,
        balanceAfter,
        balanceDelta,
        batchId,
        snapshotId,
      }
    }

    if (input.action === "repayment" || input.action === "settle") {
      const target = findTargetDebt()
      if (target.status === "settled" || target.remaining_amount <= 0) {
        throw new Error(`Debt with "${target.person}" is already settled.`)
      }
      const payMag =
        input.action === "settle" && (input.amount === undefined || input.amount === null)
          ? target.remaining_amount
          : Math.abs(roundMoney(Number(input.amount), 2))
      if (!Number.isFinite(payMag) || payMag <= 0) {
        throw new Error("Repayment amount must be a positive number.")
      }
      if (linkedAcc && linkedAcc.currency !== target.currency) {
        throw new Error(
          `Linked account "${linkedAcc.name}" uses ${linkedAcc.currency}, which does not match debt currency ${target.currency}.`
        )
      }

      const rawNextRemaining = exactAdd(target.remaining_amount, -payMag, 2)
      const nextRemaining = rawNextRemaining <= 0 ? 0 : rawNextRemaining
      const nextStatus: DebtStatus = nextRemaining === 0 ? "settled" : "open"
      targetDebtId = target.id
      summary =
        nextStatus === "settled"
          ? `Settled debt with ${target.person} (${payMag.toFixed(2)} ${target.currency})`
          : `Debt repayment with ${target.person}: ${payMag.toFixed(2)} ${target.currency} (remaining ${nextRemaining.toFixed(2)} ${target.currency})`
      const { snapshotId, preBytes } = await this.capturePreWriteSnapshot(batchId, summary)

      const updDebtSql = `UPDATE debts SET remaining_amount = ?, status = ?, updated_at = ? WHERE id = ?`
      const updDebtArgs: Array<string | number | null> = [
        nextRemaining,
        nextStatus,
        now,
        target.id,
      ]
      cloudStmts.push({ sql: updDebtSql, args: updDebtArgs })
      sqlTrace = `UPDATE debts SET remaining_amount=${nextRemaining}, status='${nextStatus}' WHERE id='${target.id}'`

      if (linkedAcc) {
        linkedTxId = makeId("tx")
        balanceBefore = linkedAcc.balance
        // Repaying a debt I owe decreases my account; receiving a repayment increases my account
        const txType: TransactionType = target.direction === "i_owe" ? "expense" : "income"
        balanceDelta = target.direction === "i_owe" ? -payMag : payMag
        balanceAfter = exactAdd(balanceBefore, balanceDelta, 2)

        cloudStmts.push({
          sql: `INSERT INTO transactions
            (id, account_id, counterparty_account_id, type, amount, balance_after, currency, category, merchant_or_party, reason, occurred_at, created_at, audit_batch_id)
            VALUES (?, ?, NULL, ?, ?, ?, ?, 'Debt Repayment', ?, ?, ?, ?, ?)`,
          args: [
            linkedTxId,
            linkedAcc.id,
            txType,
            balanceDelta,
            balanceAfter,
            linkedAcc.currency,
            target.person,
            reason,
            occurredAt,
            now,
            batchId,
          ],
        })
        cloudStmts.push({
          sql: `UPDATE accounts SET balance = ?, updated_at = ? WHERE id = ?`,
          args: [balanceAfter, now, linkedAcc.id],
        })
        affectedTables.add("transactions")
        affectedTables.add("accounts")
        sqlTrace += `;\nUPDATE accounts SET balance=${balanceAfter} WHERE id='${linkedAcc.id}'`
      }

      const auditSql = `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
        VALUES (?, ?, ?, 'debt_repayment', ?, ?, ?, ?, ?, ?)`
      const auditArgs: Array<string | number | null> = [
        batchId,
        actor,
        toolName,
        summary,
        reason,
        sqlTrace,
        JSON.stringify(Array.from(affectedTables)),
        snapshotId,
        now,
      ]
      cloudStmts.push({ sql: auditSql, args: auditArgs })

      db.run("BEGIN TRANSACTION;")
      try {
        for (const stmt of cloudStmts) {
          if (stmt.args && stmt.args.length > 0) db.run(stmt.sql, stmt.args)
          else db.run(stmt.sql)
        }
        db.run("COMMIT;")
      } catch (err) {
        db.run("ROLLBACK;")
        throw err
      }

      await this.commitIncrementalToCloudOrRollback(cloudStmts, preBytes)
      await this.persist()

      return {
        debt: this.getDebtById(targetDebtId)!,
        linkedAccount: linkedAcc ? this.getAccountById(linkedAcc.id) : null,
        linkedTransaction: linkedTxId
          ? (this.runQueryInternal(`SELECT * FROM transactions WHERE id = ?`, [linkedTxId])
              .rows[0] as unknown as TransactionRow)
          : null,
        balanceBefore,
        balanceAfter,
        balanceDelta,
        batchId,
        snapshotId,
      }
    }

    if (input.action === "delete") {
      const target = findTargetDebt()
      deletedDebtCopy = { ...target }
      summary = `Deleted debt record for ${target.person} (${target.remaining_amount.toFixed(2)} ${target.currency})`
      const { snapshotId, preBytes } = await this.capturePreWriteSnapshot(batchId, summary)
      cloudStmts.push({ sql: `DELETE FROM debts WHERE id = ?`, args: [target.id] })
      cloudStmts.push({
        sql: `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
          VALUES (?, ?, ?, 'debt_delete', ?, ?, ?, ?, ?, ?)`,
        args: [
          batchId,
          actor,
          toolName,
          summary,
          reason,
          `DELETE FROM debts WHERE id='${target.id}'`,
          JSON.stringify(["debts"]),
          snapshotId,
          now,
        ],
      })

      db.run("BEGIN TRANSACTION;")
      try {
        for (const stmt of cloudStmts) {
          if (stmt.args && stmt.args.length > 0) db.run(stmt.sql, stmt.args)
          else db.run(stmt.sql)
        }
        db.run("COMMIT;")
      } catch (err) {
        db.run("ROLLBACK;")
        throw err
      }

      await this.commitIncrementalToCloudOrRollback(cloudStmts, preBytes)
      await this.persist()

      return {
        debt: deletedDebtCopy,
        linkedAccount: null,
        linkedTransaction: null,
        balanceBefore: null,
        balanceAfter: null,
        balanceDelta: null,
        batchId,
        snapshotId,
      }
    }

    throw new Error(`Unsupported debt action: ${String(input.action)}`)
  }

  getTransactionById(txId: string): TransactionRow | null {
    const res = this.runQueryInternal(`SELECT * FROM transactions WHERE id = ? LIMIT 1`, [txId])
    return (res.rows[0] as unknown as TransactionRow) ?? null
  }

  async deleteTransaction(
    txId: string,
    actor: "ai" | "user" = "user",
    customReason?: string
  ): Promise<{ deleted: TransactionRow; updatedAccount: AccountRow | null; snapshotId: string }> {
    this.assertWritable()
    const db = this.requireDb()
    const tx = this.runQueryInternal(`SELECT * FROM transactions WHERE id = ? LIMIT 1`, [txId])
      .rows[0] as unknown as TransactionRow | undefined
    if (!tx) {
      throw new Error(`Transaction "${txId}" not found.`)
    }
    const acc = this.getAccountById(tx.account_id)
    const batchId = makeId("batch")
    const summary = `Deleted transaction (${tx.amount.toFixed(2)} ${tx.currency})`
    const reason =
      customReason && customReason.trim()
        ? customReason.trim()
        : `Deleted transaction "${tx.reason}" (${tx.amount.toFixed(2)} ${tx.currency}) and reconciled account balance.`
    const { snapshotId, preBytes } = await this.capturePreWriteSnapshot(batchId, summary)
    const now = new Date().toISOString()

    const cloudStmts: TursoStatement[] = []
    db.run("BEGIN TRANSACTION;")
    try {
      const delSql = `DELETE FROM transactions WHERE id = ?`
      db.run(delSql, [tx.id])
      cloudStmts.push({ sql: delSql, args: [tx.id] })

      let nextBal: number | null = null
      if (acc) {
        nextBal = exactAdd(acc.balance, -tx.amount, 2)
        const updSql = `UPDATE accounts SET balance = ?, updated_at = ? WHERE id = ?`
        const updArgs: Array<string | number | null> = [nextBal, now, acc.id]
        db.run(updSql, updArgs)
        cloudStmts.push({ sql: updSql, args: updArgs })
      }

      const auditSql = `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
         VALUES (?, ?, 'delete_transaction', 'transaction_delete', ?, ?, ?, ?, ?, ?)`
      const auditArgs: Array<string | number | null> = [
        batchId,
        actor,
        summary,
        reason,
        `DELETE FROM transactions WHERE id='${tx.id}'${acc && nextBal !== null ? `; UPDATE accounts SET balance=${nextBal} WHERE id='${acc.id}'` : ""}`,
        JSON.stringify(acc ? ["transactions", "accounts"] : ["transactions"]),
        snapshotId,
        now,
      ]
      db.run(auditSql, auditArgs)
      cloudStmts.push({ sql: auditSql, args: auditArgs })

      db.run("COMMIT;")
    } catch (err) {
      db.run("ROLLBACK;")
      throw err
    }

    await this.commitIncrementalToCloudOrRollback(cloudStmts, preBytes)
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
    this.assertWritable()
    const db = this.requireDb()
    const sql = (input.sql ?? "").trim()
    const guardError = validateWriteSqlGuards(sql, input.allowBalanceUpdate === true)
    if (guardError) {
      throw new Error(guardError)
    }

    const reason = validateReason(input.reason)
    const summary = (input.summary ?? "").trim() || "Executed SQL modification"
    const actor = input.actor ?? "ai"
    const toolName = input.toolName ?? "execute_sql_write"
    const batchId = makeId("batch")
    const affectedTables = extractAffectedTables(sql)
    const isDdl = /\b(CREATE|ALTER|DROP)\s+(TABLE|INDEX|VIEW|TRIGGER)\b/i.test(sql)
    const { snapshotId, preBytes } = await this.capturePreWriteSnapshot(batchId, summary)
    const now = new Date().toISOString()

    const cloudStmts: TursoStatement[] = []
    let rowsModified = 0

    db.run("BEGIN TRANSACTION;")
    try {
      if (input.params && input.params.length > 0) {
        db.run(sql, input.params)
        cloudStmts.push({ sql, args: input.params })
      } else {
        const split = splitTopLevelSql(sql)
        for (const stmt of split) {
          db.run(stmt)
          cloudStmts.push({ sql: stmt })
        }
      }
      rowsModified = db.getRowsModified()

      const auditSql = `INSERT INTO audit_log (batch_id, actor, tool_name, action_type, summary, reason, sql_executed, affected_tables, snapshot_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      const auditArgs: Array<string | number | null> = [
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
      db.run(auditSql, auditArgs)
      cloudStmts.push({ sql: auditSql, args: auditArgs })

      db.run("COMMIT;")
    } catch (err) {
      try {
        db.run("ROLLBACK;")
      } catch {
        // ignore if SQLite auto-rolled back
      }
      throw err
    }

    await this.commitIncrementalToCloudOrRollback(cloudStmts, preBytes)
    await this.persist()
    return { rowsModified, affectedTables, batchId, snapshotId }
  }

  async undoSnapshot(snapshotId: string): Promise<{ restoredSummary: string }> {
    this.assertWritable()
    if (!this.SQL) throw new Error("SQLite engine not initialized")
    const snap = await this.persistence.getSnapshot(snapshotId)
    if (!snap) {
      throw new Error("Undo snapshot not found or expired.")
    }
    if (!isValidSqliteHeader(snap.bytes)) {
      throw new Error("Corrupted undo snapshot.")
    }

    const preBytes = this.requireDb().export()
    const oldDb = this.db
    const restoredDb = new this.SQL.Database(snap.bytes)
    restoredDb.run("PRAGMA foreign_keys = ON;")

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

    await this.pushFullStateToCloudOrRollback(preBytes)
    await this.persist()
    return { restoredSummary: snap.summary }
  }

  exportSqliteBytes(): Uint8Array {
    return this.requireDb().export()
  }

  async importSqliteBytes(bytes: Uint8Array, sourceLabel = "Imported .sqlite file"): Promise<void> {
    this.assertWritable()
    if (!this.SQL) throw new Error("SQLite engine not initialized")
    if (!isValidSqliteHeader(bytes)) {
      throw new Error("File is not a valid SQLite 3 database.")
    }

    const candidate = new this.SQL.Database(bytes)
    try {
      candidate.run("PRAGMA foreign_keys = ON;")
      candidate.run(INITIAL_SCHEMA_SQL)
      const check = candidate.exec("PRAGMA quick_check;")
      const status = check[0]?.values?.[0]?.[0]
      if (status !== "ok") {
        throw new Error(`SQLite integrity check failed: ${String(status)}`)
      }
    } catch (err) {
      candidate.close()
      throw err
    }

    const { preBytes } = await this.capturePreWriteSnapshot(
      makeId("import"),
      `Before importing ${sourceLabel}`
    )

    const oldDb = this.db
    this.db = candidate
    oldDb?.close()

    await this.pushFullStateToCloudOrRollback(preBytes)
    await this.persist()
  }

  async exportFullJsonBackup(): Promise<FullJsonBackup> {
    const settings = loadSettings()
    const chatMessages = await this.persistence.loadChatMessages()
    const schema = this.getSchemaInfo()
    const tables: Record<string, Record<string, unknown>[]> = {}

    for (const tbl of schema) {
      const quoted = quoteIdent(tbl.name)
      const res = this.runQueryInternal(`SELECT * FROM ${quoted}`, [], 100000)
      tables[tbl.name] = res.rows
    }

    return {
      format: "trace-backup-v1",
      exportedAt: new Date().toISOString(),
      sqliteBase64: bytesToBase64(this.exportSqliteBytes()),
      tables,
      // Explicitly includes ONLY non-secret profile & currency preferences — NEVER apiKey or tursoAuthToken!
      profile: { ...settings.profile },
      defaultCurrency: settings.defaultCurrency,
      chatMessages,
    }
  }

  async importFullJsonBackup(rawJson: string): Promise<{ restoredMessages: number }> {
    this.assertWritable()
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

    await this.importSqliteBytes(sqliteBytes, "Trace JSON backup")
    return { restoredMessages }
  }

  async factoryResetDatabase(): Promise<void> {
    this.assertWritable()
    if (!this.SQL) throw new Error("SQLite engine not initialized")
    const preBytes = this.requireDb().export()
    const oldDb = this.db
    this.db = new this.SQL.Database()
    this.db.run(INITIAL_SCHEMA_SQL)
    oldDb?.close()

    await this.pushFullStateToCloudOrRollback(preBytes)
    await this.persistence.clearAllSqliteAndSnapshots()
    await this.persist()
  }

  close(): void {
    this.db?.close()
    this.db = null
    this.initPromise = null
    this.syncedRevision = null
  }
}

export const dbEngine = new TraceSqliteEngine()

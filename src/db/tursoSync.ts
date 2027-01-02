import { INITIAL_SCHEMA_SQL } from "./schema"
import { decryptVaultPayload, encryptVaultPayload } from "@/lib/crypto"
import type {
  AiMemoryItem,
  ChatMessage,
  SystemPromptOverrides,
  TokenUsage,
  UserProfile,
  VoiceTranscriptionSettings,
} from "@/types"

export type SyncedVoicePrefs = Omit<VoiceTranscriptionSettings, "apiKey">

export interface TursoConfig {
  url: string
  authToken: string
}

export interface TursoStatement {
  sql: string
  args?: Array<string | number | null>
}

export interface TursoResultSet {
  columns: string[]
  rows: Record<string, unknown>[]
  affectedRowCount: number
}

export interface TursoFullState {
  revision: number
  tables: Array<{
    name: string
    sql: string
    columns: string[]
    rows: Record<string, unknown>[]
  }>
  indexes: string[]
  profile: UserProfile | null
  defaultCurrency: string | null
  hasDefaultCurrencyMeta: boolean
  chatMessages: ChatMessage[]
}

/** Legacy v1 single-row vault bundle (supported transparently for seamless auto-migration) */
export interface LegacyV1VaultBundle {
  format: "trace-e2ee-v1"
  sqliteBase64: string
  profile: UserProfile
  defaultCurrency: string | null
  chatMessages: ChatMessage[]
}

/** Industry-standard v2 Encrypted Checkpoint Snapshot */
export interface EncryptedCheckpointBundle {
  format: "trace-e2ee-checkpoint-v2"
  sqliteBase64: string
  profile: UserProfile
  defaultCurrency: string | null
  customInstructions?: string
  systemPromptOverrides?: SystemPromptOverrides
  aiMemories?: AiMemoryItem[]
  tokenUsageTotals?: TokenUsage
  voicePrefs?: SyncedVoicePrefs
  chatMessages: ChatMessage[]
}

/** Tiny (~300–1500B) encrypted append-only WAL operation */
export type EncryptedWalOp =
  | {
      format: "trace-e2ee-op-v2"
      kind: "sql_tx"
      statements: TursoStatement[]
    }
  | {
      format: "trace-e2ee-op-v2"
      kind: "meta_update"
      profile: UserProfile
      defaultCurrency: string | null
      customInstructions?: string
      systemPromptOverrides?: SystemPromptOverrides
      aiMemories?: AiMemoryItem[]
      tokenUsageTotals?: TokenUsage
      voicePrefs?: SyncedVoicePrefs
    }
  | {
      format: "trace-e2ee-op-v2"
      kind: "chat_upsert"
      messages: ChatMessage[]
      deletedIds?: string[]
    }
  | {
      format: "trace-e2ee-op-v2"
      kind: "chat_clear"
    }

export const WAL_COMPACTION_THRESHOLD = 40
export const WAL_RETAINED_CHECKPOINTS = 5

export const TURSO_WAL_SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS _trace_vault_checkpoints (
    seq INTEGER PRIMARY KEY,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS _trace_vault_ops (
    seq INTEGER PRIMARY KEY,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
]

export const TURSO_META_SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS _trace_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS _trace_chat_messages (
    id TEXT PRIMARY KEY,
    seq INTEGER NOT NULL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
]

const E2EE_WAL_TABLES = new Set(["_trace_vault_checkpoints", "_trace_vault_ops"])

/** Normalizes libsql://, wss://, https://, or bare hostname into https://<host> */
export function normalizeTursoHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    throw new Error("Turso database URL is empty.")
  }
  let normalized = trimmed
    .replace(/^libsql:\/\//i, "https://")
    .replace(/^wss:\/\//i, "https://")
    .replace(/^ws:\/\//i, "http://")
  if (!/^https?:\/\//i.test(normalized)) {
    normalized = `https://${normalized}`
  }
  normalized = normalized.replace(/\/+$/, "").replace(/\/v2\/pipeline$/i, "")
  const parsed = new URL(normalized)
  return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}`
}

type HranaArg =
  | { type: "null" }
  | { type: "integer"; value: string }
  | { type: "float"; value: number }
  | { type: "text"; value: string }

function toHranaArg(val: string | number | null | undefined): HranaArg {
  if (val === null || val === undefined) {
    return { type: "null" }
  }
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return { type: "null" }
    if (Number.isInteger(val) && Math.abs(val) <= Number.MAX_SAFE_INTEGER) {
      return { type: "integer", value: String(val) }
    }
    return { type: "float", value: val }
  }
  return { type: "text", value: String(val) }
}

interface HranaCell {
  type?: string
  value?: unknown
  base64?: string
}

function fromHranaCell(cell: HranaCell | null | undefined): unknown {
  if (!cell || cell.type === "null") return null
  if (cell.type === "integer") {
    const n = Number(cell.value)
    return Number.isSafeInteger(n) ? n : String(cell.value ?? "")
  }
  if (cell.type === "float") {
    return Number(cell.value)
  }
  if (cell.type === "text" || cell.type === "string") {
    return String(cell.value ?? "")
  }
  if (cell.type === "blob") {
    return cell.base64 ?? cell.value ?? null
  }
  return cell.value ?? null
}

function splitSqlStatements(script: string): string[] {
  return script
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith("--"))
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

export async function executeTursoPipeline(
  config: TursoConfig,
  statements: TursoStatement[],
  fetchImpl: typeof fetch = fetch
): Promise<TursoResultSet[]> {
  const baseUrl = normalizeTursoHttpUrl(config.url)
  const token = config.authToken.trim()
  if (!token) {
    throw new Error("Turso Auth Token is empty.")
  }

  const requests = [
    ...statements.map((stmt) => ({
      type: "execute" as const,
      stmt: {
        sql: stmt.sql,
        ...(stmt.args && stmt.args.length > 0
          ? { args: stmt.args.map(toHranaArg) }
          : {}),
      },
    })),
    { type: "close" as const },
  ]

  let res: Response
  try {
    res = await fetchImpl(`${baseUrl}/v2/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ requests }),
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Network unreachable"
    throw new Error(`Unable to reach Turso cloud database: ${msg}`)
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "")
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Turso authentication failed (${res.status}). Check your Auth Token in Settings.`)
    }
    if (res.status === 404) {
      throw new Error(`Turso database URL not found (404). Verify your Database URL in Settings.`)
    }
    throw new Error(`Turso HTTP error (${res.status}): ${bodyText.slice(0, 200) || res.statusText}`)
  }

  const data = (await res.json()) as {
    results?: Array<{
      type?: "ok" | "error"
      error?: { message?: string; code?: string }
      response?: {
        type?: string
        result?: {
          cols?: Array<{ name?: string | null }>
          rows?: HranaCell[][]
          affected_row_count?: number
        }
      }
    }>
  }

  const rawResults = data.results ?? []
  const output: TursoResultSet[] = []

  for (let i = 0; i < statements.length; i++) {
    const entry = rawResults[i]
    if (!entry) {
      throw new Error(`Turso pipeline returned incomplete results at statement #${i + 1}.`)
    }
    if (entry.type === "error") {
      throw new Error(entry.error?.message || `Turso SQL error at statement #${i + 1}.`)
    }
    const execResult = entry.response?.result
    const columns = (execResult?.cols ?? []).map((c, idx) => c.name || `col_${idx}`)
    const rows = (execResult?.rows ?? []).map((rawRow) => {
      const obj: Record<string, unknown> = {}
      columns.forEach((colName, idx) => {
        obj[colName] = fromHranaCell(rawRow[idx])
      })
      return obj
    })
    output.push({
      columns,
      rows,
      affectedRowCount: execResult?.affected_row_count ?? 0,
    })
  }

  return output
}

export async function testTursoConnection(
  url: string,
  authToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean; sqliteVersion?: string; error?: string }> {
  try {
    const [res] = await executeTursoPipeline(
      { url, authToken },
      [{ sql: "SELECT sqlite_version() AS version" }],
      fetchImpl
    )
    const ver = String(res.rows[0]?.version ?? "unknown")
    return { ok: true, sqliteVersion: ver }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to connect to Turso.",
    }
  }
}

/* ============================================================================
 * STANDARD (PLAINTEXT) TURSO SYNC HELPERS
 * ==========================================================================*/

export async function ensureTursoCoreTables(
  config: TursoConfig,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const coreStmts = splitSqlStatements(INITIAL_SCHEMA_SQL).filter(
    (s) => !/^PRAGMA\b/i.test(s)
  )
  const all: TursoStatement[] = [
    ...coreStmts.map((sql) => ({ sql })),
    ...TURSO_META_SCHEMA_STATEMENTS.map((sql) => ({ sql })),
  ]
  await executeTursoPipeline(config, all, fetchImpl)
}

export async function fetchTursoRevisionAndStats(
  config: TursoConfig,
  fetchImpl: typeof fetch = fetch
): Promise<{
  revision: number
  accountCount: number
  transactionCount: number
  customTableCount: number
  chatCount: number
}> {
  await ensureTursoCoreTables(config, fetchImpl)
  const [revRes, accRes, txRes, tblRes, chatRes] = await executeTursoPipeline(
    config,
    [
      { sql: `SELECT value FROM _trace_meta WHERE key = 'revision' LIMIT 1` },
      { sql: `SELECT COUNT(*) AS cnt FROM accounts` },
      { sql: `SELECT COUNT(*) AS cnt FROM transactions` },
      {
        sql: `SELECT COUNT(*) AS cnt FROM sqlite_master
              WHERE type = 'table'
                AND name NOT LIKE 'sqlite_%'
                AND name NOT LIKE '_trace_%'
                AND name NOT IN ('accounts', 'transactions', 'debts', 'financial_notes', 'audit_log')`,
      },
      { sql: `SELECT COUNT(*) AS cnt FROM _trace_chat_messages` },
    ],
    fetchImpl
  )

  return {
    revision: Number(revRes.rows[0]?.value ?? 0) || 0,
    accountCount: Number(accRes.rows[0]?.cnt ?? 0) || 0,
    transactionCount: Number(txRes.rows[0]?.cnt ?? 0) || 0,
    customTableCount: Number(tblRes.rows[0]?.cnt ?? 0) || 0,
    chatCount: Number(chatRes.rows[0]?.cnt ?? 0) || 0,
  }
}

export async function pullFullStateFromTurso(
  config: TursoConfig,
  fetchImpl: typeof fetch = fetch
): Promise<TursoFullState> {
  await ensureTursoCoreTables(config, fetchImpl)

  const [tablesRes, indexesRes, metaRes, chatRes] = await executeTursoPipeline(
    config,
    [
      {
        sql: `SELECT name, sql FROM sqlite_master
              WHERE type = 'table'
                AND name NOT LIKE 'sqlite_%'
                AND name NOT LIKE '_trace_%'
              ORDER BY CASE name
                WHEN 'accounts' THEN 1
                WHEN 'transactions' THEN 2
                WHEN 'debts' THEN 3
                WHEN 'financial_notes' THEN 4
                WHEN 'audit_log' THEN 99
                ELSE 50
              END, name ASC`,
      },
      {
        sql: `SELECT sql FROM sqlite_master
              WHERE type = 'index'
                AND sql IS NOT NULL
                AND name NOT LIKE 'sqlite_%'
                AND tbl_name NOT LIKE '_trace_%'`,
      },
      { sql: `SELECT key, value FROM _trace_meta` },
      { sql: `SELECT payload FROM _trace_chat_messages ORDER BY seq ASC, created_at ASC` },
    ],
    fetchImpl
  )

  const tableDefs = tablesRes.rows
    .map((r) => ({
      name: String(r.name ?? ""),
      sql: String(r.sql ?? ""),
    }))
    .filter((t) => t.name && t.sql)

  const dataStmts: TursoStatement[] = tableDefs.map((t) => ({
    sql: `SELECT * FROM ${quoteIdent(t.name)}`,
  }))
  const dataResults =
    dataStmts.length > 0 ? await executeTursoPipeline(config, dataStmts, fetchImpl) : []

  const tables = tableDefs.map((def, idx) => ({
    name: def.name,
    sql: def.sql,
    columns: dataResults[idx]?.columns ?? [],
    rows: dataResults[idx]?.rows ?? [],
  }))

  const indexes = indexesRes.rows
    .map((r) => String(r.sql ?? "").trim())
    .filter(Boolean)

  const metaMap = new Map<string, string>()
  for (const row of metaRes.rows) {
    if (row.key) metaMap.set(String(row.key), String(row.value ?? ""))
  }

  let profile: UserProfile | null = null
  if (metaMap.has("profile")) {
    try {
      profile = JSON.parse(metaMap.get("profile")!) as UserProfile
    } catch {
      profile = null
    }
  }

  const hasDefaultCurrencyMeta = metaMap.has("defaultCurrency")
  let defaultCurrency: string | null = null
  if (hasDefaultCurrencyMeta) {
    try {
      defaultCurrency = JSON.parse(metaMap.get("defaultCurrency")!) as string | null
    } catch {
      defaultCurrency = metaMap.get("defaultCurrency") || null
    }
  }

  const chatMessages: ChatMessage[] = []
  for (const row of chatRes.rows) {
    try {
      const parsed = JSON.parse(String(row.payload ?? "")) as ChatMessage
      if (parsed?.id && parsed?.role) {
        chatMessages.push(parsed)
      }
    } catch {
      // ignore
    }
  }

  return {
    revision: Number(metaMap.get("revision") ?? 0) || 0,
    tables,
    indexes,
    profile,
    defaultCurrency,
    hasDefaultCurrencyMeta,
    chatMessages,
  }
}

export async function executeTursoWriteTransaction(
  config: TursoConfig,
  statements: TursoStatement[],
  fetchImpl: typeof fetch = fetch
): Promise<{ nextRevision: number }> {
  const now = new Date().toISOString()
  const pipeline: TursoStatement[] = [
    { sql: "PRAGMA foreign_keys = ON" },
    { sql: "BEGIN IMMEDIATE" },
    ...statements,
    {
      sql: `INSERT INTO _trace_meta (key, value, updated_at)
            VALUES ('revision', '1', ?)
            ON CONFLICT(key) DO UPDATE SET
              value = CAST(CAST(value AS INTEGER) + 1 AS TEXT),
              updated_at = excluded.updated_at`,
      args: [now],
    },
    { sql: `SELECT value FROM _trace_meta WHERE key = 'revision' LIMIT 1` },
    { sql: "COMMIT" },
  ]

  const results = await executeTursoPipeline(config, pipeline, fetchImpl)
  const revResult = results[results.length - 2]
  const nextRevision = Number(revResult?.rows[0]?.value ?? 1) || 1
  return { nextRevision }
}

export async function pushFullStateToTurso(
  config: TursoConfig,
  payload: {
    tables: Array<{
      name: string
      sql: string
      columns: string[]
      rows: Record<string, unknown>[]
    }>
    indexes: string[]
    profile: UserProfile
    defaultCurrency: string | null
    chatMessages: ChatMessage[]
  },
  fetchImpl: typeof fetch = fetch
): Promise<{ nextRevision: number }> {
  await ensureTursoCoreTables(config, fetchImpl)

  const [remoteTablesRes] = await executeTursoPipeline(
    config,
    [
      {
        sql: `SELECT name FROM sqlite_master
              WHERE type = 'table'
                AND name NOT LIKE 'sqlite_%'
                AND name NOT LIKE '_trace_%'`,
      },
    ],
    fetchImpl
  )

  const remoteTableNames = remoteTablesRes.rows
    .map((r) => String(r.name ?? ""))
    .filter(Boolean)

  const now = new Date().toISOString()
  const stmts: TursoStatement[] = [
    { sql: "PRAGMA foreign_keys = OFF" },
    { sql: "BEGIN IMMEDIATE" },
  ]

  for (const name of remoteTableNames) {
    stmts.push({ sql: `DROP TABLE IF EXISTS ${quoteIdent(name)}` })
  }

  for (const tbl of payload.tables) {
    stmts.push({ sql: tbl.sql })
    if (tbl.rows.length > 0 && tbl.columns.length > 0) {
      const colList = tbl.columns.map(quoteIdent).join(", ")
      const placeholders = tbl.columns.map(() => "?").join(", ")
      const insertSql = `INSERT INTO ${quoteIdent(tbl.name)} (${colList}) VALUES (${placeholders})`
      for (const row of tbl.rows) {
        const args = tbl.columns.map((c) => {
          const v = row[c]
          if (v === null || v === undefined) return null
          if (typeof v === "number" || typeof v === "string") return v
          return String(v)
        })
        stmts.push({ sql: insertSql, args })
      }
    }
  }

  for (const idxSql of payload.indexes) {
    stmts.push({ sql: idxSql })
  }

  stmts.push(
    {
      sql: `INSERT INTO _trace_meta (key, value, updated_at)
            VALUES ('profile', ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      args: [JSON.stringify(payload.profile), now],
    },
    {
      sql: `INSERT INTO _trace_meta (key, value, updated_at)
            VALUES ('defaultCurrency', ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      args: [JSON.stringify(payload.defaultCurrency), now],
    }
  )

  stmts.push({ sql: `DELETE FROM _trace_chat_messages` })
  payload.chatMessages.forEach((msg, idx) => {
    stmts.push({
      sql: `INSERT INTO _trace_chat_messages (id, seq, payload, created_at) VALUES (?, ?, ?, ?)`,
      args: [msg.id, idx, JSON.stringify(msg), msg.createdAt],
    })
  })

  stmts.push(
    {
      sql: `INSERT INTO _trace_meta (key, value, updated_at)
            VALUES ('revision', '1', ?)
            ON CONFLICT(key) DO UPDATE SET
              value = CAST(CAST(value AS INTEGER) + 1 AS TEXT),
              updated_at = excluded.updated_at`,
      args: [now],
    },
    { sql: `SELECT value FROM _trace_meta WHERE key = 'revision' LIMIT 1` },
    { sql: "COMMIT" },
    { sql: "PRAGMA foreign_keys = ON" }
  )

  const results = await executeTursoPipeline(config, stmts, fetchImpl)
  const revResult = results[results.length - 3]
  const nextRevision = Number(revResult?.rows[0]?.value ?? 1) || 1
  return { nextRevision }
}

export async function pushMetaToTurso(
  config: TursoConfig,
  profile: UserProfile,
  defaultCurrency: string | null,
  fetchImpl: typeof fetch = fetch
): Promise<{ nextRevision: number }> {
  const now = new Date().toISOString()
  return executeTursoWriteTransaction(
    config,
    [
      {
        sql: `INSERT INTO _trace_meta (key, value, updated_at)
              VALUES ('profile', ?, ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        args: [JSON.stringify(profile), now],
      },
      {
        sql: `INSERT INTO _trace_meta (key, value, updated_at)
              VALUES ('defaultCurrency', ?, ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        args: [JSON.stringify(defaultCurrency), now],
      },
    ],
    fetchImpl
  )
}

export async function pushChatMessagesToTurso(
  config: TursoConfig,
  messages: ChatMessage[],
  fetchImpl: typeof fetch = fetch
): Promise<{ nextRevision: number }> {
  const stmts: TursoStatement[] = [{ sql: `DELETE FROM _trace_chat_messages` }]
  messages.forEach((msg, idx) => {
    stmts.push({
      sql: `INSERT INTO _trace_chat_messages (id, seq, payload, created_at) VALUES (?, ?, ?, ?)`,
      args: [msg.id, idx, JSON.stringify(msg), msg.createdAt],
    })
  })
  return executeTursoWriteTransaction(config, stmts, fetchImpl)
}

/* ============================================================================
 * ZERO-KNOWLEDGE E2EE APPEND-ONLY WAL + ROLLING CHECKPOINTS (v2)
 * ==========================================================================*/

export interface TursoWalStatus {
  hasWal: boolean
  hasLegacyV1Vault: boolean
  latestCheckpointSeq: number
  headSeq: number
  opsSinceCheckpoint: number
  legacyTables: string[]
}

/**
 * Fast (~30ms) head inspection of the remote Turso database.
 */
export async function inspectTursoWalStatus(
  config: TursoConfig,
  fetchImpl: typeof fetch = fetch
): Promise<TursoWalStatus> {
  const [tblRes] = await executeTursoPipeline(
    config,
    [
      {
        sql: `SELECT name FROM sqlite_master
              WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
      },
    ],
    fetchImpl
  )

  const tableNames = tblRes.rows.map((r) => String(r.name ?? "")).filter(Boolean)
  const hasCkptTable = tableNames.includes("_trace_vault_checkpoints")
  const hasOpsTable = tableNames.includes("_trace_vault_ops")
  const hasLegacyV1Table = tableNames.includes("_trace_vault")
  const legacyTables = tableNames.filter((n) => !E2EE_WAL_TABLES.has(n))

  let hasLegacyV1Vault = false
  if (hasLegacyV1Table) {
    const [v1Res] = await executeTursoPipeline(
      config,
      [{ sql: `SELECT COUNT(*) AS cnt FROM _trace_vault WHERE id = 'main'` }],
      fetchImpl
    )
    hasLegacyV1Vault = Number(v1Res.rows[0]?.cnt ?? 0) > 0
  }

  if (!hasCkptTable || !hasOpsTable) {
    return {
      hasWal: false,
      hasLegacyV1Vault,
      latestCheckpointSeq: 0,
      headSeq: 0,
      opsSinceCheckpoint: 0,
      legacyTables,
    }
  }

  const [ckptRes, opRes] = await executeTursoPipeline(
    config,
    [
      { sql: `SELECT COALESCE(MAX(seq), 0) AS max_seq, COUNT(*) AS cnt FROM _trace_vault_checkpoints` },
      { sql: `SELECT COALESCE(MAX(seq), 0) AS max_seq, COUNT(*) AS cnt FROM _trace_vault_ops` },
    ],
    fetchImpl
  )

  const ckptCount = Number(ckptRes.rows[0]?.cnt ?? 0) || 0
  const latestCheckpointSeq = Number(ckptRes.rows[0]?.max_seq ?? 0) || 0
  const maxOpSeq = Number(opRes.rows[0]?.max_seq ?? 0) || 0
  const headSeq = Math.max(latestCheckpointSeq, maxOpSeq)

  let opsSinceCheckpoint = 0
  if (maxOpSeq > latestCheckpointSeq) {
    const [sinceRes] = await executeTursoPipeline(
      config,
      [
        {
          sql: `SELECT COUNT(*) AS cnt FROM _trace_vault_ops WHERE seq > ?`,
          args: [latestCheckpointSeq],
        },
      ],
      fetchImpl
    )
    opsSinceCheckpoint = Number(sinceRes.rows[0]?.cnt ?? 0) || 0
  }

  return {
    hasWal: ckptCount > 0,
    hasLegacyV1Vault,
    latestCheckpointSeq,
    headSeq,
    opsSinceCheckpoint,
    legacyTables,
  }
}

export async function pullLegacyV1VaultFromTurso(
  config: TursoConfig,
  encryptionKey: string,
  fetchImpl: typeof fetch = fetch
): Promise<LegacyV1VaultBundle> {
  const [res] = await executeTursoPipeline(
    config,
    [{ sql: `SELECT payload FROM _trace_vault WHERE id = 'main' LIMIT 1` }],
    fetchImpl
  )
  const payload = res.rows[0]?.payload
  if (typeof payload !== "string") {
    throw new Error("Legacy v1 vault row not found.")
  }
  const plain = await decryptVaultPayload(payload, encryptionKey)
  const parsed = JSON.parse(plain) as LegacyV1VaultBundle
  if (parsed.format !== "trace-e2ee-v1" || typeof parsed.sqliteBase64 !== "string") {
    throw new Error("Invalid legacy v1 encrypted vault.")
  }
  return parsed
}

/**
 * Appends ONE tiny (~300–1500B) AES-256-GCM encrypted delta op into `_trace_vault_ops`.
 * Uses SQLite PRIMARY KEY on `seq` as an atomic optimistic lock against concurrent writes
 * from another device (never overwrites or re-uploads the full database!).
 */
export async function appendEncryptedWalOpToTurso(
  config: TursoConfig,
  op: EncryptedWalOp,
  expectedHeadSeq: number,
  encryptionKey: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ nextSeq: number; encryptedBytes: number }> {
  const encryptedEnvelope = await encryptVaultPayload(JSON.stringify(op), encryptionKey)
  const nextSeq = expectedHeadSeq + 1
  const now = new Date().toISOString()

  try {
    await executeTursoPipeline(
      config,
      [
        { sql: "BEGIN IMMEDIATE" },
        // Guard: fail cleanly if headSeq across checkpoints & ops no longer matches expectedHeadSeq
        {
          sql: `INSERT INTO _trace_vault_ops (seq, payload, created_at)
                SELECT ?, ?, ?
                WHERE MAX(
                  (SELECT COALESCE(MAX(seq), 0) FROM _trace_vault_checkpoints),
                  (SELECT COALESCE(MAX(seq), 0) FROM _trace_vault_ops)
                ) = ?`,
          args: [nextSeq, encryptedEnvelope, now, expectedHeadSeq],
        },
        { sql: "COMMIT" },
      ],
      fetchImpl
    ).then((results) => {
      const insertResult = results[1]
      if (!insertResult || insertResult.affectedRowCount !== 1) {
        throw new Error("WAL_SEQ_CONFLICT")
      }
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (
      msg.includes("WAL_SEQ_CONFLICT") ||
      /UNIQUE constraint failed|PRIMARY KEY/i.test(msg)
    ) {
      throw new Error(
        "Cloud vault was updated from another device (sequence conflict). Syncing latest encrypted changes — please retry."
      )
    }
    throw err
  }

  return {
    nextSeq,
    encryptedBytes: encryptedEnvelope.length,
  }
}

/**
 * Writes a new encrypted checkpoint row into `_trace_vault_checkpoints`, retains the
 * latest `WAL_RETAINED_CHECKPOINTS` encrypted checkpoints as a cloud safety net,
 * compacts superseded ops, and drops any legacy plaintext or v1 tables.
 */
export async function writeEncryptedWalCheckpointToTurso(
  config: TursoConfig,
  bundle: EncryptedCheckpointBundle,
  encryptionKey: string,
  options: {
    expectedHeadSeq?: number | null
    scrubLegacyTables?: boolean
  } = {},
  fetchImpl: typeof fetch = fetch
): Promise<{ nextSeq: number; scrubbedTables: string[] }> {
  const encryptedEnvelope = await encryptVaultPayload(JSON.stringify(bundle), encryptionKey)
  const status = await inspectTursoWalStatus(config, fetchImpl)

  if (
    typeof options.expectedHeadSeq === "number" &&
    status.hasWal &&
    status.headSeq !== options.expectedHeadSeq
  ) {
    throw new Error(
      "Cloud vault was updated from another device (sequence conflict). Syncing latest encrypted changes — please retry."
    )
  }

  const nextSeq = Math.max(status.headSeq, options.expectedHeadSeq ?? 0) + 1
  const now = new Date().toISOString()
  const shouldScrub = options.scrubLegacyTables !== false && status.legacyTables.length > 0

  const stmts: TursoStatement[] = [
    { sql: "PRAGMA foreign_keys = OFF" },
    { sql: "BEGIN IMMEDIATE" },
    ...TURSO_WAL_SCHEMA_STATEMENTS.map((sql) => ({ sql })),
    {
      sql: `INSERT INTO _trace_vault_checkpoints (seq, payload, created_at) VALUES (?, ?, ?)`,
      args: [nextSeq, encryptedEnvelope, now],
    },
    // Compact ops already captured inside this checkpoint
    {
      sql: `DELETE FROM _trace_vault_ops WHERE seq < ?`,
      args: [nextSeq],
    },
    // Keep the last N rolling encrypted checkpoints as cloud time-machine safety net
    {
      sql: `DELETE FROM _trace_vault_checkpoints
            WHERE seq NOT IN (
              SELECT seq FROM _trace_vault_checkpoints ORDER BY seq DESC LIMIT ?
            )`,
      args: [WAL_RETAINED_CHECKPOINTS],
    },
  ]

  if (shouldScrub) {
    for (const tbl of status.legacyTables) {
      stmts.push({ sql: `DROP TABLE IF EXISTS ${quoteIdent(tbl)}` })
    }
  }

  stmts.push({ sql: "COMMIT" }, { sql: "PRAGMA foreign_keys = ON" })
  await executeTursoPipeline(config, stmts, fetchImpl)

  if (shouldScrub) {
    try {
      await executeTursoPipeline(config, [{ sql: "VACUUM" }], fetchImpl)
    } catch {
      // Optional best-effort VACUUM; legacy tables are already dropped
    }
  }

  return {
    nextSeq,
    scrubbedTables: shouldScrub ? status.legacyTables : [],
  }
}

/**
 * Fetches ONLY the missing encrypted ops (`WHERE seq > afterSeq`) — zero checkpoint download!
 */
export async function pullEncryptedWalOpsSince(
  config: TursoConfig,
  afterSeq: number,
  encryptionKey: string,
  fetchImpl: typeof fetch = fetch
): Promise<Array<{ seq: number; op: EncryptedWalOp }>> {
  const [res] = await executeTursoPipeline(
    config,
    [
      {
        sql: `SELECT seq, payload FROM _trace_vault_ops WHERE seq > ? ORDER BY seq ASC`,
        args: [afterSeq],
      },
    ],
    fetchImpl
  )

  const out: Array<{ seq: number; op: EncryptedWalOp }> = []
  for (const row of res.rows) {
    const seq = Number(row.seq ?? 0)
    const payload = String(row.payload ?? "")
    const plain = await decryptVaultPayload(payload, encryptionKey)
    const op = JSON.parse(plain) as EncryptedWalOp
    if (op.format !== "trace-e2ee-op-v2") {
      throw new Error(`Unsupported encrypted WAL op format at seq ${seq}.`)
    }
    out.push({ seq, op })
  }
  return out
}

/**
 * Fetches the latest encrypted checkpoint + any trailing encrypted ops after it
 * (used only on brand-new devices, full pull, or when local device fell behind a checkpoint).
 */
export async function pullLatestEncryptedCheckpointAndOps(
  config: TursoConfig,
  encryptionKey: string,
  fetchImpl: typeof fetch = fetch
): Promise<{
  checkpointSeq: number
  checkpoint: EncryptedCheckpointBundle
  trailingOps: Array<{ seq: number; op: EncryptedWalOp }>
  headSeq: number
}> {
  const [ckptRes] = await executeTursoPipeline(
    config,
    [{ sql: `SELECT seq, payload FROM _trace_vault_checkpoints ORDER BY seq DESC LIMIT 1` }],
    fetchImpl
  )

  const row = ckptRes.rows[0]
  if (!row || typeof row.payload !== "string") {
    throw new Error("No encrypted cloud checkpoint found in Turso.")
  }

  const checkpointSeq = Number(row.seq ?? 0)
  const plain = await decryptVaultPayload(row.payload, encryptionKey)
  const checkpoint = JSON.parse(plain) as EncryptedCheckpointBundle
  if (checkpoint.format !== "trace-e2ee-checkpoint-v2" || typeof checkpoint.sqliteBase64 !== "string") {
    throw new Error("Malformed encrypted checkpoint payload.")
  }

  const trailingOps = await pullEncryptedWalOpsSince(
    config,
    checkpointSeq,
    encryptionKey,
    fetchImpl
  )

  const headSeq =
    trailingOps.length > 0 ? trailingOps[trailingOps.length - 1].seq : checkpointSeq

  return { checkpointSeq, checkpoint, trailingOps, headSeq }
}

export const TURSO_AUDIO_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS _trace_vault_audio (
  id TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
)`

/**
 * Uploads a single voice audio clip on-demand to Turso `_trace_vault_audio`.
 * Encrypted with AES-256-GCM when E2EE key is configured; never bundled into SQLite checkpoints.
 */
export async function uploadVoiceAudioToTurso(
  config: TursoConfig,
  params: {
    id: string
    mimeType: string
    base64Data: string
    createdAt: string
    encryptionKey?: string
  },
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const key = params.encryptionKey?.trim() ?? ""
  const payload = key
    ? await encryptVaultPayload(params.base64Data, key)
    : `plain:${params.base64Data}`

  await executeTursoPipeline(
    config,
    [
      { sql: TURSO_AUDIO_SCHEMA_SQL },
      {
        sql: `INSERT OR REPLACE INTO _trace_vault_audio (id, mime_type, payload, created_at) VALUES (?, ?, ?, ?)`,
        args: [params.id, params.mimeType, payload, params.createdAt],
      },
    ],
    fetchImpl
  )
}

/**
 * Fetches & decrypts a single voice audio clip on-demand when user taps Play on another device.
 */
export async function fetchVoiceAudioFromTurso(
  config: TursoConfig,
  audioId: string,
  encryptionKey?: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ id: string; mimeType: string; base64Data: string; createdAt: string } | null> {
  try {
    const [res] = await executeTursoPipeline(
      config,
      [
        {
          sql: `SELECT id, mime_type, payload, created_at FROM _trace_vault_audio WHERE id = ? LIMIT 1`,
          args: [audioId],
        },
      ],
      fetchImpl
    )
    const row = res.rows[0]
    if (!row || typeof row.payload !== "string") return null
    const rawPayload = row.payload
    let base64Data: string
    if (rawPayload.startsWith("plain:")) {
      base64Data = rawPayload.slice(6)
    } else {
      const key = encryptionKey?.trim() ?? ""
      if (!key) {
        throw new Error("Encryption key is required to play encrypted voice notes from cloud.")
      }
      base64Data = await decryptVaultPayload(rawPayload, key)
    }
    return {
      id: String(row.id),
      mimeType: String(row.mime_type || "audio/webm"),
      base64Data,
      createdAt: String(row.created_at || new Date().toISOString()),
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/no such table/i.test(msg)) return null
    throw err
  }
}

export async function deleteVoiceAudioFromTurso(
  config: TursoConfig,
  ids: string[],
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  if (ids.length === 0) return
  try {
    await executeTursoPipeline(
      config,
      ids.map((id) => ({
        sql: `DELETE FROM _trace_vault_audio WHERE id = ?`,
        args: [id],
      })),
      fetchImpl
    )
  } catch {
    // Ignore if _trace_vault_audio doesn't exist yet
  }
}

export async function clearAllVoiceAudioInTurso(
  config: TursoConfig,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  try {
    await executeTursoPipeline(
      config,
      [{ sql: `DELETE FROM _trace_vault_audio` }],
      fetchImpl
    )
  } catch {
    // Ignore if _trace_vault_audio doesn't exist yet
  }
}

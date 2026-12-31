import { INITIAL_SCHEMA_SQL } from "./schema"
import type { ChatMessage, UserProfile } from "@/types"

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
  // Basic URL validation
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
                AND name NOT IN ('accounts', 'transactions', 'financial_notes', 'audit_log')`,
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

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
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
                WHEN 'financial_notes' THEN 3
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

  // Fetch all rows of every table in one pipelined batch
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
      // ignore corrupted row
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

/**
 * Executes a batch of SQL statements inside an atomic transaction on Turso
 * and increments `_trace_meta.revision` in the same pipeline call.
 */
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

/**
 * Atomically replaces all user tables, metadata, and chat history on Turso
 * from a complete local snapshot (used for initial cloud migration, 1-tap Undo,
 * Backup Import, and Factory Reset).
 */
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

  // Inspect existing remote user tables so any removed tables are dropped cleanly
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

  // Drop existing remote user tables (foreign_keys is OFF outside tx)
  for (const name of remoteTableNames) {
    stmts.push({ sql: `DROP TABLE IF EXISTS ${quoteIdent(name)}` })
  }

  // Recreate tables & insert all rows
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

  // Recreate indexes
  for (const idxSql of payload.indexes) {
    stmts.push({ sql: idxSql })
  }

  // Sync non-secret metadata (NEVER apiKey or tursoAuthToken!)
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

  // Sync chat messages
  stmts.push({ sql: `DELETE FROM _trace_chat_messages` })
  payload.chatMessages.forEach((msg, idx) => {
    stmts.push({
      sql: `INSERT INTO _trace_chat_messages (id, seq, payload, created_at) VALUES (?, ?, ?, ?)`,
      args: [msg.id, idx, JSON.stringify(msg), msg.createdAt],
    })
  })

  // Bump revision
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

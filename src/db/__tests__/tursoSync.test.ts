import path from "node:path"
import initSqlJs, { type Database } from "sql.js"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { MemoryPersistence } from "../persistence"
import { TraceSqliteEngine } from "../sqliteEngine"
import { normalizeTursoHttpUrl, testTursoConnection } from "../tursoSync"
import { executeToolCall } from "@/ai/tools"
import { loadSettings, resetSettingsForTests, updateSettings } from "@/lib/storage"

const wasmPath = path.resolve(process.cwd(), "node_modules/sql.js/dist/sql-wasm.wasm")

/**
 * Creates a realistic in-memory Hrana v2 `/v2/pipeline` mock backed by a genuine
 * SQLite database instance so every Turso SQL request executes for real!
 */
async function createMockTursoServer() {
  const SQL = await initSqlJs({ locateFile: () => wasmPath })
  const remoteDb: Database = new SQL.Database()
  let failNextRequest = false

  function decodeArg(arg: { type: string; value?: unknown }): string | number | null {
    if (!arg || arg.type === "null") return null
    if (arg.type === "integer" || arg.type === "float") return Number(arg.value)
    return String(arg.value ?? "")
  }

  function encodeCell(val: unknown): Record<string, unknown> {
    if (val === null || val === undefined) return { type: "null" }
    if (typeof val === "number") {
      return Number.isInteger(val)
        ? { type: "integer", value: String(val) }
        : { type: "float", value: val }
    }
    return { type: "text", value: String(val) }
  }

  const mockFetch: typeof fetch = async (url, init) => {
    if (failNextRequest) {
      failNextRequest = false
      throw new Error("Simulated mobile network drop")
    }
    const urlStr = String(url)
    if (!urlStr.endsWith("/v2/pipeline")) {
      return new Response("Not Found", { status: 404 })
    }
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization
    if (auth !== "Bearer valid-turso-jwt") {
      return new Response("Unauthorized", { status: 401 })
    }

    const body = JSON.parse(String(init?.body ?? "{}")) as {
      requests: Array<{
        type: "execute" | "close"
        stmt?: { sql: string; args?: Array<{ type: string; value?: unknown }> }
      }>
    }

    const results: Array<Record<string, unknown>> = []
    for (const req of body.requests) {
      if (req.type === "close") {
        results.push({ type: "ok", response: { type: "close" } })
        continue
      }
      const sql = req.stmt?.sql ?? ""
      const args = (req.stmt?.args ?? []).map(decodeArg)
      try {
        const stmt = remoteDb.prepare(sql)
        try {
          if (args.length > 0) stmt.bind(args)
          const cols = stmt.getColumnNames().map((name) => ({ name, decltype: null }))
          const rows: Array<Array<Record<string, unknown>>> = []
          while (stmt.step()) {
            const raw = stmt.get()
            rows.push(raw.map(encodeCell))
          }
          results.push({
            type: "ok",
            response: {
              type: "execute",
              result: {
                cols,
                rows,
                affected_row_count: remoteDb.getRowsModified(),
              },
            },
          })
        } finally {
          stmt.free()
        }
      } catch (err) {
        results.push({
          type: "error",
          error: { message: err instanceof Error ? err.message : String(err) },
        })
      }
    }

    return new Response(JSON.stringify({ results }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })
  }

  return {
    remoteDb,
    mockFetch,
    setFailNext: () => {
      failNextRequest = true
    },
    close: () => remoteDb.close(),
  }
}

describe("Turso Cloud SQLite sync + strict offline read-only mode", () => {
  let server: Awaited<ReturnType<typeof createMockTursoServer>>

  beforeEach(async () => {
    resetSettingsForTests()
    server = await createMockTursoServer()
  })

  afterEach(() => {
    server.close()
  })

  it("normalizes libsql://, wss://, https://, and bare Turso URLs cleanly", () => {
    expect(normalizeTursoHttpUrl("libsql://trace-user.turso.io")).toBe(
      "https://trace-user.turso.io"
    )
    expect(normalizeTursoHttpUrl("wss://trace-user.turso.io/")).toBe(
      "https://trace-user.turso.io"
    )
    expect(normalizeTursoHttpUrl("https://trace-user.turso.io/v2/pipeline")).toBe(
      "https://trace-user.turso.io"
    )
    expect(normalizeTursoHttpUrl("trace-user.turso.io")).toBe("https://trace-user.turso.io")
  })

  it("verifies Turso connectivity and rejects invalid tokens", async () => {
    const ok = await testTursoConnection(
      "libsql://trace-test.turso.io",
      "valid-turso-jwt",
      server.mockFetch
    )
    expect(ok.ok).toBe(true)
    expect(ok.sqliteVersion).toBeTruthy()

    const bad = await testTursoConnection(
      "libsql://trace-test.turso.io",
      "wrong-token",
      server.mockFetch
    )
    expect(bad.ok).toBe(false)
    expect(bad.error).toMatch(/401/)
  })

  it("uploads existing local accounts on first sync to empty Turso DB and restores them on a brand-new device", async () => {
    // Device 1 starts in local-only mode with existing data
    const device1 = new TraceSqliteEngine({
      persistence: new MemoryPersistence(),
      wasmLocateFile: () => wasmPath,
      fetchImpl: server.mockFetch,
    })
    await device1.init()

    const { account } = await device1.createAccount({
      name: "Main Checking",
      account_type: "checking",
      currency: "MAD",
      initial_balance: 4890.56,
      reason: "Initial checking account balance.",
    })
    await device1.executeWriteSql({
      sql: `CREATE TABLE subscriptions (id TEXT PRIMARY KEY, name TEXT NOT NULL, cost REAL NOT NULL)`,
      summary: "Created subscriptions table",
      reason: "Track recurring subscriptions.",
    })
    await device1.executeWriteSql({
      sql: `INSERT INTO subscriptions (id, name, cost) VALUES (?, ?, ?)`,
      params: ["sub_1", "iCloud+", 29],
      summary: "Added iCloud+ subscription",
      reason: "Monthly Apple iCloud+ storage fee.",
    })
    await device1.getPersistence().saveChatMessages([
      {
        id: "m1",
        role: "user",
        content: "My checking balance is 4890.56 dh",
        createdAt: "2026-12-31T12:00:00Z",
      },
    ])

    // Now user enables Turso on Device 1 (preserving existing local accounts!)
    updateSettings({
      tursoUrl: "libsql://trace-test.turso.io",
      tursoAuthToken: "valid-turso-jwt",
      defaultCurrency: "MAD",
      profile: {
        fullName: "Alex",
        gender: "Male",
        dateOfBirth: "2005-01-01",
        dobIsEstimated: true,
      },
    })

    const initialSync = await device1.syncWithCloud("auto")
    expect(initialSync.action).toBe("pushed")
    expect(initialSync.revision).toBe(1)

    // Subsequent online write commits directly through to Turso
    await device1.recordTransaction({
      account_id: account.id,
      type: "expense",
      amount: 90.56,
      category: "Groceries",
      reason: "Supermarket groceries purchase.",
    })
    expect(device1.getAccountById(account.id)?.balance).toBe(4800)

    // Simulate stolen iPhone -> user sets up a BRAND NEW empty Device 2 with the same Turso credentials
    const device2 = new TraceSqliteEngine({
      persistence: new MemoryPersistence(),
      wasmLocateFile: () => wasmPath,
      fetchImpl: server.mockFetch,
    })
    await device2.init()
    expect(device2.listAccounts()).toHaveLength(0)

    const restoreSync = await device2.syncWithCloud("auto")
    expect(restoreSync.action).toBe("pulled")

    const restoredAccounts = device2.listAccounts()
    expect(restoredAccounts).toHaveLength(1)
    expect(restoredAccounts[0].balance).toBe(4800)
    expect(device2.getSchemaInfo().some((t) => t.name === "subscriptions")).toBe(true)
    expect(device2.queryReadOnly(`SELECT * FROM subscriptions`).rowCount).toBe(1)
    expect(await device2.getPersistence().loadChatMessages()).toHaveLength(1)

    // JSON backup strictly excludes both apiKey AND tursoAuthToken!
    updateSettings({ apiKey: "sk-secret-key" })
    const backupStr = JSON.stringify(await device2.exportFullJsonBackup())
    expect(backupStr).not.toContain("valid-turso-jwt")
    expect(backupStr).not.toContain("sk-secret-key")

    device1.close()
    device2.close()
  })

  it("enforces strict offline read-only mode when Cloud Sync is enabled and rolls back failed writes", async () => {
    const engine = new TraceSqliteEngine({
      persistence: new MemoryPersistence(),
      wasmLocateFile: () => wasmPath,
      fetchImpl: server.mockFetch,
    })
    await engine.init()

    updateSettings({
      tursoUrl: "libsql://trace-test.turso.io",
      tursoAuthToken: "valid-turso-jwt",
    })
    await engine.syncWithCloud("auto")

    const { account } = await engine.createAccount({
      name: "Cash Wallet",
      account_type: "cash",
      currency: "MAD",
      initial_balance: 500,
      reason: "Initial cash wallet.",
    })

    // Go OFFLINE -> reads work, ALL writes are strictly blocked!
    engine.setOnlineOverride(false)
    expect(engine.isReadOnlyOffline()).toBe(true)
    expect(engine.getCloudSyncStatus().state).toBe("offline_readonly")

    // Offline reads succeed
    expect(engine.listAccounts()).toHaveLength(1)
    expect(engine.queryReadOnly(`SELECT balance FROM accounts`).rows[0].balance).toBe(500)

    // Offline writes MUST fail
    await expect(
      engine.recordTransaction({
        account_id: account.id,
        type: "expense",
        amount: 50,
        reason: "Offline edit attempt.",
      })
    ).rejects.toThrow(/Offline Read-Only/i)

    await expect(
      engine.executeWriteSql({
        sql: `CREATE TABLE blocked_offline (id TEXT)`,
        summary: "Blocked DDL",
        reason: "Attempted DDL offline.",
      })
    ).rejects.toThrow(/Offline Read-Only/i)

    const profTool = await executeToolCall(
      {
        id: "call_off_prof",
        type: "function",
        function: {
          name: "update_user_profile",
          arguments: JSON.stringify({ full_name: "Blocked Offline" }),
        },
      },
      engine
    )
    expect(profTool.receipt.status).toBe("error")
    expect(profTool.receipt.errorMessage).toMatch(/Offline Read-Only/i)
    expect(loadSettings().profile.fullName).toBeNull()

    // Back ONLINE, simulate mid-flight network drop -> local SQLite MUST roll back cleanly!
    engine.setOnlineOverride(true)
    server.setFailNext()

    await expect(
      engine.recordTransaction({
        account_id: account.id,
        type: "expense",
        amount: 120,
        reason: "Transaction during dropped connection.",
      })
    ).rejects.toThrow(/Cloud sync failed/i)

    // Balance remained untouched at 500!
    expect(engine.getAccountById(account.id)?.balance).toBe(500)

    engine.close()
  })

  it("upgrades plaintext Turso DB to Zero-Knowledge E2EE, scrubs all plaintext tables, and decrypts only with the exact key", async () => {
    // 1. Device 1 starts in plaintext Turso mode
    const iphone = new TraceSqliteEngine({
      persistence: new MemoryPersistence(),
      wasmLocateFile: () => wasmPath,
      fetchImpl: server.mockFetch,
    })
    await iphone.init()

    updateSettings({
      tursoUrl: "libsql://trace-test.turso.io",
      tursoAuthToken: "valid-turso-jwt",
      defaultCurrency: "MAD",
    })
    await iphone.syncWithCloud("auto")

    const { account } = await iphone.createAccount({
      name: "Secret Savings",
      account_type: "savings",
      currency: "MAD",
      initial_balance: 7125.56,
      reason: "Opening balance for confidential savings account.",
    })
    await iphone.getPersistence().saveChatMessages([
      {
        id: "chat_1",
        role: "user",
        content: "My secret balance is 7125.56 MAD",
        createdAt: "2026-12-31T17:00:00Z",
      },
    ])

    // Confirm plaintext accounts table exists on remote Turso before enabling E2EE
    const beforeTables = server.remoteDb
      .exec(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)[0]
      .values.map((r) => String(r[0]))
    expect(beforeTables).toContain("accounts")

    // 2. Enable Zero-Knowledge E2EE on iPhone
    const secretKey = "k7m4-x9p2-r3w8-n6q5-v2t9"
    updateSettings({ tursoEncryptionKey: secretKey })
    const upgradeRes = await iphone.syncWithCloud("auto")

    expect(upgradeRes.action).toBe("pushed")
    expect(upgradeRes.encrypted).toBe(true)
    expect(upgradeRes.scrubbedTables).toContain("accounts")
    expect(upgradeRes.scrubbedTables).toContain("transactions")

    // Verify directly on remote Turso DB: ONLY _trace_vault remains, ZERO plaintext leaks!
    const afterTables = server.remoteDb
      .exec(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)[0]
      .values.map((r) => String(r[0]))
    expect(afterTables).toEqual(["_trace_vault"])

    const rawVaultPayload = String(
      server.remoteDb.exec(`SELECT payload FROM _trace_vault WHERE id = 'main'`)[0].values[0][0]
    )
    expect(rawVaultPayload).toContain('"alg":"AES-256-GCM"')
    expect(rawVaultPayload).not.toContain("Secret Savings")
    expect(rawVaultPayload).not.toContain("7125.56")
    expect(rawVaultPayload).not.toContain("confidential")

    // 3. Mac connects WITHOUT encryption key -> refused (never clobbers vault!)
    const mac = new TraceSqliteEngine({
      persistence: new MemoryPersistence(),
      wasmLocateFile: () => wasmPath,
      fetchImpl: server.mockFetch,
    })
    await mac.init()

    updateSettings({ tursoEncryptionKey: "" })
    await expect(mac.syncWithCloud("auto")).rejects.toThrow(/End-to-End Encrypted/i)

    // 4. Mac enters WRONG key -> refused loudly!
    updateSettings({ tursoEncryptionKey: "wrong-key-9999" })
    await expect(mac.syncWithCloud("auto")).rejects.toThrow(/Incorrect Secret Encryption Key/i)

    // 5. Mac enters EXACT key -> decrypts & restores accounts + chat cleanly!
    updateSettings({ tursoEncryptionKey: secretKey })
    const macSync = await mac.syncWithCloud("auto")
    expect(macSync.action).toBe("pulled")
    expect(macSync.encrypted).toBe(true)
    expect(mac.listAccounts()).toHaveLength(1)
    expect(mac.listAccounts()[0].name).toBe("Secret Savings")
    expect(mac.listAccounts()[0].balance).toBe(7125.56)
    expect(await mac.getPersistence().loadChatMessages()).toHaveLength(1)

    // 6. Optimistic cross-device lock: iPhone writes (+100), stale Mac write fails cleanly without clobbering!
    await iphone.recordTransaction({
      account_id: account.id,
      type: "income",
      amount: 100,
      reason: "Freelance deposit recorded on iPhone.",
    })
    expect(iphone.getAccountById(account.id)?.balance).toBe(7225.56)

    await expect(
      mac.recordTransaction({
        account_id: account.id,
        type: "expense",
        amount: 50,
        reason: "Stale write attempted on Mac before syncing.",
      })
    ).rejects.toThrow(/revision conflict/i)
    // Mac rolled back its local balance cleanly to pre-write 7125.56
    expect(mac.getAccountById(account.id)?.balance).toBe(7125.56)

    // After Mac syncs, it gets iPhone's 7225.56 cleanly!
    await mac.syncWithCloud("auto")
    expect(mac.getAccountById(account.id)?.balance).toBe(7225.56)

    // Backup export NEVER leaks tursoEncryptionKey!
    const backupJson = JSON.stringify(await mac.exportFullJsonBackup())
    expect(backupJson).not.toContain(secretKey)

    iphone.close()
    mac.close()
  })
})

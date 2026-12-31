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

  it("upgrades plaintext Turso DB to E2EE Append-Only WAL, appends tiny ops without full re-uploads, replays incrementally, and guards conflicts", async () => {
    // 1. iPhone starts in plaintext Turso mode
    const iphonePersist = new MemoryPersistence()
    const iphone = new TraceSqliteEngine({
      persistence: iphonePersist,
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

    const beforeTables = server.remoteDb
      .exec(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)[0]
      .values.map((r) => String(r[0]))
    expect(beforeTables).toContain("accounts")

    // 2. Enable Zero-Knowledge E2EE WAL on iPhone -> scrubs all plaintext tables!
    const secretKey = "k7m4-x9p2-r3w8-n6q5-v2t9"
    updateSettings({ tursoEncryptionKey: secretKey })
    const upgradeRes = await iphone.syncWithCloud("auto")

    expect(upgradeRes.action).toBe("pushed")
    expect(upgradeRes.encrypted).toBe(true)
    expect(upgradeRes.scrubbedTables).toContain("accounts")
    expect(upgradeRes.scrubbedTables).toContain("transactions")

    // Remote Turso has ONLY _trace_vault_checkpoints + _trace_vault_ops, ZERO plaintext leaks!
    const afterTables = server.remoteDb
      .exec(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)[0]
      .values.map((r) => String(r[0]))
      .sort()
    expect(afterTables).toEqual(["_trace_vault_checkpoints", "_trace_vault_ops"])

    const rawCkptPayload = String(
      server.remoteDb.exec(`SELECT payload FROM _trace_vault_checkpoints ORDER BY seq DESC LIMIT 1`)[0]
        .values[0][0]
    )
    expect(rawCkptPayload).toContain('"alg":"AES-256-GCM"')
    expect(rawCkptPayload).not.toContain("Secret Savings")
    expect(rawCkptPayload).not.toContain("7125.56")

    // 3. Mac connects WITHOUT key -> refused; WRONG key -> refused; EXACT key -> decrypts checkpoint!
    const macPersist = new MemoryPersistence()
    const mac = new TraceSqliteEngine({
      persistence: macPersist,
      wasmLocateFile: () => wasmPath,
      fetchImpl: server.mockFetch,
    })
    await mac.init()

    updateSettings({ tursoEncryptionKey: "" })
    await expect(mac.syncWithCloud("auto")).rejects.toThrow(/End-to-End Encrypted/i)

    updateSettings({ tursoEncryptionKey: "wrong-key-9999" })
    await expect(mac.syncWithCloud("auto")).rejects.toThrow(/Incorrect Secret Encryption Key/i)

    updateSettings({ tursoEncryptionKey: secretKey })
    const macBootSync = await mac.syncWithCloud("auto")
    expect(macBootSync.action).toBe("pulled")
    expect(mac.listAccounts()[0].balance).toBe(7125.56)
    expect(await mac.getPersistence().loadChatMessages()).toHaveLength(1)

    // 4. iPhone logs 1 income + 1 custom table + 1 new chat message -> ONLY appends tiny ops to _trace_vault_ops (ZERO full checkpoint re-upload!)
    const ckptCountBefore = Number(
      server.remoteDb.exec(`SELECT COUNT(*) FROM _trace_vault_checkpoints`)[0].values[0][0]
    )
    expect(ckptCountBefore).toBe(1)

    await iphone.recordTransaction({
      account_id: account.id,
      type: "income",
      amount: 100,
      reason: "Freelance deposit recorded on iPhone.",
    })
    await iphone.executeWriteSql({
      sql: `CREATE TABLE goals (id TEXT PRIMARY KEY, name TEXT NOT NULL, target REAL NOT NULL)`,
      summary: "Created savings goals table",
      reason: "User wants to track savings targets.",
    })
    const twoMessages = [
      ...(await iphone.getPersistence().loadChatMessages()),
      {
        id: "chat_2",
        role: "assistant" as const,
        content: "Recorded +100.00 MAD and created goals table.",
        createdAt: "2026-12-31T17:05:00Z",
      },
    ]
    await iphone.getPersistence().saveChatMessages(twoMessages)
    await iphone.syncChatMessagesToCloud(twoMessages)

    // Verify NO extra checkpoint was written (still 1), and 3 tiny encrypted ops were appended!
    const ckptCountAfter = Number(
      server.remoteDb.exec(`SELECT COUNT(*) FROM _trace_vault_checkpoints`)[0].values[0][0]
    )
    const opRows = server.remoteDb.exec(`SELECT seq, payload FROM _trace_vault_ops ORDER BY seq ASC`)[0].values
    expect(ckptCountAfter).toBe(1)
    expect(opRows).toHaveLength(3)
    for (const [, payload] of opRows) {
      const str = String(payload)
      expect(str).toContain('"alg":"AES-256-GCM"')
      expect(str).not.toContain("Freelance")
      expect(str).not.toContain("goals")
      expect(str.length).toBeLessThan(3500) // tiny encrypted delta, NOT the whole SQLite DB!
    }

    // 5. Optimistic cross-device lock: stale Mac attempt before syncing fails cleanly & rolls back!
    await expect(
      mac.recordTransaction({
        account_id: account.id,
        type: "expense",
        amount: 50,
        reason: "Stale write attempted on Mac before syncing.",
      })
    ).rejects.toThrow(/sequence conflict/i)
    expect(mac.getAccountById(account.id)?.balance).toBe(7125.56)

    // 6. Mac runs incremental sync -> replays ONLY the 3 encrypted WAL ops (no checkpoint re-download!)
    const incSync = await mac.syncWithCloud("auto")
    expect(incSync.action).toBe("pulled")
    expect(incSync.incrementalOpsReplayed).toBe(3)
    expect(mac.getAccountById(account.id)?.balance).toBe(7225.56)
    expect(mac.getSchemaInfo().some((t) => t.name === "goals")).toBe(true)
    expect(await mac.getPersistence().loadChatMessages()).toHaveLength(2)

    // 7. Reopening Mac from persisted IndexedDB remembers syncedSeq -> ZERO bytes downloaded!
    mac.close()
    const macReloaded = new TraceSqliteEngine({
      persistence: macPersist,
      wasmLocateFile: () => wasmPath,
      fetchImpl: server.mockFetch,
    })
    await macReloaded.init()
    const reloadSync = await macReloaded.syncWithCloud("auto")
    expect(reloadSync.action).toBe("up_to_date")
    expect(reloadSync.incrementalOpsReplayed).toBe(0)

    // Backup export NEVER leaks tursoEncryptionKey!
    const backupJson = JSON.stringify(await macReloaded.exportFullJsonBackup())
    expect(backupJson).not.toContain(secretKey)

    // 8. Multi-channel chat sync + single-channel clear (deletedIds) + lazy debts table sync
    await iphone.manageDebt({
      action: "create",
      person: "Youssef",
      direction: "owed_to_me",
      amount: 200,
      currency: "MAD",
      reason: "Lent 200 MAD to Youssef.",
    })
    const multiChannelMsgs = [
      ...(await iphone.getPersistence().loadChatMessages()),
      {
        id: "calc_1",
        channelId: "calculator" as const,
        role: "user" as const,
        content: "100 + 25%",
        createdAt: "2026-12-31T17:10:00Z",
      },
      {
        id: "calc_2",
        channelId: "calculator" as const,
        role: "assistant" as const,
        content: "125",
        createdAt: "2026-12-31T17:10:01Z",
      },
    ]
    await iphone.getPersistence().saveChatMessages(multiChannelMsgs)
    await iphone.syncChatMessagesToCloud(multiChannelMsgs)

    // Sync to Mac -> sees debt + all 4 messages across channels
    await macReloaded.syncWithCloud("auto")
    expect(macReloaded.listDebts("open")).toHaveLength(1)
    expect(macReloaded.listDebts("open")[0].person).toBe("Youssef")
    expect(await macReloaded.getPersistence().loadChatMessages()).toHaveLength(4)

    // Clear ONLY Calculator channel on iPhone -> Accountant messages remain intact on Mac!
    const onlyAccountant = multiChannelMsgs.filter((m) => (m.channelId ?? "accountant") !== "calculator")
    await iphone.getPersistence().saveChatMessages(onlyAccountant)
    await iphone.syncChatMessagesToCloud(onlyAccountant)

    await macReloaded.syncWithCloud("auto")
    const macMsgsAfterClear = await macReloaded.getPersistence().loadChatMessages()
    expect(macMsgsAfterClear).toHaveLength(2)
    expect(macMsgsAfterClear.every((m) => (m.channelId ?? "accountant") === "accountant")).toBe(true)

    iphone.close()
    macReloaded.close()
  })
})

import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import initBrowserSqlJs from "sql.js/dist/sql-wasm-browser.js"
import { MemoryPersistence } from "../persistence"
import { TraceSqliteEngine } from "../sqliteEngine"
import { resetSettingsForTests, updateSettings } from "@/lib/storage"

const wasmPath = path.resolve(process.cwd(), "node_modules/sql.js/dist/sql-wasm.wasm")

describe("TraceSqliteEngine (sql.js + snapshots + guardrails)", () => {
  let engine: TraceSqliteEngine

  beforeEach(async () => {
    resetSettingsForTests()
    engine = new TraceSqliteEngine({
      persistence: new MemoryPersistence(),
      wasmLocateFile: () => wasmPath,
    })
    await engine.init()
  })

  afterEach(() => {
    engine.close()
  })

  it("bootstraps clean core finance schema with zero personal data", () => {
    const schema = engine.getSchemaInfo()
    const names = schema.map((t) => t.name)
    expect(names).toEqual(["accounts", "transactions", "debts", "financial_notes", "audit_log"])
    expect(engine.listAccounts()).toHaveLength(0)
    expect(engine.listTransactions()).toHaveLength(0)
  })

  it("creates accounts atomically with opening balance, transactions, and exact decimal arithmetic", async () => {
    const { account, openingTransaction } = await engine.createAccount({
      name: "Bank Passbook Savings",
      institution: "Sample National Bank",
      account_type: "passbook",
      currency: "MAD",
      initial_balance: 2000.1,
      reason: "Opening balance for new bank passbook savings account.",
    })

    expect(account.balance).toBe(2000.1)
    expect(openingTransaction?.type).toBe("opening_balance")

    const tx = await engine.recordTransaction({
      account_id: account.id,
      type: "income",
      amount: 0.2,
      category: "Interest",
      reason: "Passbook interest credit.",
    })
    expect(tx.balanceAfter).toBe(2000.3)

    const exp = await engine.recordTransaction({
      account_id: account.id,
      type: "expense",
      amount: 150.3,
      category: "Utilities",
      reason: "Monthly electricity bill payment.",
    })
    expect(exp.balanceAfter).toBe(1850)
  })

  it("enforces strict reconciliation confirmation and mandatory paraphrased audit reasons", async () => {
    const { account } = await engine.createAccount({
      name: "Main Cash",
      account_type: "cash",
      currency: "MAD",
      initial_balance: 500,
      reason: "Initial cash wallet opening balance.",
    })

    // Must reject reconciliation without explicit user_confirmed_unexplained=true
    await expect(
      engine.recordTransaction({
        account_id: account.id,
        type: "reconciliation_adjustment",
        amount: -40,
        reason: "Unexplained cash balance discrepancy.",
      })
    ).rejects.toThrow(/STRICT ACCOUNTANT RULE VIOLATION/i)

    // Must reject empty audit reason
    await expect(
      engine.recordTransaction({
        account_id: account.id,
        type: "expense",
        amount: 20,
        reason: "   ",
      })
    ).rejects.toThrow(/audit reason/i)

    // Succeeds once user explicitly confirms unexplained difference
    const rec = await engine.recordTransaction({
      account_id: account.id,
      type: "reconciliation_adjustment",
      amount: -40,
      user_confirmed_unexplained: true,
      reason: "User-confirmed unexplained cash variance after discrepancy review.",
    })
    expect(rec.balanceAfter).toBe(460)
  })

  it("supports same-currency and cross-currency transfers atomically", async () => {
    const cash = (
      await engine.createAccount({
        name: "Cash MAD",
        account_type: "cash",
        currency: "MAD",
        initial_balance: 1000,
        reason: "Opening cash balance.",
      })
    ).account

    const bank = (
      await engine.createAccount({
        name: "Bank EUR",
        account_type: "checking",
        currency: "EUR",
        initial_balance: 100,
        reason: "Opening EUR account balance.",
      })
    ).account

    await expect(
      engine.recordTransfer({
        from_account_id: cash.id,
        to_account_id: bank.id,
        amount: 500,
        reason: "Attempted FX transfer missing destination amount.",
      })
    ).rejects.toThrow(/destination_amount/i)

    const xfer = await engine.recordTransfer({
      from_account_id: cash.id,
      to_account_id: bank.id,
      amount: 500,
      destination_amount: 46.25,
      reason: "Converted 500 MAD cash into 46.25 EUR bank deposit.",
    })

    expect(xfer.fromAccount.balance).toBe(500)
    expect(xfer.toAccount.balance).toBe(146.25)
  })

  it("supports dynamic AI DDL/DML, blocks unsafe queries, and restores cleanly via 1-tap Undo", async () => {
    const ddl = await engine.executeWriteSql({
      sql: `CREATE TABLE subscriptions (
        id TEXT PRIMARY KEY,
        service TEXT NOT NULL,
        monthly_cost REAL NOT NULL,
        currency TEXT NOT NULL
      )`,
      summary: "Created custom subscriptions table",
      reason: "User began tracking recurring monthly subscriptions.",
    })

    expect(engine.getSchemaInfo().some((t) => t.name === "subscriptions" && !t.isCore)).toBe(true)

    await engine.executeWriteSql({
      sql: `INSERT INTO subscriptions (id, service, monthly_cost, currency) VALUES (?, ?, ?, ?)`,
      params: ["sub_1", "Cloud Storage", 29, "MAD"],
      summary: "Added Cloud Storage subscription",
      reason: "Recorded monthly cloud storage recurring charge.",
    })

    const rows = engine.queryReadOnly(`SELECT * FROM subscriptions`)
    expect(rows.rowCount).toBe(1)

    // Read-only guard rejects mutating SQL
    expect(() => engine.queryReadOnly(`DELETE FROM subscriptions`)).toThrow(/read-only/i)

    // Audit log tampering is prohibited
    await expect(
      engine.executeWriteSql({
        sql: `DROP TABLE audit_log`,
        summary: "Drop audit log",
        reason: "Unauthorized attempt",
      })
    ).rejects.toThrow(/audit_log/i)

    // Direct balance overwrite via raw SQL is blocked for AI
    await expect(
      engine.executeWriteSql({
        sql: `UPDATE accounts SET balance = 99999 WHERE id = 'acc_1'`,
        summary: "Overwrite balance",
        reason: "Unauthorized balance overwrite",
      })
    ).rejects.toThrow(/record_transaction/i)

    // 1-tap Undo back to before CREATE TABLE subscriptions removes the table completely!
    await engine.undoSnapshot(ddl.snapshotId)
    expect(engine.getSchemaInfo().some((t) => t.name === "subscriptions")).toBe(false)
  })

  it("atomically deletes a transaction and restores exact account balance", async () => {
    const { account } = await engine.createAccount({
      name: "Wallet",
      account_type: "cash",
      currency: "MAD",
      initial_balance: 300,
      reason: "Opening wallet balance.",
    })
    const { transaction } = await engine.recordTransaction({
      account_id: account.id,
      type: "expense",
      amount: 75.5,
      reason: "Coffee and snacks.",
    })
    expect(engine.getAccountById(account.id)?.balance).toBe(224.5)

    const del = await engine.deleteTransaction(transaction.id, "user")
    expect(del.updatedAccount?.balance).toBe(300)
    expect(engine.listTransactions({ accountId: account.id })).toHaveLength(1) // opening_balance remains
  })

  it("exports/imports .sqlite and full .json backups while strictly excluding apiKey", async () => {
    updateSettings({
      apiKey: "sk-super-secret-do-not-export",
      defaultCurrency: "MAD",
      profile: {
        fullName: "Test User",
        gender: "Male",
        dateOfBirth: "2005-01-01",
        dobIsEstimated: true,
      },
    })

    await engine.createAccount({
      name: "Main Checking",
      account_type: "checking",
      currency: "MAD",
      initial_balance: 4200,
      reason: "Opening checking balance.",
    })

    const jsonBackup = await engine.exportFullJsonBackup()
    const serialized = JSON.stringify(jsonBackup)
    expect(serialized).not.toContain("sk-super-secret-do-not-export")
    expect(jsonBackup.defaultCurrency).toBe("MAD")
    expect(jsonBackup.profile.fullName).toBe("Test User")

    // Wipe DB and re-import from JSON backup
    await engine.factoryResetDatabase()
    expect(engine.listAccounts()).toHaveLength(0)

    await engine.importFullJsonBackup(serialized)
    const restoredAccounts = engine.listAccounts()
    expect(restoredAccounts).toHaveLength(1)
    expect(restoredAccounts[0].balance).toBe(4200)
  })

  it("ships and instantiates sql-wasm-browser.wasm cleanly for browser/PWA builds", async () => {
    const publicBrowserWasm = path.resolve(process.cwd(), "public/wasm/sql-wasm-browser.wasm")
    expect(fs.existsSync(publicBrowserWasm)).toBe(true)

    const wasmBytes = fs.readFileSync(publicBrowserWasm)
    const wasmBinary = wasmBytes.buffer.slice(
      wasmBytes.byteOffset,
      wasmBytes.byteOffset + wasmBytes.byteLength
    )
    const SQL = await initBrowserSqlJs({ wasmBinary })
    const db = new SQL.Database()
    try {
      const res = db.exec("SELECT 1 + 1 AS sum;")
      expect(res[0]?.values?.[0]?.[0]).toBe(2)
    } finally {
      db.close()
    }
  })

  it("normalizes common read-only SQL dialects (ILIKE, NOW(), ::text) and allows write words inside string literals while still blocking writes", async () => {
    const { account } = await engine.createAccount({
      name: "Cash in Hand",
      account_type: "cash",
      currency: "MAD",
      initial_balance: 200,
      reason: "Initial cash before update; drop test.",
    })
    await engine.recordTransaction({
      account_id: account.id,
      type: "expense",
      amount: 10,
      merchant_or_party: "1337 Vending Machine",
      reason: "Predator energy drink purchase.",
    })

    // Postgres ILIKE + ::text cast + NOW() all normalize cleanly in SQLite
    const ilikeRes = engine.queryReadOnly(
      `SELECT merchant_or_party::text AS m, NOW() AS ts FROM transactions WHERE reason ILIKE '%predator%'`
    )
    expect(ilikeRes.rowCount).toBe(1)
    expect(ilikeRes.rows[0].m).toBe("1337 Vending Machine")

    // String literals containing write keywords or semicolons + scalar REPLACE() are permitted
    const literalRes = engine.queryReadOnly(
      `SELECT REPLACE(reason, 'update', 'ok') AS r FROM transactions WHERE reason LIKE '%update; drop%'`
    )
    expect(literalRes.rowCount).toBe(1)

    // Real write statements and multi-statement injections remain strictly blocked
    expect(() => engine.queryReadOnly("DELETE FROM transactions")).toThrow(/read-only/i)
    expect(() => engine.queryReadOnly("SELECT * FROM accounts; DROP TABLE accounts")).toThrow(
      /read-only/i
    )
    expect(() =>
      engine.queryReadOnly("REPLACE INTO accounts (id, name, account_type, currency) VALUES ('x','x','cash','MAD')")
    ).toThrow(/read-only/i)
  })
})

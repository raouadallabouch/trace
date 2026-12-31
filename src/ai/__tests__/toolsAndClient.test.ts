import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { MemoryPersistence } from "@/db/persistence"
import { TraceSqliteEngine } from "@/db/sqliteEngine"
import { buildAccountantSystemPrompt, buildChannelSystemPrompt } from "../systemPrompt"
import { executeToolCall, getToolsForChannel, TRACE_TOOLS } from "../tools"
import { getChannelConfig, TRACE_CHANNELS } from "../channels"
import { runAccountantTurn, testDeepSeekConnection } from "../deepseekClient"
import { loadSettings, resetSettingsForTests, updateSettings } from "@/lib/storage"

const wasmPath = path.resolve(process.cwd(), "node_modules/sql.js/dist/sql-wasm.wasm")

function createSseResponse(chunks: Array<Record<string, unknown>>): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
      }
      controller.enqueue(encoder.encode(`data: [DONE]\n\n`))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  })
}

describe("AI tools, system prompt & DeepSeek SSE multi-turn client", () => {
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

  it("defaults defaultCurrency to null and enforces ask-before-guessing in system prompt", () => {
    const settings = loadSettings()
    expect(settings.defaultCurrency).toBeNull()
    expect(settings.thinkingEnabled).toBe(true)

    const prompt = buildAccountantSystemPrompt({
      settings,
      accounts: engine.listAccounts(),
      schema: engine.getSchemaInfo(),
      now: new Date("2026-12-31T12:00:00Z"),
    })

    expect(prompt).toContain("NOT SET")
    expect(prompt).toContain("NEVER guess or assume")
    expect(prompt).toContain("EXACT DATE & TIME PRECISION")
    expect(prompt).toContain("STRICT BALANCE DISCREPANCY RULE")
    expect(prompt).toContain("PARAPHRASED AUDIT REASONS")
    expect(prompt).toContain("Never expose technical or implementation details")
    expect(prompt).toContain("NEVER use em dashes or emojis")
    expect(prompt).not.toContain("—")

    // Strictly verify ZERO concrete "e.g." / "Example:" bias in system prompt or tool descriptions
    expect(prompt).not.toMatch(/\be\.g\.|Example:/i)
    const toolsText = JSON.stringify(TRACE_TOOLS)
    expect(toolsText).not.toMatch(/\be\.g\.|Example:/i)
  })

  it("syncs user profile (including partial YYYY birth year without -01-01) & confirmed default currency while strictly validating Gender", async () => {
    const okRes = await executeToolCall(
      {
        id: "call_prof_1",
        type: "function",
        function: {
          name: "update_user_profile",
          arguments: JSON.stringify({
            full_name: "Alex Mercer",
            gender: "Male",
            date_of_birth: "2007",
            dob_is_estimated: true,
            default_currency: "dh",
          }),
        },
      },
      engine
    )

    expect(okRes.receipt.status).toBe("success")
    const updated = loadSettings()
    expect(updated.profile.fullName).toBe("Alex Mercer")
    expect(updated.profile.gender).toBe("Male")
    expect(updated.profile.dateOfBirth).toBe("2007")
    expect(updated.profile.dobIsEstimated).toBe(true)
    expect(updated.defaultCurrency).toBe("MAD")

    // Strictly rejects any gender option outside Male / Female / null
    const badGender = await executeToolCall(
      {
        id: "call_prof_2",
        type: "function",
        function: {
          name: "update_user_profile",
          arguments: JSON.stringify({ gender: "Other" }),
        },
      },
      engine
    )
    expect(badGender.receipt.status).toBe("error")
    expect(badGender.receipt.errorMessage).toMatch(/Male.*Female/i)
  })

  it("preserves reasoning_content verbatim across multi-turn DeepSeek tool-calling loops and honors Think toggle", async () => {
    updateSettings({
      apiKey: "sk-test-key",
      thinkingEnabled: true,
    })

    const capturedPayloads: Array<Record<string, unknown>> = []

    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      capturedPayloads.push(body)

      if (capturedPayloads.length === 1) {
        // Round 1: stream reasoning_content + chunked tool_calls args
        return createSseResponse([
          { choices: [{ delta: { reasoning_content: "User wants to create a Cash account with 1500 MAD." } }] },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_create_1",
                      type: "function",
                      function: { name: "create_account", arguments: '{"name":"Main Cash",' },
                    },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      function: {
                        arguments:
                          '"account_type":"cash","currency":"MAD","initial_balance":1500,"reason":"Opening cash balance recorded."}',
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          },
        ])
      }

      // Round 2: final accountant response
      return createSseResponse([
        { choices: [{ delta: { reasoning_content: "Account created cleanly; now ask about default currency." } }] },
        {
          choices: [
            {
              delta: {
                content:
                  "Created **Main Cash** with **1,500.00 MAD**. Would you like me to save **MAD** as your default currency in Settings?",
              },
              finish_reason: "stop",
            },
          ],
        },
      ])
    }

    const result = await runAccountantTurn({
      userInput: "I have 1500 dh in cash",
      priorMessages: [],
      settings: loadSettings(),
      engine,
      fetchImpl: mockFetch,
    })

    expect(capturedPayloads).toHaveLength(2)
    expect(capturedPayloads[0].model).toBe("deepseek-flash")
    expect(capturedPayloads[0].thinking).toEqual({ type: "enabled" })

    // Verify Round 2 request preserved Round 1's reasoning_content verbatim on the assistant message!
    const round2Messages = capturedPayloads[1].messages as Array<Record<string, unknown>>
    const assistantWithTool = round2Messages.find((m) => m.role === "assistant")
    expect(assistantWithTool?.reasoning_content).toBe(
      "User wants to create a Cash account with 1500 MAD."
    )
    expect(Array.isArray(assistantWithTool?.tool_calls)).toBe(true)

    // Verify DB was updated and receipt captured
    expect(engine.listAccounts()).toHaveLength(1)
    expect(engine.listAccounts()[0].balance).toBe(1500)
    expect(result.toolReceipts).toHaveLength(1)
    expect(result.toolReceipts[0].mutatedDb).toBe(true)
    expect(result.content).toContain("MAD")

    // Now test with Think toggled OFF
    updateSettings({ thinkingEnabled: false })
    const nonThinkPayloads: Array<Record<string, unknown>> = []
    await runAccountantTurn({
      userInput: "Yes, save MAD as default",
      priorMessages: [],
      settings: loadSettings(),
      engine,
      fetchImpl: async (_url, init) => {
        nonThinkPayloads.push(JSON.parse(String(init?.body ?? "{}")))
        return createSseResponse([
          { choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] },
        ])
      },
    })
    expect(nonThinkPayloads[0].thinking).toEqual({ type: "disabled" })
  })

  it("verifies DeepSeek /models connectivity check", async () => {
    const res = await testDeepSeekConnection("sk-valid", "https://api.deepseek.com", async () => {
      return new Response(
        JSON.stringify({ data: [{ id: "deepseek-flash" }, { id: "deepseek-v4-pro" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    })
    expect(res.ok).toBe(true)
    expect(res.hasFlashModel).toBe(true)
  })

  it("enforces fixed channel order, shared style rules, and hard read-only tool allowlists for Analyst & Advisor", async () => {
    expect(TRACE_CHANNELS.map((c) => c.id)).toEqual([
      "accountant",
      "calculator",
      "analyst",
      "advisor",
    ])

    const settings = loadSettings()
    for (const ch of ["accountant", "analyst", "advisor"] as const) {
      const prompt = buildChannelSystemPrompt(ch, {
        settings,
        accounts: engine.listAccounts(),
        debts: engine.listDebts(),
        schema: engine.getSchemaInfo(),
        now: new Date("2026-12-31T12:00:00Z"),
      })
      expect(prompt).toContain("Never expose technical or implementation details")
      expect(prompt).toContain("NEVER use em dashes or emojis")
      expect(prompt).not.toContain("—")
      expect(prompt).not.toMatch(/\be\.g\.|Example:/i)
    }

    const analystToolNames = getToolsForChannel("analyst").map((t) => t.function.name)
    const advisorToolNames = getToolsForChannel("advisor").map((t) => t.function.name)
    expect(analystToolNames).toEqual(["calculate", "get_database_schema", "query_sql"])
    expect(advisorToolNames).toEqual(["calculate", "get_database_schema", "query_sql"])

    // Runtime hard allowlist blocks write tools in Analyst/Advisor even if model attempts them
    const blocked = await executeToolCall(
      {
        id: "call_blocked_write",
        type: "function",
        function: {
          name: "create_account",
          arguments: JSON.stringify({
            name: "Should Fail",
            account_type: "cash",
            currency: "MAD",
            reason: "Attempted write from read-only channel.",
          }),
        },
      },
      engine,
      new Date(),
      getChannelConfig("analyst").allowedTools
    )
    expect(blocked.receipt.status).toBe("error")
    expect(blocked.receipt.errorMessage).toMatch(/not permitted/i)
    expect(engine.listAccounts()).toHaveLength(0)
  })

  it("supports full debt & loan lifecycle via manage_debt with atomic account balance sync", async () => {
    const { account: cash } = await engine.createAccount({
      name: "Cash",
      account_type: "cash",
      currency: "MAD",
      initial_balance: 500,
      reason: "Initial cash opening balance.",
    })

    // Borrow 100 MAD into Cash -> debt created (i_owe, 100 remaining) AND Cash increases to 600
    const created = await executeToolCall(
      {
        id: "call_debt_1",
        type: "function",
        function: {
          name: "manage_debt",
          arguments: JSON.stringify({
            action: "create",
            person: "Mohamed",
            direction: "i_owe",
            amount: 100,
            currency: "MAD",
            account_id: cash.id,
            occurred_at: "2026-12-30",
            reason: "Borrowed 100 MAD in cash from Mohamed.",
          }),
        },
      },
      engine
    )
    expect(created.receipt.status).toBe("success")
    expect(created.receipt.mutatedDb).toBe(true)
    expect(engine.getAccountById(cash.id)?.balance).toBe(600)
    expect(engine.listDebts("open")).toHaveLength(1)
    expect(engine.listDebts("open")[0].remaining_amount).toBe(100)

    // Partial repayment of 40 MAD from Cash -> remaining becomes 60, Cash drops to 560
    const repaid = await executeToolCall(
      {
        id: "call_debt_2",
        type: "function",
        function: {
          name: "manage_debt",
          arguments: JSON.stringify({
            action: "repayment",
            person: "Mohamed",
            amount: 40,
            account_id: cash.id,
            reason: "Partial cash repayment of 40 MAD to Mohamed.",
          }),
        },
      },
      engine
    )
    expect(repaid.receipt.status).toBe("success")
    expect(engine.getAccountById(cash.id)?.balance).toBe(560)
    expect(engine.listDebts("open")[0].remaining_amount).toBe(60)

    // Settle remaining 60 MAD from Cash -> status becomes settled, Cash drops to 500
    const settled = await executeToolCall(
      {
        id: "call_debt_3",
        type: "function",
        function: {
          name: "manage_debt",
          arguments: JSON.stringify({
            action: "settle",
            person: "Mohamed",
            account_id: cash.id,
            reason: "Final cash repayment settling remaining balance with Mohamed.",
          }),
        },
      },
      engine
    )
    expect(settled.receipt.status).toBe("success")
    expect(engine.getAccountById(cash.id)?.balance).toBe(500)
    expect(engine.listDebts("open")).toHaveLength(0)
    expect(engine.listDebts("settled")).toHaveLength(1)
  })
})

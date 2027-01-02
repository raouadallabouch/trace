import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { MemoryPersistence } from "@/db/persistence"
import { TraceSqliteEngine } from "@/db/sqliteEngine"
import {
  buildAccountantSystemPrompt,
  buildChannelSystemPrompt,
  DEFAULT_SYSTEM_PROMPT_SECTIONS,
  getEffectiveSystemPromptSection,
  isSystemPromptSectionCustomized,
} from "../systemPrompt"
import { executeToolCall, getToolsForChannel, TRACE_TOOLS } from "../tools"
import { getChannelConfig, TRACE_CHANNELS } from "../channels"
import { runAccountantTurn, testDeepSeekConnection } from "../deepseekClient"
import { addTokenUsage, loadSettings, resetSettingsForTests, updateSettings } from "@/lib/storage"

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

  it("defaults defaultCurrency to null, disables thinking mode, and strips deepseek-v4-pro back to deepseek-flash", () => {
    const settings = loadSettings()
    expect(settings.defaultCurrency).toBeNull()
    expect(settings.thinkingEnabled).toBe(false)
    expect(settings.model).toBe("deepseek-flash")

    const coerced = updateSettings({ model: "deepseek-v4-pro", thinkingEnabled: true })
    expect(coerced.model).toBe("deepseek-flash")
    expect(coerced.thinkingEnabled).toBe(false)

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
    expect(prompt).toContain("NEVER ask the user in chat text to confirm")
    expect(prompt).toContain("NEVER use em dashes or emojis")
    expect(prompt).toContain(DEFAULT_SYSTEM_PROMPT_SECTIONS.shared)
    expect(prompt).toContain(DEFAULT_SYSTEM_PROMPT_SECTIONS.accountant)
    expect(prompt).not.toContain("—")

    // Verify user overrides replace built-in sections directly and reset restores live defaults
    const customizedSettings = updateSettings({
      systemPromptOverrides: {
        shared: "CUSTOM SHARED CORE RULE",
        analyst: "CUSTOM ANALYST CORE RULE",
      },
    })
    expect(isSystemPromptSectionCustomized("shared", customizedSettings.systemPromptOverrides)).toBe(true)
    expect(isSystemPromptSectionCustomized("accountant", customizedSettings.systemPromptOverrides)).toBe(false)
    expect(getEffectiveSystemPromptSection("shared", customizedSettings.systemPromptOverrides)).toBe(
      "CUSTOM SHARED CORE RULE"
    )

    const customAnalystPrompt = buildChannelSystemPrompt("analyst", {
      settings: customizedSettings,
      accounts: engine.listAccounts(),
      schema: engine.getSchemaInfo(),
      now: new Date("2026-12-31T12:00:00Z"),
    })
    expect(customAnalystPrompt).toContain("CUSTOM SHARED CORE RULE")
    expect(customAnalystPrompt).toContain("CUSTOM ANALYST CORE RULE")
    expect(customAnalystPrompt).not.toContain(DEFAULT_SYSTEM_PROMPT_SECTIONS.analyst)

    const resetSettings = updateSettings({
      systemPromptOverrides: { shared: null, analyst: null },
    })
    expect(isSystemPromptSectionCustomized("shared", resetSettings.systemPromptOverrides)).toBe(false)
    expect(getEffectiveSystemPromptSection("analyst", resetSettings.systemPromptOverrides)).toBe(
      DEFAULT_SYSTEM_PROMPT_SECTIONS.analyst
    )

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

  it("runs multi-turn DeepSeek Flash tool-calling loops with thinking disabled", async () => {
    updateSettings({
      apiKey: "sk-test-key",
    })

    const capturedPayloads: Array<Record<string, unknown>> = []

    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      capturedPayloads.push(body)

      if (capturedPayloads.length === 1) {
        return createSseResponse([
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

      return createSseResponse([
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
    expect(capturedPayloads[0].thinking).toEqual({ type: "disabled" })
    expect(capturedPayloads[1].thinking).toEqual({ type: "disabled" })

    const round2Messages = capturedPayloads[1].messages as Array<Record<string, unknown>>
    const assistantWithTool = round2Messages.find((m) => m.role === "assistant")
    expect(Array.isArray(assistantWithTool?.tool_calls)).toBe(true)

    // Verify DB was updated and receipt captured
    expect(engine.listAccounts()).toHaveLength(1)
    expect(engine.listAccounts()[0].balance).toBe(1500)
    expect(result.toolReceipts).toHaveLength(1)
    expect(result.toolReceipts[0].mutatedDb).toBe(true)
    expect(result.content).toContain("MAD")
  })

  it("verifies DeepSeek /models connectivity check", async () => {
    const res = await testDeepSeekConnection("sk-valid", "https://api.deepseek.com", async () => {
      return new Response(
        JSON.stringify({ data: [{ id: "deepseek-flash" }] }),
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
      expect(prompt).toContain("STRICT ROLE SCOPE")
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

  it("gates all AI write/delete operations behind authorizeWriteBatch and blocks DB mutations when declined", async () => {
    const { account: cash } = await engine.createAccount({
      name: "Cash in Hand",
      account_type: "cash",
      currency: "MAD",
      initial_balance: 300,
      reason: "Initial cash.",
    })

    let round = 0
    const declinedFetch: typeof fetch = async () => {
      round++
      if (round === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_del_1",
                      type: "function",
                      function: {
                        name: "record_transaction",
                        arguments: JSON.stringify({
                          account_id: cash.id,
                          type: "expense",
                          amount: 50,
                          reason: "Test expense requiring passkey approval.",
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: "Understood, nothing was changed.",
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    }

    const seenActions: Array<{ label: string; summary: string }> = []
    const declinedTurn = await runAccountantTurn({
      channelId: "accountant",
      userInput: "Spend 50 MAD",
      priorMessages: [],
      settings: { ...loadSettings(), apiKey: "sk-test-key" },
      engine,
      fetchImpl: declinedFetch,
      authorizeWriteBatch: async (actions) => {
        seenActions.push(...actions.map((a) => ({ label: a.label, summary: a.summary })))
        return { approved: false, reason: "Declined by user." }
      },
    })

    expect(seenActions).toHaveLength(1)
    expect(seenActions[0].label).toBe("Expense")
    expect(seenActions[0].summary).toContain("Cash in Hand")
    expect(seenActions[0].summary).not.toContain(cash.id)
    // Balance MUST stay untouched when declined
    expect(engine.getAccountById(cash.id)?.balance).toBe(300)
    expect(declinedTurn.content).toContain("nothing was changed")

    // Now test approval -> executes cleanly and deducts 50 MAD
    round = 0
    await runAccountantTurn({
      channelId: "accountant",
      userInput: "Spend 50 MAD",
      priorMessages: [],
      settings: { ...loadSettings(), apiKey: "sk-test-key" },
      engine,
      fetchImpl: declinedFetch,
      authorizeWriteBatch: async () => ({ approved: true }),
    })
    expect(engine.getAccountById(cash.id)?.balance).toBe(250)
  })

  it("supports selective AI memory lifecycle (add/update/delete), gates it behind approval, and injects memories + custom instructions into all AI channels", async () => {
    const addRes = await executeToolCall(
      {
        id: "call_mem_1",
        type: "function",
        function: {
          name: "manage_memory",
          arguments: JSON.stringify({
            action: "add",
            category: "Study",
            content: "Computer science student living off-campus.",
            reason: "Explains student budget rhythm.",
          }),
        },
      },
      engine
    )
    expect(addRes.receipt.status).toBe("success")
    const afterAdd = loadSettings()
    expect(afterAdd.aiMemories).toHaveLength(1)
    const memId = afterAdd.aiMemories[0].id

    // Verify memories & custom instructions appear in Accountant, Analyst, and Advisor prompts
    const customSettings = {
      ...afterAdd,
      customInstructions: "Always highlight savings rate at the end.",
    }
    for (const ch of ["accountant", "analyst", "advisor"] as const) {
      const prompt = buildChannelSystemPrompt(ch, {
        settings: customSettings,
        accounts: engine.listAccounts(),
        debts: engine.listDebts(),
        schema: engine.getSchemaInfo(),
        now: new Date("2027-01-01T12:00:00Z"),
      })
      expect(prompt).toContain("Computer science student living off-campus.")
      expect(prompt).toContain("Always highlight savings rate at the end.")
      expect(prompt).not.toContain("—")
    }

    // Update memory
    const updRes = await executeToolCall(
      {
        id: "call_mem_2",
        type: "function",
        function: {
          name: "manage_memory",
          arguments: JSON.stringify({
            action: "update",
            memory_id: memId,
            category: "Work",
            content: "Software engineering intern with monthly stipend.",
          }),
        },
      },
      engine
    )
    expect(updRes.receipt.status).toBe("success")
    expect(loadSettings().aiMemories[0].content).toBe(
      "Software engineering intern with monthly stipend."
    )

    // Delete memory
    const delRes = await executeToolCall(
      {
        id: "call_mem_3",
        type: "function",
        function: {
          name: "manage_memory",
          arguments: JSON.stringify({
            action: "delete",
            memory_id: memId,
          }),
        },
      },
      engine
    )
    expect(delRes.receipt.status).toBe("success")
    expect(loadSettings().aiMemories).toHaveLength(0)
  })

  it("pre-blocks direct accounts.balance SQL writes before prompting user, deletes transactions atomically via delete_transaction, and marks declined writes as declined instead of error", async () => {
    const { account: cash } = await engine.createAccount({
      name: "Cash in Hand",
      account_type: "cash",
      currency: "MAD",
      initial_balance: 215,
      reason: "Initial cash balance.",
    })
    const { transaction: addedTx } = await engine.recordTransaction({
      account_id: cash.id,
      type: "income",
      amount: 1,
      reason: "Found 1 MAD coin.",
    })
    expect(engine.getAccountById(cash.id)?.balance).toBe(216)

    // Round 1: model mistakenly attempts direct UPDATE accounts SET balance via execute_sql_write
    // Round 2: after silent guard rejection (ZERO user approval prompt!), model uses delete_transaction
    let round = 0
    const selfCorrectingFetch: typeof fetch = async () => {
      round++
      if (round === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_bad_sql",
                      type: "function",
                      function: {
                        name: "execute_sql_write",
                        arguments: JSON.stringify({
                          sql: `UPDATE accounts SET balance = 215 WHERE id = '${cash.id}'`,
                          summary: "Revert cash balance",
                          reason: "Reverting previous addition.",
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      if (round === 2) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_del_tx",
                      type: "function",
                      function: {
                        name: "delete_transaction",
                        arguments: JSON.stringify({
                          transaction_id: addedTx.id,
                          reason: "Reverted the 1.00 MAD addition per user request.",
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: "Removed the 1.00 MAD entry. Cash in Hand is back to 215.00 MAD.",
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    }

    let promptCount = 0
    const approvedTurn = await runAccountantTurn({
      channelId: "accountant",
      userInput: "Undo that 1 MAD addition",
      priorMessages: [],
      settings: { ...loadSettings(), apiKey: "sk-test-key" },
      engine,
      fetchImpl: selfCorrectingFetch,
      authorizeWriteBatch: async (actions) => {
        promptCount++
        expect(actions).toHaveLength(1)
        expect(actions[0].label).toBe("Delete transaction")
        expect(actions[0].destructive).toBe(true)
        expect(actions[0].meta?.balanceBefore).toContain("216.00")
        expect(actions[0].meta?.balanceAfter).toContain("215.00")
        return { approved: true }
      },
    })

    // User was prompted ONLY ONCE (for delete_transaction), NEVER for the blocked SQL attempt
    expect(promptCount).toBe(1)
    expect(engine.getAccountById(cash.id)?.balance).toBe(215)
    // User-visible receipts contain ZERO technical SQL error leaks
    expect(approvedTurn.toolReceipts.some((r) => /execute_sql_write|accounts\.balance/i.test(r.summary + (r.errorMessage ?? "")))).toBe(false)
    expect(approvedTurn.toolReceipts.some((r) => r.status === "error")).toBe(false)

    // Verify declining a write produces status="declined" (NOT "error")
    let declineRound = 0
    const declineTurn = await runAccountantTurn({
      channelId: "accountant",
      userInput: "Spend 10 MAD",
      priorMessages: [],
      settings: { ...loadSettings(), apiKey: "sk-test-key" },
      engine,
      fetchImpl: async () => {
        declineRound++
        if (declineRound === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "tool_calls",
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "call_exp_decline",
                        type: "function",
                        function: {
                          name: "record_transaction",
                          arguments: JSON.stringify({
                            account_id: cash.id,
                            type: "expense",
                            amount: 10,
                            reason: "Snack expense.",
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        }
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: "Nothing changed." } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      },
      authorizeWriteBatch: async () => ({ approved: false }),
    })

    expect(declineTurn.toolReceipts).toHaveLength(1)
    expect(declineTurn.toolReceipts[0].status).toBe("declined")
    expect(declineTurn.toolReceipts[0].errorMessage).toBeUndefined()
  })

  it("defaults showTokenUsage to false, requests SSE include_usage, sums usage across tool-call rounds, and accumulates totals", async () => {
    const initial = loadSettings()
    expect(initial.showTokenUsage).toBe(false)
    expect(initial.tokenUsageTotals).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    })

    updateSettings({ apiKey: "sk-test-usage" })
    const capturedBodies: Array<Record<string, unknown>> = []
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      capturedBodies.push(body)

      if (capturedBodies.length === 1) {
        return createSseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_calc_u",
                      type: "function",
                      function: {
                        name: "calculate",
                        arguments: JSON.stringify({ operation: "evaluate", expression: "20 + 5" }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          },
          {
            choices: [],
            usage: { prompt_tokens: 410, completion_tokens: 25, total_tokens: 435 },
          },
        ])
      }

      return createSseResponse([
        {
          choices: [{ delta: { content: "25." }, finish_reason: "stop" }],
        },
        {
          choices: [],
          usage: { prompt_tokens: 460, completion_tokens: 8, total_tokens: 468 },
        },
      ])
    }

    const turn = await runAccountantTurn({
      userInput: "What is 20 + 5?",
      priorMessages: [],
      settings: loadSettings(),
      engine,
      fetchImpl: mockFetch,
    })

    expect(capturedBodies).toHaveLength(2)
    expect(capturedBodies[0].stream_options).toEqual({ include_usage: true })
    expect(turn.tokenUsage).toEqual({
      promptTokens: 870,
      completionTokens: 33,
      totalTokens: 903,
    })

    const afterAdd = addTokenUsage(turn.tokenUsage!)
    expect(afterAdd.tokenUsageTotals).toEqual({
      promptTokens: 870,
      completionTokens: 33,
      totalTokens: 903,
    })
    expect(afterAdd.showTokenUsage).toBe(false)
  })

  it("omits IANA city timezone names from system prompt, enforces formal MSA and no location guessing, and supports update_custom_instructions", async () => {
    const prompt = buildAccountantSystemPrompt({
      settings: loadSettings(),
      accounts: engine.listAccounts(),
      schema: engine.getSchemaInfo(),
      now: new Date("2027-01-01T17:39:00Z"),
    })
    expect(prompt).toMatch(/UTC[+-]\d{2}:\d{2}/)
    expect(prompt).not.toMatch(/\((?:Africa|America|Europe|Asia|Australia|Pacific)\//)
    expect(prompt).toContain("NEVER use any regional or colloquial dialect")
    expect(prompt).toContain("NEVER infer, guess, or mention the user's city, country")

    const append1 = await executeToolCall(
      {
        id: "call_inst_1",
        type: "function",
        function: {
          name: "update_custom_instructions",
          arguments: JSON.stringify({
            action: "append",
            instructions: "Use English for all settings, instructions, and record labels.",
            reason: "User requested English labels.",
          }),
        },
      },
      engine
    )
    expect(append1.receipt.status).toBe("success")
    expect(loadSettings().customInstructions).toContain(
      "Use English for all settings, instructions, and record labels."
    )

    const cleared = await executeToolCall(
      {
        id: "call_inst_2",
        type: "function",
        function: {
          name: "update_custom_instructions",
          arguments: JSON.stringify({ action: "clear" }),
        },
      },
      engine
    )
    expect(cleared.receipt.status).toBe("success")
    expect(loadSettings().customInstructions).toBe("")
  })

  it("silently lets the model self-correct internal read-only lookup/calc errors without showing red error cards to non-technical users", async () => {
    let round = 0
    const retryFetch: typeof fetch = async () => {
      round++
      if (round === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_bad_read",
                      type: "function",
                      function: {
                        name: "query_sql",
                        arguments: JSON.stringify({
                          sql: "SELECT nonexistent_col FROM transactions",
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      if (round === 2) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_good_read",
                      type: "function",
                      function: {
                        name: "query_sql",
                        arguments: JSON.stringify({
                          sql: "SELECT * FROM transactions LIMIT 5",
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "How much did it cost?" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    }

    const turn = await runAccountantTurn({
      userInput: "I bought a drink",
      priorMessages: [],
      settings: { ...loadSettings(), apiKey: "sk-test-retry" },
      engine,
      fetchImpl: retryFetch,
    })

    expect(turn.content).toBe("How much did it cost?")
    // Only the successful check shows up — zero alarming red error cards for internal read retries
    expect(turn.toolReceipts).toHaveLength(1)
    expect(turn.toolReceipts[0].status).toBe("success")
  })

  it("pre-validates incomplete mutating tool calls (like manage_debt without person) BEFORE prompting the user and without showing red error cards", async () => {
    let round = 0
    const missingPersonFetch: typeof fetch = async () => {
      round++
      if (round === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_debt_missing_person",
                      type: "function",
                      function: {
                        name: "manage_debt",
                        arguments: JSON.stringify({
                          action: "create",
                          direction: "owed_to_me",
                          amount: 30,
                          currency: "MAD",
                          reason: "Lent 30 MAD to friend.",
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: "What is your friend's name so I can record the 30 MAD owed to you?",
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    }

    let promptCount = 0
    const turn = await runAccountantTurn({
      channelId: "accountant",
      userInput: "I lent my friend 30 MAD",
      priorMessages: [],
      settings: { ...loadSettings(), apiKey: "sk-test-debt-preval" },
      engine,
      fetchImpl: missingPersonFetch,
      authorizeWriteBatch: async () => {
        promptCount++
        return { approved: true }
      },
    })

    // User is NEVER prompted for approval/Touch ID on an incomplete tool call
    expect(promptCount).toBe(0)
    // ZERO red error cards shown in Actions!
    expect(turn.toolReceipts).toHaveLength(0)
    expect(turn.content).toContain("friend's name")
  })
})

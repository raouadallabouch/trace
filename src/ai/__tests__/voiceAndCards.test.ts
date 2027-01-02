import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { MemoryPersistence } from "@/db/persistence"
import { TraceSqliteEngine } from "@/db/sqliteEngine"
import {
  buildGeminiTranscriptionConfig,
  detectAudioMimeTypeFromBytes,
  extractGeminiTranscriptText,
  formatVoicePromptForAi,
  GEMINI_TRANSCRIBE_MODEL,
  normalizeAudioMimeType,
  transcribeVoiceAudio,
} from "../geminiTranscribe"
import { buildRichCardsForTurn, shouldHideActionsTraceBar } from "../richCards"
import { executeToolCall } from "../tools"
import { downsampleWaveform, formatVoiceDuration } from "@/lib/audioRecorder"
import {
  createDefaultVoiceTranscriptionSettings,
  loadSettings,
  resetSettingsForTests,
  updateSettings,
} from "@/lib/storage"

const wasmPath = path.resolve(process.cwd(), "node_modules/sql.js/dist/sql-wasm.wasm")

describe("Gemini Transcribe 1 voice client & Rich Chat Cards", () => {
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

  it("builds valid gemini-transcribe-1 transcription_config with mutual-exclusion guardrails", () => {
    const base = createDefaultVoiceTranscriptionSettings()
    expect(buildGeminiTranscriptionConfig(base)).toEqual({
      mode: { type: "verbatim" },
    })

    // Explicit language + smart transcription + custom vocabulary
    const smartCfg = buildGeminiTranscriptionConfig({
      ...base,
      language: "ar-MA",
      smartTranscription: true,
      wordTimestamps: true, // must be omitted under smart mode
      speakerLabels: true, // must be omitted under smart mode
      customVocabulary: ["L'Bankalik", "1337", "Attijari"],
    })
    expect(smartCfg).toEqual({
      language_codes: ["ar-MA"],
      mode: { type: "smart" },
      custom_vocabulary: ["L'Bankalik", "1337", "Attijari"],
    })

    // Verbatim with word timestamps + speaker labels omits custom_vocabulary to prevent 400
    const alignedCfg = buildGeminiTranscriptionConfig({
      ...base,
      language: "en-US",
      wordTimestamps: true,
      speakerLabels: true,
      customVocabulary: ["ShouldBeOmitted"],
    })
    expect(alignedCfg).toEqual({
      language_codes: ["en-US"],
      mode: {
        type: "verbatim",
        timestamp_granularities: ["word"],
        diarization_mode: "speaker",
      },
    })
  })

  it("sniffs real audio container magic bytes and parses all Interactions API transcript shapes", async () => {
    // ISO BMFF MP4 ("....ftyp") even if Safari reports "video/mp4" or ""
    const mp4Bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])
    expect(detectAudioMimeTypeFromBytes(mp4Bytes)).toBe("audio/mp4")
    expect(normalizeAudioMimeType("video/mp4", mp4Bytes)).toBe("audio/mp4")
    expect(normalizeAudioMimeType("", mp4Bytes)).toBe("audio/mp4")
    expect(normalizeAudioMimeType("video/mp4")).toBe("audio/mp4")

    // EBML WebM header
    const webmBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42])
    expect(detectAudioMimeTypeFromBytes(webmBytes)).toBe("audio/webm")
    expect(normalizeAudioMimeType("application/octet-stream", webmBytes)).toBe("audio/webm")

    // OggS / RIFF WAVE / FLAC / MP3
    expect(detectAudioMimeTypeFromBytes(new Uint8Array([0x4f, 0x67, 0x67, 0x53]))).toBe("audio/ogg")
    expect(
      detectAudioMimeTypeFromBytes(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])
      )
    ).toBe("audio/wav")
    expect(detectAudioMimeTypeFromBytes(new Uint8Array([0x66, 0x4c, 0x61, 0x43]))).toBe("audio/flac")
    expect(detectAudioMimeTypeFromBytes(new Uint8Array([0x49, 0x44, 0x33, 0x04]))).toBe("audio/mpeg")

    // Parser skips thought/user_input steps and reads transcription/model_output steps
    expect(
      extractGeminiTranscriptText({
        steps: [
          { type: "thought", content: [{ type: "thought", text: "internal reasoning" }] },
          { type: "user_input", content: [{ type: "audio", data: "..." }] },
          { type: "transcription", content: [{ type: "transcript", transcript: "Paid 25 dirhams." }] },
        ],
      })
    ).toBe("Paid 25 dirhams.")

    // Reconstructs from word_info annotations if content.text is absent
    expect(
      extractGeminiTranscriptText({
        steps: [
          {
            type: "model_output",
            content: [
              {
                annotations: [
                  { type: "word_info", text: "Spent" },
                  { type: "word_info", text: "15" },
                  { type: "word_info", text: "MAD" },
                  { type: "word_info", text: "." },
                ],
              },
            ],
          },
        ],
      })
    ).toBe("Spent 15 MAD.")

    // Handles wrapped envelopes and candidates fallback
    expect(
      extractGeminiTranscriptText({
        interaction: {
          outputs: [{ content: [{ type: "text", text: "Wrapped transcript." }] }],
        },
      })
    ).toBe("Wrapped transcript.")
    expect(
      extractGeminiTranscriptText({
        candidates: [{ content: { parts: [{ text: "Candidate transcript." }] } }],
      })
    ).toBe("Candidate transcript.")

    // Polls async in_progress interaction until completed
    let callCount = 0
    const pollingFetch: typeof fetch = async (url, init) => {
      callCount++
      if (callCount === 1) {
        expect(init?.method).toBe("POST")
        return new Response(
          JSON.stringify({ id: "int_abc123", status: "in_progress" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      expect(String(url)).toContain("/interactions/int_abc123")
      expect(init?.method).toBe("GET")
      return new Response(
        JSON.stringify({
          id: "int_abc123",
          status: "completed",
          steps: [{ type: "model_output", content: [{ type: "text", text: "Polled result." }] }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    }

    const polled = await transcribeVoiceAudio({
      audioBytes: mp4Bytes,
      mimeType: "video/mp4",
      settings: { ...createDefaultVoiceTranscriptionSettings(), apiKey: "AIza-poll-key" },
      fetchImpl: pollingFetch,
    })
    expect(callCount).toBe(2)
    expect(polled.transcript).toBe("Polled result.")

    // Throws explicit error when interaction returns status: "failed" instead of faking empty speech
    const failedFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          id: "int_fail",
          status: "failed",
          error: { message: "Unsupported audio codec" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    await expect(
      transcribeVoiceAudio({
        audioBytes: mp4Bytes,
        mimeType: "audio/mp4",
        settings: { ...createDefaultVoiceTranscriptionSettings(), apiKey: "AIza-fail-key" },
        fetchImpl: failedFetch,
      })
    ).rejects.toThrow("Unsupported audio codec")
  })

  it("sends inline base64 audio to /v1beta/interactions with x-goog-api-key and parses steps[].content[].text", async () => {
    let capturedUrl = ""
    let capturedHeaders: Record<string, string> = {}
    let capturedBody: Record<string, unknown> = {}

    const mockFetch: typeof fetch = async (url, init) => {
      capturedUrl = String(url)
      capturedHeaders = (init?.headers as Record<string, string>) ?? {}
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      return new Response(
        JSON.stringify({
          object: "interaction",
          model: GEMINI_TRANSCRIBE_MODEL,
          status: "completed",
          steps: [
            {
              type: "model_output",
              content: [{ type: "text", text: "I spent 15 dirhams on coffee today." }],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    }

    const res = await transcribeVoiceAudio({
      audioBytes: new Uint8Array([1, 2, 3, 4]),
      mimeType: "audio/webm;codecs=opus",
      settings: {
        ...createDefaultVoiceTranscriptionSettings(),
        apiKey: "AIza-test-key",
        smartTranscription: true,
      },
      fetchImpl: mockFetch,
    })

    expect(capturedUrl).toBe("https://generativelanguage.googleapis.com/v1beta/interactions")
    expect(capturedHeaders["x-goog-api-key"]).toBe("AIza-test-key")
    expect(capturedBody.model).toBe("gemini-transcribe-1")
    expect((capturedBody.input as Array<{ mime_type: string }>)[0].mime_type).toBe("audio/webm")
    expect(res.transcript).toBe("I spent 15 dirhams on coffee today.")
    expect(formatVoicePromptForAi(res.transcript)).toBe(
      "[Voice message transcript]\nI spent 15 dirhams on coffee today."
    )
    expect(normalizeAudioMimeType("audio/mp4;codecs=mp4a.40.2")).toBe("audio/mp4")

    // Fallback outputs[] parser compatibility
    expect(
      extractGeminiTranscriptText({ outputs: [{ text: "Fallback transcript." }] })
    ).toBe("Fallback transcript.")
  })

  it("saves and retrieves local voice audio blobs cleanly and downsamples waveforms", async () => {
    const sampleBytes = new Uint8Array([10, 20, 30, 40, 50])
    await engine.saveVoiceAudio({
      id: "aud_test_1",
      mimeType: "audio/mp4",
      bytes: sampleBytes,
      createdAt: "2027-01-01T20:00:00Z",
    })

    const loaded = await engine.loadVoiceAudio("aud_test_1")
    expect(loaded?.id).toBe("aud_test_1")
    expect(Array.from(loaded?.bytes ?? [])).toEqual([10, 20, 30, 40, 50])

    await engine.deleteVoiceAudio(["aud_test_1"])
    expect(await engine.loadVoiceAudio("aud_test_1")).toBeNull()

    expect(downsampleWaveform([0.1, 0.9, 0.4, 0.8], 16)).toHaveLength(16)
    expect(formatVoiceDuration(65)).toBe("1:05")

    const updated = updateSettings({
      voiceTranscription: {
        apiKey: "AIza-secret",
        smartTranscription: true,
        customVocabulary: ["L'Bankalik", "1337"],
      },
    })
    expect(updated.voiceTranscription.smartTranscription).toBe(true)
    expect(loadSettings().voiceTranscription.customVocabulary).toEqual(["L'Bankalik", "1337"])
  })

  it("builds Rich Native Balance, Debt, and Write Receipt cards automatically without extra tokens", async () => {
    const { account: savings } = await engine.createAccount({
      name: "Smart Épargne Passbook",
      institution: "Attijari Wafa Bank",
      account_type: "passbook",
      currency: "MAD",
      initial_balance: 2235,
      reason: "Opening passbook balance.",
    })
    const { account: cash } = await engine.createAccount({
      name: "Cash in Hand",
      account_type: "cash",
      currency: "MAD",
      initial_balance: 217,
      reason: "Opening cash balance.",
    })
    await engine.manageDebt({
      action: "create",
      person: "Mohammad Brima",
      direction: "owed_to_me",
      amount: 30,
      currency: "MAD",
      occurred_at: "2026-12-29",
      reason: "Lent 30 MAD to Mohammad Brima.",
    })

    // 1. Single-account Balance Card (even when AI answered directly from live snapshot without query_sql!)
    const savingsCards = buildRichCardsForTurn({
      receipts: [],
      engine,
      userInput: "shehal eandi f savings",
      assistantContent: "Your Smart Épargne Passbook holds 2,235.00 MAD.",
    })
    expect(savingsCards).toHaveLength(1)
    expect(savingsCards[0].kind).toBe("balance")
    if (savingsCards[0].kind === "balance") {
      expect(savingsCards[0].accounts).toHaveLength(1)
      expect(savingsCards[0].accounts[0].id).toBe(savings.id)
      expect(savingsCards[0].accounts[0].balance).toBe(2235)
    }

    // 2. Debt Card
    const debtCards = buildRichCardsForTurn({
      receipts: [],
      engine,
      userInput: "how much do brima owes me",
      assistantContent: "Mohammad Brima owes you 30.00 MAD.",
    })
    expect(debtCards).toHaveLength(1)
    expect(debtCards[0].kind).toBe("debt")
    if (debtCards[0].kind === "debt") {
      expect(debtCards[0].debts[0].person).toBe("Mohammad Brima")
      expect(debtCards[0].debts[0].remainingAmount).toBe(30)
    }

    // 3. Transaction Write Receipt Card with Before -> After balance & Undo snapshotId
    const txExec = await executeToolCall(
      {
        id: "call_tx_card",
        type: "function",
        function: {
          name: "record_transaction",
          arguments: JSON.stringify({
            account_id: cash.id,
            type: "expense",
            amount: 10,
            category: "Snacks",
            reason: "Energy drink from vending machine.",
          }),
        },
      },
      engine
    )
    const txCards = buildRichCardsForTurn({
      receipts: [txExec.receipt],
      engine,
      userInput: "Spent 10 MAD on a drink",
      assistantContent: "Logged 10.00 MAD from Cash in Hand.",
    })
    expect(txCards).toHaveLength(1)
    expect(txCards[0].kind).toBe("receipt")
    if (txCards[0].kind === "receipt") {
      expect(txCards[0].label).toBe("Expense")
      expect(txCards[0].balanceBefore).toContain("217.00")
      expect(txCards[0].balanceAfter).toContain("207.00")
      expect(txCards[0].snapshotId).toBeTruthy()
    }
    expect(shouldHideActionsTraceBar([txExec.receipt], txCards)).toBe(true)
  })
})

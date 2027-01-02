import type { VoiceTranscriptionSettings } from "@/types"

export const GEMINI_TRANSCRIBE_MODEL = "gemini-transcribe-1"
export const GEMINI_API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"

export interface TranscribeAudioInput {
  audioBytes: Uint8Array
  mimeType: string
  settings: VoiceTranscriptionSettings
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

export interface TranscribeAudioResult {
  transcript: string
  rawDurationMs?: number
}

export const VOICE_LANGUAGE_OPTIONS: ReadonlyArray<{ code: string; label: string }> = [
  { code: "auto", label: "Detect" },
  { code: "en-US", label: "English (US)" },
  { code: "en-GB", label: "English (UK)" },
  { code: "ar-MA", label: "Arabic (Morocco)" },
  { code: "ar-SA", label: "Arabic (MSA / Gulf)" },
  { code: "ar-EG", label: "Arabic (Egypt)" },
  { code: "fr-FR", label: "French" },
  { code: "es-ES", label: "Spanish" },
  { code: "de-DE", label: "German" },
  { code: "it-IT", label: "Italian" },
  { code: "pt-BR", label: "Portuguese" },
  { code: "nl-NL", label: "Dutch" },
  { code: "tr-TR", label: "Turkish" },
  { code: "pl-PL", label: "Polish" },
  { code: "zh-CN", label: "Chinese (Mandarin)" },
  { code: "ja-JP", label: "Japanese" },
  { code: "ko-KR", label: "Korean" },
]

export function detectAudioMimeTypeFromBytes(bytes?: Uint8Array): string | null {
  if (!bytes || bytes.byteLength < 4) return null

  // EBML header -> WebM / Matroska (0x1A 0x45 0xDF 0xA3)
  if (
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return "audio/webm"
  }

  // ISO Base Media File Format -> MP4 / M4A ("ftyp" at offset 4)
  if (
    bytes.byteLength >= 8 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return "audio/mp4"
  }

  // Ogg container ("OggS")
  if (
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  ) {
    return "audio/ogg"
  }

  // RIFF WAVE ("RIFF....WAVE")
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    return "audio/wav"
  }

  // FLAC ("fLaC")
  if (
    bytes[0] === 0x66 &&
    bytes[1] === 0x4c &&
    bytes[2] === 0x61 &&
    bytes[3] === 0x43
  ) {
    return "audio/flac"
  }

  // MP3 ("ID3" tag or MPEG sync frame 0xFF 0xFB / 0xFF 0xF3 / 0xFF 0xF2)
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes[0] === 0xff && (bytes[1] === 0xfb || bytes[1] === 0xf3 || bytes[1] === 0xf2))
  ) {
    return "audio/mpeg"
  }

  // Raw ADTS AAC (0xFF 0xF1 or 0xFF 0xF9)
  if (bytes[0] === 0xff && (bytes[1] === 0xf1 || bytes[1] === 0xf9)) {
    return "audio/aac"
  }

  return null
}

export function normalizeAudioMimeType(rawMime: string, audioBytes?: Uint8Array): string {
  // Trust actual container magic bytes first (prevents Safari video/mp4 or empty MIME mismatches)
  const sniffed = detectAudioMimeTypeFromBytes(audioBytes)
  if (sniffed) return sniffed

  const base = (rawMime || "").split(";")[0].trim().toLowerCase()
  if (
    base === "audio/mp4" ||
    base === "audio/x-m4a" ||
    base === "audio/m4a" ||
    base === "audio/mp4a-latm" ||
    base === "video/mp4"
  ) {
    return "audio/mp4"
  }
  if (base === "audio/webm" || base === "video/webm") {
    return "audio/webm"
  }
  if (base === "audio/mpeg" || base === "audio/mp3") {
    return "audio/mpeg"
  }
  if (base === "audio/wav" || base === "audio/x-wav" || base === "audio/wave") {
    return "audio/wav"
  }
  if (base === "audio/ogg" || base === "video/ogg") {
    return "audio/ogg"
  }
  if (base === "audio/aac" || base === "audio/x-aac") {
    return "audio/aac"
  }
  if (base === "audio/flac" || base === "audio/x-flac") {
    return "audio/flac"
  }
  return "audio/webm"
}

export function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64")
  }
  let binary = ""
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

/**
 * Builds the exact `generation_config.transcription_config` payload for `gemini-transcribe-1`,
 * enforcing Google's mutual-exclusion constraints so the API never returns 400 Bad Request:
 * - Smart mode (`type: "smart"`) is incompatible with word timestamps & speaker diarization.
 * - `custom_vocabulary` is incompatible with word timestamps & speaker diarization.
 */
export function buildGeminiTranscriptionConfig(
  settings: VoiceTranscriptionSettings
): Record<string, unknown> {
  const config: Record<string, unknown> = {}

  if (settings.language && settings.language !== "auto") {
    config.language_codes = [settings.language]
  }

  const hasCustomVocab = Array.isArray(settings.customVocabulary) && settings.customVocabulary.length > 0

  if (settings.smartTranscription) {
    config.mode = { type: "smart" }
    if (hasCustomVocab) {
      config.custom_vocabulary = settings.customVocabulary.slice(0, 1000)
    }
  } else if (settings.wordTimestamps || settings.speakerLabels) {
    const mode: Record<string, unknown> = { type: "verbatim" }
    if (settings.wordTimestamps) {
      mode.timestamp_granularities = ["word"]
    }
    if (settings.speakerLabels) {
      mode.diarization_mode = "speaker"
    }
    config.mode = mode
  } else {
    config.mode = { type: "verbatim" }
    if (hasCustomVocab) {
      config.custom_vocabulary = settings.customVocabulary.slice(0, 1000)
    }
  }

  return config
}

const IGNORED_STEP_OR_CONTENT_TYPES = new Set([
  "thought",
  "reasoning",
  "thinking",
  "tool_call",
  "function_call",
  "tool_result",
  "function_result",
  "user_input",
  "input",
  "audio",
  "image",
  "file",
])

function isIgnoredBlockType(value: unknown): boolean {
  if (typeof value !== "string") return false
  return IGNORED_STEP_OR_CONTENT_TYPES.has(value.trim().toLowerCase())
}

function joinWordAnnotations(items: unknown[]): string {
  const words: string[] = []
  for (const item of items) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const raw =
      typeof rec.text === "string"
        ? rec.text
        : typeof rec.word === "string"
          ? rec.word
          : typeof rec.transcript === "string"
            ? rec.transcript
            : ""
    const trimmed = raw.trim()
    if (trimmed) words.push(trimmed)
  }
  return words.join(" ").replace(/\s+([.,!?;:،؟])/g, "$1").trim()
}

function extractTextFromContentNode(node: unknown, depth = 0): string[] {
  if (depth > 8 || node == null) return []
  if (typeof node === "string") {
    const trimmed = node.trim()
    return trimmed ? [trimmed] : []
  }
  if (Array.isArray(node)) {
    const out: string[] = []
    for (const item of node) {
      out.push(...extractTextFromContentNode(item, depth + 1))
    }
    return out
  }
  if (typeof node !== "object") return []

  const rec = node as Record<string, unknown>
  if (isIgnoredBlockType(rec.type) || isIgnoredBlockType(rec.role) || rec.thought === true) {
    return []
  }

  const directKeys = ["output_text", "transcript", "text", "value"] as const
  for (const key of directKeys) {
    if (typeof rec[key] === "string" && rec[key].trim()) {
      return [rec[key].trim()]
    }
  }

  const nested: string[] = []
  if (rec.content !== undefined) {
    nested.push(...extractTextFromContentNode(rec.content, depth + 1))
  }
  if (rec.parts !== undefined) {
    nested.push(...extractTextFromContentNode(rec.parts, depth + 1))
  }
  if (rec.segments !== undefined) {
    nested.push(...extractTextFromContentNode(rec.segments, depth + 1))
  }
  if (nested.length > 0) return nested

  // Fallback: reconstruct transcript from word-level annotations / words arrays
  if (Array.isArray(rec.annotations)) {
    const joined = joinWordAnnotations(rec.annotations)
    if (joined) return [joined]
  }
  if (Array.isArray(rec.words)) {
    const joined = joinWordAnnotations(rec.words)
    if (joined) return [joined]
  }

  return []
}

/**
 * Extracts clean transcript text from `POST /v1beta/interactions` responses across
 * `output_text`, `steps[]`, `outputs[]`, `candidates[]`, word annotations, and
 * wrapper envelopes (`interaction` / `result` / `response`).
 */
export function extractGeminiTranscriptText(payload: unknown): string {
  if (typeof payload === "string") return payload.trim()
  if (!payload || typeof payload !== "object") return ""
  const rec = payload as Record<string, unknown>

  // Unwrap envelope if nested
  for (const envelopeKey of ["interaction", "result", "response", "data"] as const) {
    if (rec[envelopeKey] && typeof rec[envelopeKey] === "object") {
      const unwrapped = extractGeminiTranscriptText(rec[envelopeKey])
      if (unwrapped) return unwrapped
    }
  }

  // 1. Direct root string fields
  for (const key of ["output_text", "transcript", "text"] as const) {
    if (typeof rec[key] === "string" && rec[key].trim()) {
      return rec[key].trim()
    }
  }

  // 2. Current Interactions API `steps[]` array (skips thought/tool/user_input steps)
  if (Array.isArray(rec.steps)) {
    const stepChunks: string[] = []
    for (const step of rec.steps) {
      stepChunks.push(...extractTextFromContentNode(step))
    }
    if (stepChunks.length > 0) {
      return stepChunks.join("\n").trim()
    }
  }

  // 3. Legacy / alternate `outputs[]` array
  if (Array.isArray(rec.outputs)) {
    const outChunks: string[] = []
    for (const out of rec.outputs) {
      outChunks.push(...extractTextFromContentNode(out))
    }
    if (outChunks.length > 0) {
      return outChunks.join("\n").trim()
    }
  }

  // 4. `candidates[]` / `content` fallback
  if (Array.isArray(rec.candidates)) {
    const candChunks: string[] = []
    for (const cand of rec.candidates) {
      candChunks.push(...extractTextFromContentNode(cand))
    }
    if (candChunks.length > 0) {
      return candChunks.join("\n").trim()
    }
  }

  if (rec.content !== undefined) {
    const contentChunks = extractTextFromContentNode(rec.content)
    if (contentChunks.length > 0) {
      return contentChunks.join("\n").trim()
    }
  }

  return ""
}

function extractInteractionFailureMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null
  const rec = payload as Record<string, unknown>

  const errObj = rec.error
  if (errObj && typeof errObj === "object") {
    const msg = (errObj as Record<string, unknown>).message
    if (typeof msg === "string" && msg.trim()) {
      return msg.trim().slice(0, 160)
    }
    return "Transcription failed on Google's servers. Try sending again."
  }

  if (typeof rec.status === "string") {
    const status = rec.status.trim().toLowerCase()
    if (status === "failed" || status === "cancelled" || status === "canceled" || status === "error") {
      return "Transcription failed on Google's servers. Try sending again."
    }
  }

  return null
}

function isPendingInteraction(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null
  const rec = payload as Record<string, unknown>
  const status = typeof rec.status === "string" ? rec.status.trim().toLowerCase() : ""
  const id = typeof rec.id === "string" ? rec.id.trim() : ""
  if (
    id &&
    (status === "in_progress" || status === "queued" || status === "pending" || status === "running")
  ) {
    return id
  }
  return null
}

async function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError")
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException("Aborted", "AbortError"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function classifyGeminiError(status: number, bodyText: string): string {
  if (status === 400) {
    let msg = ""
    try {
      const parsed = JSON.parse(bodyText) as { error?: { message?: string } }
      msg = parsed.error?.message ?? ""
    } catch {
      msg = ""
    }
    return msg && msg.length <= 160
      ? `Transcription request issue: ${msg}`
      : "Could not transcribe this audio clip. Check your Voice settings."
  }
  if (status === 401 || status === 403) {
    return "Invalid Google Gemini API key. Check your key in Settings -> Voice Transcription."
  }
  if (status === 429) {
    return "Google transcription rate limit reached. Wait a moment and try again."
  }
  if (status >= 500) {
    return "Google transcription service is temporarily unavailable. Try again in a moment."
  }
  return "Could not transcribe audio right now. Please try again."
}

export async function transcribeVoiceAudio(
  input: TranscribeAudioInput
): Promise<TranscribeAudioResult> {
  const apiKey = input.settings.apiKey.trim()
  if (!apiKey) {
    throw new Error("Add your Google Gemini API key in Settings -> Voice Transcription first.")
  }

  const fetchImpl = input.fetchImpl ?? fetch
  const mimeType = normalizeAudioMimeType(input.mimeType, input.audioBytes)
  const base64Audio = uint8ToBase64(input.audioBytes)
  const transcriptionConfig = buildGeminiTranscriptionConfig(input.settings)

  const startedAt = Date.now()
  const res = await fetchImpl(`${GEMINI_API_BASE_URL}/interactions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      model: GEMINI_TRANSCRIBE_MODEL,
      input: [
        {
          type: "audio",
          data: base64Audio,
          mime_type: mimeType,
        },
      ],
      generation_config: {
        transcription_config: transcriptionConfig,
      },
    }),
    signal: input.signal,
  })

  if (!res.ok) {
    const errText = await res.text().catch(() => "")
    throw new Error(classifyGeminiError(res.status, errText))
  }

  let json: unknown
  try {
    json = await res.json()
  } catch {
    throw new Error("Received an unreadable response from Google transcription.")
  }

  // Poll if the beta Interactions API returns an async in_progress handle
  const maxPolls = 12
  for (let attempt = 0; attempt < maxPolls; attempt++) {
    const failureMsg = extractInteractionFailureMessage(json)
    if (failureMsg) {
      throw new Error(failureMsg)
    }

    const existingText = extractGeminiTranscriptText(json)
    if (existingText) {
      return {
        transcript: existingText,
        rawDurationMs: Date.now() - startedAt,
      }
    }

    const pendingId = isPendingInteraction(json)
    if (!pendingId) break

    const delayMs = input.fetchImpl ? 10 : Math.min(1200, 350 + attempt * 150)
    await waitWithAbort(delayMs, input.signal)

    const pollRes = await fetchImpl(
      `${GEMINI_API_BASE_URL}/interactions/${encodeURIComponent(pendingId)}`,
      {
        method: "GET",
        headers: {
          "x-goog-api-key": apiKey,
        },
        signal: input.signal,
      }
    )
    if (!pollRes.ok) {
      const errText = await pollRes.text().catch(() => "")
      throw new Error(classifyGeminiError(pollRes.status, errText))
    }
    try {
      json = await pollRes.json()
    } catch {
      throw new Error("Received an unreadable response while checking transcription status.")
    }
  }

  const finalFailure = extractInteractionFailureMessage(json)
  if (finalFailure) {
    throw new Error(finalFailure)
  }

  const transcript = extractGeminiTranscriptText(json)
  return {
    transcript,
    rawDurationMs: Date.now() - startedAt,
  }
}

export async function testGeminiTranscribeConnection(
  apiKey: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean; message: string }> {
  const trimmed = apiKey.trim()
  if (!trimmed) {
    return { ok: false, message: "Paste your Google Gemini API key first." }
  }
  try {
    const res = await fetchImpl(
      `${GEMINI_API_BASE_URL}/models/${GEMINI_TRANSCRIBE_MODEL}`,
      {
        method: "GET",
        headers: {
          "x-goog-api-key": trimmed,
        },
      }
    )
    if (res.ok) {
      return { ok: true, message: `Connected to ${GEMINI_TRANSCRIBE_MODEL}.` }
    }
    if (res.status === 404) {
      // Fallback: check /models list if direct model GET is hidden in beta
      const listRes = await fetchImpl(`${GEMINI_API_BASE_URL}/models`, {
        method: "GET",
        headers: { "x-goog-api-key": trimmed },
      })
      if (listRes.ok) {
        return { ok: true, message: "Gemini API key verified." }
      }
      const errText = await listRes.text().catch(() => "")
      return { ok: false, message: classifyGeminiError(listRes.status, errText) }
    }
    const errText = await res.text().catch(() => "")
    return { ok: false, message: classifyGeminiError(res.status, errText) }
  } catch {
    return {
      ok: false,
      message: "Could not reach Google Gemini API. Check your internet connection.",
    }
  }
}

/** Formats transcribed voice text cleanly for DeepSeek context */
export function formatVoicePromptForAi(transcript: string): string {
  return `[Voice message transcript]\n${transcript.trim()}`
}

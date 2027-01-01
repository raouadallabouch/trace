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

export function normalizeAudioMimeType(rawMime: string): string {
  const base = (rawMime || "audio/webm").split(";")[0].trim().toLowerCase()
  if (
    base === "audio/mp4" ||
    base === "audio/mpeg" ||
    base === "audio/mp3" ||
    base === "audio/wav" ||
    base === "audio/webm" ||
    base === "audio/ogg" ||
    base === "audio/aac" ||
    base === "audio/flac" ||
    base === "audio/x-m4a"
  ) {
    return base === "audio/x-m4a" ? "audio/mp4" : base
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
    config.language = settings.language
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

/**
 * Extracts clean transcript text from `POST /v1beta/interactions` responses,
 * supporting both the current `steps[].content[].text` schema and fallback shapes.
 */
export function extractGeminiTranscriptText(payload: unknown): string {
  if (!payload || typeof payload !== "object") return ""
  const rec = payload as Record<string, unknown>

  if (typeof rec.output_text === "string" && rec.output_text.trim()) {
    return rec.output_text.trim()
  }

  const chunks: string[] = []

  // Current 2026+ Interactions API schema: steps[] -> model_output -> content[] -> text
  if (Array.isArray(rec.steps)) {
    for (const step of rec.steps) {
      if (!step || typeof step !== "object") continue
      const s = step as Record<string, unknown>
      if (s.type && s.type !== "model_output" && s.type !== "output") continue
      if (Array.isArray(s.content)) {
        for (const item of s.content) {
          if (item && typeof item === "object") {
            const c = item as Record<string, unknown>
            if (typeof c.text === "string" && c.text.trim()) {
              chunks.push(c.text.trim())
            }
          }
        }
      } else if (typeof s.text === "string" && s.text.trim()) {
        chunks.push(s.text.trim())
      }
    }
  }

  // Legacy / alternate outputs[] shape fallback
  if (chunks.length === 0 && Array.isArray(rec.outputs)) {
    for (const out of rec.outputs) {
      if (!out || typeof out !== "object") continue
      const o = out as Record<string, unknown>
      if (typeof o.text === "string" && o.text.trim()) {
        chunks.push(o.text.trim())
      } else if (Array.isArray(o.content)) {
        for (const item of o.content) {
          if (item && typeof item === "object") {
            const c = item as Record<string, unknown>
            if (typeof c.text === "string" && c.text.trim()) {
              chunks.push(c.text.trim())
            }
          }
        }
      }
    }
  }

  return chunks.join("\n").trim()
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
  const mimeType = normalizeAudioMimeType(input.mimeType)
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

  const json = (await res.json()) as unknown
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

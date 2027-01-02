import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { AlertCircle, Check, CheckCheck, Copy, Loader2, Mic, Pause, Play, Sparkles } from "lucide-react"
import type { TraceSqliteEngine } from "@/db/sqliteEngine"
import { formatVoiceDuration } from "@/lib/audioRecorder"
import { detectDirection } from "@/lib/rtl"
import type { ChatMessage } from "@/types"

interface VoiceMessageBubbleProps {
  message: ChatMessage
  engine: TraceSqliteEngine
  timeLabel: string
  tokenLabel?: string | null
  tokenTooltip?: string
  onRetryTranscribe?: (message: ChatMessage) => void
}

const SPEED_CYCLE = [1, 1.5, 2] as const

export const VoiceMessageBubble: React.FC<VoiceMessageBubbleProps> = ({
  message,
  engine,
  timeLabel,
  tokenLabel,
  tokenTooltip,
  onRetryTranscribe,
}) => {
  const voice = message.voiceMeta!
  const [isPlaying, setIsPlaying] = useState(false)
  const [loadingAudio, setLoadingAudio] = useState(false)
  const [audioError, setAudioError] = useState<string | null>(null)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(voice.durationSec || 1)
  const [speedIdx, setSpeedIdx] = useState(0)

  // Telegram-style long-press floating transcript overlay state
  const [revealOpen, setRevealOpen] = useState(false)
  const [revealPhase, setRevealPhase] = useState<"waiting" | "streaming" | "done">("waiting")
  const [revealedWordCount, setRevealedWordCount] = useState(0)
  const [copiedTranscript, setCopiedTranscript] = useState(false)
  const [pressing, setPressing] = useState(false)

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const objectUrlRef = useRef<string | null>(null)
  const longPressTimerRef = useRef<number | null>(null)
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null)
  const suppressNextClickRef = useRef(false)

  const waveform = useMemo(() => {
    if (Array.isArray(voice.waveform) && voice.waveform.length >= 12) {
      return voice.waveform
    }
    return Array.from({ length: 32 }, (_, i) =>
      Number((0.2 + 0.5 * Math.abs(Math.sin(i * 0.65))).toFixed(2))
    )
  }, [voice.waveform])

  const transcriptWords = useMemo(() => {
    const clean = (voice.transcript || "").trim()
    return clean ? clean.split(/\s+/) : []
  }, [voice.transcript])

  const transcriptDir = useMemo(
    () => detectDirection(voice.transcript || ""),
    [voice.transcript]
  )

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current)
      }
      if (audioRef.current) {
        audioRef.current.pause()
        audioRef.current.src = ""
        audioRef.current = null
      }
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current)
        objectUrlRef.current = null
      }
    }
  }, [])

  // Simulated live-transcribe word streaming inside Telegram long-press overlay
  useEffect(() => {
    if (!revealOpen) return

    if (voice.transcribing) {
      setRevealPhase("waiting")
      setRevealedWordCount(0)
      return
    }

    if (transcriptWords.length === 0) {
      setRevealPhase("done")
      setRevealedWordCount(0)
      return
    }

    setRevealPhase("waiting")
    setRevealedWordCount(0)

    let cancelled = false
    let streamTimer: number | null = null

    const startTimer = window.setTimeout(() => {
      if (cancelled) return
      setRevealPhase("streaming")
      let count = 0
      const stepWords = transcriptWords.length > 45 ? 2 : 1
      const intervalMs = transcriptWords.length > 60 ? 28 : 42

      streamTimer = window.setInterval(() => {
        if (cancelled) return
        count = Math.min(transcriptWords.length, count + stepWords)
        setRevealedWordCount(count)
        if (count >= transcriptWords.length) {
          if (streamTimer !== null) window.clearInterval(streamTimer)
          setRevealPhase("done")
        }
      }, intervalMs)
    }, 200)

    return () => {
      cancelled = true
      window.clearTimeout(startTimer)
      if (streamTimer !== null) window.clearInterval(streamTimer)
    }
  }, [revealOpen, voice.transcribing, transcriptWords])

  // Escape key closes Telegram floating overlay
  useEffect(() => {
    if (!revealOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRevealOpen(false)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [revealOpen])

  const ensureAudioReady = useCallback(async (): Promise<HTMLAudioElement | null> => {
    if (audioRef.current) return audioRef.current
    setLoadingAudio(true)
    setAudioError(null)
    try {
      const record = await engine.loadVoiceAudio(voice.audioId)
      if (!record || record.bytes.byteLength === 0) {
        setAudioError("Audio unavailable offline")
        return null
      }
      const rawBytes = new Uint8Array(record.bytes.byteLength)
      rawBytes.set(record.bytes)
      const blob = new Blob([rawBytes.buffer], { type: record.mimeType || voice.mimeType || "audio/webm" })
      const url = URL.createObjectURL(blob)
      objectUrlRef.current = url

      const el = new Audio(url)
      el.preload = "metadata"
      el.playbackRate = SPEED_CYCLE[speedIdx]
      el.onloadedmetadata = () => {
        if (Number.isFinite(el.duration) && el.duration > 0) {
          setDuration(el.duration)
        }
      }
      el.ontimeupdate = () => {
        setCurrentTime(el.currentTime)
      }
      el.onended = () => {
        setIsPlaying(false)
        setCurrentTime(0)
      }
      el.onpause = () => {
        setIsPlaying(false)
      }
      el.onplay = () => {
        setIsPlaying(true)
      }
      audioRef.current = el
      return el
    } catch (err) {
      setAudioError(err instanceof Error ? err.message : "Could not load audio")
      return null
    } finally {
      setLoadingAudio(false)
    }
  }, [engine, speedIdx, voice.audioId, voice.mimeType])

  const handleTogglePlay = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false
      return
    }
    const el = await ensureAudioReady()
    if (!el) return
    if (el.paused) {
      try {
        await el.play()
      } catch {
        setAudioError("Tap Play again to listen")
      }
    } else {
      el.pause()
    }
  }

  const handleScrubWaveform = async (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation()
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false
      return
    }
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)))
    const el = await ensureAudioReady()
    if (!el) return
    const targetDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration
    el.currentTime = ratio * targetDur
    setCurrentTime(el.currentTime)
  }

  const handleCycleSpeed = (e: React.MouseEvent) => {
    e.stopPropagation()
    const nextIdx = (speedIdx + 1) % SPEED_CYCLE.length
    setSpeedIdx(nextIdx)
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEED_CYCLE[nextIdx]
    }
  }

  // Long-press pointer handlers (Telegram feel, zero interference with scroll)
  const cancelLongPress = () => {
    setPressing(false)
    pointerStartRef.current = null
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
  }

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button === 2) return
    // Don't start long-press if user is directly tapping Play or speed button
    const target = e.target as HTMLElement | null
    if (target?.closest("button[data-voice-ctrl='true']")) return
    pointerStartRef.current = { x: e.clientX, y: e.clientY }
    setPressing(true)
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null
      setPressing(false)
      suppressNextClickRef.current = true
      try {
        if (typeof navigator !== "undefined" && "vibrate" in navigator) {
          navigator.vibrate(14)
        }
      } catch {
        // ignore
      }
      setRevealOpen(true)
    }, 390)
  }

  const handlePointerMove = (e: React.PointerEvent) => {
    const start = pointerStartRef.current
    if (!start) return
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 9) {
      cancelLongPress()
    }
  }

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    cancelLongPress()
    setRevealOpen(true)
  }

  const handleCopyTranscript = async () => {
    if (!voice.transcript.trim()) return
    try {
      await navigator.clipboard.writeText(voice.transcript.trim())
      setCopiedTranscript(true)
      window.setTimeout(() => setCopiedTranscript(false), 1800)
    } catch {
      // ignore
    }
  }

  const progressRatio = duration > 0 ? Math.min(1, currentTime / duration) : 0
  const displayedDuration = isPlaying || currentTime > 0 ? currentTime : duration

  const renderBubbleBody = (isFloatingPreview: boolean) => (
    <div
      data-no-swipe="true"
      onPointerDown={isFloatingPreview ? undefined : handlePointerDown}
      onPointerMove={isFloatingPreview ? undefined : handlePointerMove}
      onPointerUp={isFloatingPreview ? undefined : cancelLongPress}
      onPointerCancel={isFloatingPreview ? undefined : cancelLongPress}
      onPointerLeave={isFloatingPreview ? undefined : cancelLongPress}
      onContextMenu={isFloatingPreview ? undefined : handleContextMenu}
      className={`select-none bg-[var(--wa-bubble-out)] text-[var(--wa-ink)] rounded-[18px] rounded-tr-[6px] p-2.5 pr-3 wa-bubble-shadow transition-transform duration-150 ${
        isFloatingPreview
          ? "w-full shadow-[0_18px_48px_rgba(0,0,0,0.45)]"
          : pressing
            ? "scale-[0.985] min-w-[235px] max-w-[300px] sm:min-w-[260px] sm:max-w-[320px]"
            : "min-w-[235px] max-w-[300px] sm:min-w-[260px] sm:max-w-[320px]"
      }`}
    >
      <div className="flex items-center gap-2.5">
        {/* WhatsApp circular Play / Pause button */}
        <button
          type="button"
          data-voice-ctrl="true"
          onClick={(e) => void handleTogglePlay(e)}
          aria-label={isPlaying ? "Pause voice message" : "Play voice message"}
          className="w-10 h-10 rounded-full bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
        >
          {loadingAudio ? (
            <Loader2 className="w-[18px] h-[18px] animate-spin" />
          ) : isPlaying ? (
            <Pause className="w-[18px] h-[18px] fill-current" />
          ) : (
            <Play className="w-[18px] h-[18px] fill-current translate-x-[1px]" />
          )}
        </button>

        <div className="flex-1 min-w-0 space-y-0.5">
          {/* Interactive Waveform Bars */}
          <div
            role="slider"
            aria-label="Voice message progress"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(currentTime)}
            tabIndex={0}
            onClick={(e) => void handleScrubWaveform(e)}
            className="h-[24px] flex items-center gap-[2.5px] cursor-pointer"
          >
            {waveform.map((amp, i) => {
              const barPos = (i + 0.5) / waveform.length
              const played = barPos <= progressRatio
              const heightPx = Math.max(4, Math.round(amp * 22))
              return (
                <span
                  key={i}
                  style={{ height: `${heightPx}px` }}
                  className={`flex-1 rounded-full transition-colors duration-100 ${
                    played
                      ? "bg-[var(--wa-blue)]"
                      : "bg-[var(--wa-ink)]/28"
                  }`}
                />
              )
            })}
          </div>

          {/* Bottom strip: duration + playback speed + status + timestamp/checks */}
          <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
            <div className="flex items-center gap-1.5 min-w-0">
              <span dir="ltr" className="text-[var(--wa-ink)]/70 font-medium">
                {formatVoiceDuration(displayedDuration)}
              </span>

              {(isPlaying || speedIdx > 0) && (
                <button
                  type="button"
                  data-voice-ctrl="true"
                  onClick={handleCycleSpeed}
                  className="px-1.5 py-[1px] rounded-full bg-[var(--wa-ink)]/12 text-[var(--wa-ink)] text-[10px] font-semibold cursor-pointer"
                >
                  {SPEED_CYCLE[speedIdx]}x
                </button>
              )}

              {voice.transcribing && (
                <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--wa-blue)] font-medium truncate">
                  <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
                  <span>Transcribing...</span>
                </span>
              )}

              {!voice.transcribing && audioError && (
                <span className="text-[10.5px] text-[var(--wa-red)] truncate">
                  {audioError}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {tokenLabel && (
                <span
                  dir="ltr"
                  className="text-[10.5px] text-[var(--wa-ink)]/50 tabular-nums me-0.5"
                  title={tokenTooltip}
                >
                  {tokenLabel}
                </span>
              )}
              <span className="text-[11px] text-[var(--wa-ink)]/65">{timeLabel}</span>
              <CheckCheck className="w-[15px] h-[15px] text-[var(--wa-check)]" />
            </div>
          </div>
        </div>
      </div>

      {voice.transcriptionError && !voice.transcribing && (
        <div className="mt-2 pt-1.5 border-t border-[var(--wa-ink)]/12 flex items-center justify-between gap-2 text-[11.5px] text-[var(--wa-red)]">
          <span className="inline-flex items-center gap-1 min-w-0 truncate">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{voice.transcriptionError}</span>
          </span>
          {onRetryTranscribe && (
            <button
              type="button"
              data-voice-ctrl="true"
              onClick={(e) => {
                e.stopPropagation()
                onRetryTranscribe(message)
              }}
              className="shrink-0 font-semibold text-[var(--wa-blue)] cursor-pointer"
            >
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  )

  const revealedText =
    revealPhase === "done"
      ? voice.transcript
      : transcriptWords.slice(0, revealedWordCount).join(" ")

  return (
    <>
      <div className="flex justify-end wa-bubble-in">
        {renderBubbleBody(false)}
      </div>

      {/* Telegram-style blurred backdrop + elevated voice bubble + live-streaming transcript card */}
      {revealOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Voice message transcript"
            onClick={() => setRevealOpen(false)}
            className="fixed inset-0 z-[90] flex items-center justify-center p-5 bg-black/45 backdrop-blur-[18px] wa-overlay-in"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[350px] space-y-2.5 wa-float-in"
            >
              {/* Elevated voice bubble floating above the blur */}
              {renderBubbleBody(true)}

              {/* Live-transcribe style transcript card tucked cleanly underneath */}
              <div className="rounded-[14px] bg-[var(--wa-surface)]/95 border border-[var(--wa-divider)] shadow-[0_18px_48px_rgba(0,0,0,0.35)] px-4 py-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-wide text-[var(--wa-blue)]">
                    {revealPhase === "done" ? (
                      <Mic className="w-3.5 h-3.5" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5 animate-pulse" />
                    )}
                    <span>
                      {voice.transcribing || revealPhase === "waiting"
                        ? "Transcribing..."
                        : revealPhase === "streaming"
                          ? "Transcribing..."
                          : "Transcript"}
                    </span>
                  </span>

                  {revealPhase === "done" && voice.transcript.trim() && (
                    <button
                      type="button"
                      onClick={() => void handleCopyTranscript()}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--wa-search)] hover:bg-[var(--wa-surface-active)] text-[11.5px] font-medium text-[var(--wa-ink)] cursor-pointer transition-colors"
                    >
                      {copiedTranscript ? (
                        <>
                          <Check className="w-3 h-3 text-[var(--wa-green-text)]" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3 text-[var(--wa-muted)]" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  )}
                </div>

                {voice.transcribing || revealPhase === "waiting" ? (
                  <div className="space-y-2 py-1">
                    <div className="h-3.5 w-[86%] rounded-full bg-[var(--wa-search)] animate-pulse" />
                    <div className="h-3.5 w-[62%] rounded-full bg-[var(--wa-search)] animate-pulse" />
                  </div>
                ) : voice.transcriptionError ? (
                  <p className="text-[13.5px] text-[var(--wa-red)] leading-snug">
                    {voice.transcriptionError}
                  </p>
                ) : !voice.transcript.trim() ? (
                  <p className="text-[14px] text-[var(--wa-muted)] leading-snug">
                    No speech detected in this voice message.
                  </p>
                ) : (
                  <p
                    dir={transcriptDir}
                    lang={transcriptDir === "rtl" ? "ar" : undefined}
                    className={`text-[15px] leading-[1.5] text-[var(--wa-ink)] whitespace-pre-wrap break-words text-pretty ${
                      transcriptDir === "rtl" ? "font-arabic text-right" : "font-sans text-left"
                    }`}
                  >
                    {revealedText}
                    {revealPhase === "streaming" && (
                      <span
                        aria-hidden="true"
                        className="inline-block w-[2px] h-[1em] align-[-0.15em] ms-0.5 bg-[var(--wa-blue)] animate-pulse"
                      />
                    )}
                  </p>
                )}
              </div>

              <p className="text-center text-[12px] text-white/75 select-none">
                Tap outside to close
              </p>
            </div>
          </div>,
          document.body
        )}
    </>
  )
}

export default VoiceMessageBubble

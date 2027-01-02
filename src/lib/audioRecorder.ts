export interface RecordedVoiceClip {
  bytes: Uint8Array
  mimeType: string
  durationSec: number
  waveform: number[]
}

const TARGET_BAR_COUNT = 34
const MAX_RECORDING_SEC = 300 // 5 minutes safety cap

function pickBestAudioMimeType(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "audio/webm"
  }
  // Prefer Safari/iOS-friendly AAC-in-MP4 on Apple browsers, Opus-in-WebM on Chromium/Firefox
  const isSafari =
    typeof navigator !== "undefined" &&
    /^((?!chrome|android).)*safari/i.test(navigator.userAgent)

  const candidates = isSafari
    ? ["audio/mp4", "audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus", "audio/webm"]
    : ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]

  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime
    } catch {
      // continue
    }
  }
  return ""
}

export function downsampleWaveform(samples: number[], targetBars = TARGET_BAR_COUNT): number[] {
  if (samples.length === 0) {
    return Array.from({ length: targetBars }, (_, i) =>
      Number((0.18 + 0.12 * Math.abs(Math.sin(i * 0.7))).toFixed(2))
    )
  }
  const out: number[] = []
  const step = samples.length / targetBars
  for (let i = 0; i < targetBars; i++) {
    const start = Math.floor(i * step)
    const end = Math.max(start + 1, Math.floor((i + 1) * step))
    let peak = 0
    for (let j = start; j < end && j < samples.length; j++) {
      if (samples[j] > peak) peak = samples[j]
    }
    out.push(Number(Math.min(1, Math.max(0.1, peak)).toFixed(2)))
  }
  return out
}

export class VoiceAudioRecorder {
  private stream: MediaStream | null = null
  private recorder: MediaRecorder | null = null
  private audioCtx: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private chunks: Blob[] = []
  private rawPeaks: number[] = []
  private sampleRaf: number | null = null
  private startMs = 0
  private accumulatedMs = 0
  private paused = false
  private stopped = false
  private activeMimeType = "audio/webm"
  private onLevel?: (level: number, elapsedSec: number) => void
  private onAutoStop?: () => void

  async start(callbacks?: {
    onLevel?: (level: number, elapsedSec: number) => void
    onAutoStop?: () => void
  }): Promise<void> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone recording is not supported in this browser.")
    }
    if (typeof MediaRecorder === "undefined") {
      throw new Error("Audio recording is not supported in this browser.")
    }

    this.onLevel = callbacks?.onLevel
    this.onAutoStop = callbacks?.onAutoStop
    this.chunks = []
    this.rawPeaks = []
    this.accumulatedMs = 0
    this.paused = false
    this.stopped = false

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
    this.stream = stream

    const mime = pickBestAudioMimeType()
    const isMp4 = mime.startsWith("audio/mp4")
    const options: MediaRecorderOptions = {
      // 32 kbps for AAC/MP4 (clean on Apple hardware encoder), 24 kbps for Opus/WebM
      audioBitsPerSecond: isMp4 ? 32000 : 24000,
      ...(mime ? { mimeType: mime } : {}),
    }

    let recorder: MediaRecorder
    try {
      recorder = new MediaRecorder(stream, options)
    } catch {
      recorder = new MediaRecorder(stream)
    }
    this.recorder = recorder
    const rawRecMime = recorder.mimeType || mime || "audio/webm"
    this.activeMimeType = rawRecMime.replace(/^video\//i, "audio/")

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data)
      }
    }

    // Live RMS amplitude sampler for WhatsApp waveform bars
    try {
      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (AudioContextCtor) {
        const ctx = new AudioContextCtor()
        const src = ctx.createMediaStreamSource(stream)
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 256
        src.connect(analyser)
        this.audioCtx = ctx
        this.analyser = analyser
      }
    } catch {
      // Waveform falls back cleanly if AudioContext is restricted
    }

    this.startMs = performance.now()
    recorder.start(200)
    this.pumpLevelSampler()
  }

  private getElapsedMs(): number {
    if (this.paused) return this.accumulatedMs
    return this.accumulatedMs + (performance.now() - this.startMs)
  }

  private pumpLevelSampler(): void {
    const dataBuf = this.analyser ? new Uint8Array(this.analyser.fftSize) : null
    let lastSampleTime = 0

    const tick = (now: number) => {
      if (this.stopped) return
      const elapsedSec = this.getElapsedMs() / 1000
      if (elapsedSec >= MAX_RECORDING_SEC) {
        this.onAutoStop?.()
        return
      }

      if (!this.paused && now - lastSampleTime >= 55) {
        lastSampleTime = now
        let level = 0.14
        if (this.analyser && dataBuf) {
          this.analyser.getByteTimeDomainData(dataBuf)
          let sumSq = 0
          for (let i = 0; i < dataBuf.length; i++) {
            const norm = (dataBuf[i] - 128) / 128
            sumSq += norm * norm
          }
          const rms = Math.sqrt(sumSq / dataBuf.length)
          level = Math.min(1, Math.max(0.1, rms * 3.8))
        }
        this.rawPeaks.push(level)
        this.onLevel?.(level, elapsedSec)
      }
      this.sampleRaf = requestAnimationFrame(tick)
    }

    this.sampleRaf = requestAnimationFrame(tick)
  }

  pause(): void {
    if (this.paused || this.stopped || !this.recorder) return
    if (this.recorder.state === "recording") {
      try {
        this.recorder.pause()
      } catch {
        // Some older Safari builds ignore pause
      }
      this.accumulatedMs += performance.now() - this.startMs
      this.paused = true
    }
  }

  resume(): void {
    if (!this.paused || this.stopped || !this.recorder) return
    if (this.recorder.state === "paused") {
      try {
        this.recorder.resume()
      } catch {
        // ignore
      }
    }
    this.startMs = performance.now()
    this.paused = false
  }

  isPaused(): boolean {
    return this.paused
  }

  private cleanupResources(): void {
    this.stopped = true
    if (this.sampleRaf !== null) {
      cancelAnimationFrame(this.sampleRaf)
      this.sampleRaf = null
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {})
      this.audioCtx = null
      this.analyser = null
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop()
      }
      this.stream = null
    }
  }

  cancel(): void {
    if (this.recorder && this.recorder.state !== "inactive") {
      try {
        this.recorder.ondataavailable = null
        this.recorder.stop()
      } catch {
        // ignore
      }
    }
    this.recorder = null
    this.chunks = []
    this.cleanupResources()
  }

  async stop(): Promise<RecordedVoiceClip> {
    const durationSec = Math.max(0.1, Number((this.getElapsedMs() / 1000).toFixed(2)))
    const recorder = this.recorder
    if (!recorder || recorder.state === "inactive") {
      this.cleanupResources()
      throw new Error("No active audio recording.")
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => {
        const mime = recorder.mimeType || this.activeMimeType || "audio/webm"
        resolve(new Blob(this.chunks, { type: mime }))
      }
      recorder.onerror = () => reject(new Error("Audio recording failed."))
      try {
        recorder.stop()
      } catch (err) {
        reject(err instanceof Error ? err : new Error("Failed to stop recording."))
      }
    })

    const rawFinalMime = blob.type || this.activeMimeType || "audio/webm"
    const mimeType = rawFinalMime.replace(/^video\//i, "audio/")
    const arrayBuffer = await blob.arrayBuffer()
    const bytes = new Uint8Array(arrayBuffer)
    const waveform = downsampleWaveform(this.rawPeaks, TARGET_BAR_COUNT)

    this.recorder = null
    this.chunks = []
    this.cleanupResources()

    return {
      bytes,
      mimeType,
      durationSec,
      waveform,
    }
  }
}

export function formatVoiceDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  return `${mins}:${String(secs).padStart(2, "0")}`
}

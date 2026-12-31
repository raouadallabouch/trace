import fs from "node:fs"
import path from "node:path"
import zlib from "node:zlib"
import { fileURLToPath } from "node:url"

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const publicDir = path.join(rootDir, "public")
const iconsDir = path.join(publicDir, "icons")
fs.mkdirSync(iconsDir, { recursive: true })

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii")
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([typeBuf, data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([lenBuf, body, crcBuf])
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }

  const idat = zlib.deflateSync(raw, { level: 9 })
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ])
}

function hexToRgb(hex) {
  const clean = hex.replace("#", "")
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

function renderTraceIcon(size, maskable = false) {
  const buf = Buffer.alloc(size * size * 4)

  function fillRect(x, y, w, h, hex) {
    const [r, g, b] = hexToRgb(hex)
    const x0 = Math.max(0, Math.round(x))
    const y0 = Math.max(0, Math.round(y))
    const x1 = Math.min(size, Math.round(x + w))
    const y1 = Math.min(size, Math.round(y + h))
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const idx = (py * size + px) * 4
        buf[idx] = r
        buf[idx + 1] = g
        buf[idx + 2] = b
        buf[idx + 3] = 255
      }
    }
  }

  // Crisp Swiss white background
  fillRect(0, 0, size, size, "#ffffff")

  // Inner coordinate system mapped from 64x64 viewBox
  const pad = maskable ? size * 0.14 : 0
  const inner = size - pad * 2
  const s = inner / 64
  const rx = (v) => pad + v * s
  const rw = (v) => v * s

  if (!maskable) {
    // Crisp architectural frame border
    const bw = Math.max(2, Math.round(4 * s))
    fillRect(0, 0, size, bw, "#0f0f11")
    fillRect(0, size - bw, size, bw, "#0f0f11")
    fillRect(0, 0, bw, size, "#0f0f11")
    fillRect(size - bw, 0, bw, size, "#0f0f11")
  } else {
    // Subtle inner hairline frame within maskable safe zone
    const bw = Math.max(2, Math.round(2.5 * s))
    fillRect(rx(4), rx(4), rw(56), bw, "#0f0f11")
    fillRect(rx(4), rx(60) - bw, rw(56), bw, "#0f0f11")
    fillRect(rx(4), rx(4), bw, rw(56), "#0f0f11")
    fillRect(rx(60) - bw, rx(4), bw, rw(56), "#0f0f11")
  }

  // Architectural T mark
  fillRect(rx(12), rx(13), rw(40), rw(8), "#0f0f11")
  fillRect(rx(28), rx(21), rw(8), rw(30), "#0f0f11")

  // Signature 5-step Cobalt Blue ledger trace bars (right)
  fillRect(rx(40), rx(27), rw(12), rw(4), "#0052ff")
  fillRect(rx(40), rx(33), rw(12), rw(4), "#2563eb")
  fillRect(rx(40), rx(39), rw(12), rw(4), "#3b82f6")
  fillRect(rx(40), rx(45), rw(12), rw(6), "#70aaff")

  // Editorial ledger lines (left)
  fillRect(rx(12), rx(27), rw(12), rw(3), "#0052ff")
  fillRect(rx(12), rx(34), rw(8), rw(3), "#d4d4d8")
  fillRect(rx(12), rx(41), rw(10), rw(3), "#d4d4d8")
  fillRect(rx(12), rx(48), rw(12), rw(3), "#d4d4d8")

  return encodePng(size, size, buf)
}

fs.writeFileSync(path.join(publicDir, "apple-touch-icon.png"), renderTraceIcon(180, false))
fs.writeFileSync(path.join(iconsDir, "icon-192.png"), renderTraceIcon(192, false))
fs.writeFileSync(path.join(iconsDir, "icon-512.png"), renderTraceIcon(512, false))
fs.writeFileSync(path.join(iconsDir, "icon-maskable-512.png"), renderTraceIcon(512, true))
console.log("[generate-icons] Generated Swiss-editorial Trace PWA PNG icons.")

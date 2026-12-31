import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const sqlDistDir = path.join(rootDir, "node_modules", "sql.js", "dist")
const destDir = path.join(rootDir, "public", "wasm")

const wasmFiles = ["sql-wasm-browser.wasm", "sql-wasm.wasm"]

if (!fs.existsSync(sqlDistDir)) {
  console.warn("[copy-wasm] node_modules/sql.js/dist not found yet, skipping.")
  process.exit(0)
}

fs.mkdirSync(destDir, { recursive: true })

for (const filename of wasmFiles) {
  const src = path.join(sqlDistDir, filename)
  const dest = path.join(destDir, filename)
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, dest)
    console.log(`[copy-wasm] Copied ${filename} -> public/wasm/${filename}`)
  }
}

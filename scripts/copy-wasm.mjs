import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const srcWasm = path.join(rootDir, "node_modules", "sql.js", "dist", "sql-wasm.wasm")
const destDir = path.join(rootDir, "public", "wasm")
const destWasm = path.join(destDir, "sql-wasm.wasm")

if (!fs.existsSync(srcWasm)) {
  console.warn("[copy-wasm] sql-wasm.wasm not found yet, skipping.")
  process.exit(0)
}

fs.mkdirSync(destDir, { recursive: true })
fs.copyFileSync(srcWasm, destWasm)
console.log("[copy-wasm] Copied sql-wasm.wasm -> public/wasm/sql-wasm.wasm")

# Trace — Personal Finance AI Accountant PWA

**Trace** is a 100% static, installable Progressive Web App (PWA) personal finance AI accountant with **zero backend server**, **zero committed secrets**, and **zero personal data in Git**.

All financial data lives strictly on your device inside a real **SQLite 3 WebAssembly (`sql.js`)** database persisted to **IndexedDB**, controlled by **DeepSeek V4.1 Flash (`deepseek-flash`)** over direct browser HTTPS + CORS.

---

## Key Capabilities

- **100% On-Device SQLite Database**: Ships with a clean core ledger schema (`accounts`, `transactions`, `financial_notes`, `audit_log`) and gives the AI full dynamic SQL access (`CREATE TABLE`, `ALTER TABLE`, `INSERT`, `UPDATE`, `DELETE`, `SELECT`) to evolve your database as your financial life grows.
- **Exact Code-Backed Math (Zero Mental Math)**: Every sum, percentage, balance delta, and age-to-DOB estimation runs through a safe `decimal.js` engine or SQLite aggregations—never LLM arithmetic.
- **Strict Accountant Discrepancy Rule**: If you state a new balance without explaining why it changed, Trace calculates the exact difference, holds off on modifying the database, and questions you like a real accountant before ever recording a confirmed `reconciliation_adjustment`.
- **No-Guessing Currency Rule**: Default currency starts unset in Settings. Trace never guesses your currency—when you mention a currency for the first time (e.g., `dh` / `MAD`), it asks whether you want to save it as your default currency and writes it to Settings only after confirmation.
- **Paraphrased Audit Reasons & 1-Tap Undo**: Every balance change requires a clean, normalized accountant note stored in `transactions` and `audit_log`, backed by a rolling 50-slot IndexedDB pre-write binary snapshot ring buffer for instant 1-tap Undo.
- **Auto-Syncing Local Profile**: Optional Settings fields (`Full Name`, `Gender` — strictly `Male` / `Female` / unset, and `Date of Birth`) stay strictly on-device and can be updated automatically by the AI if you mention them naturally in chat.
- **DeepSeek V4.1 Flash Thinking Toggle**: Dedicated **`Think`** button directly inside the chat input box (ON by default), with proper multi-turn `reasoning_content` preservation across tool-call loops.
- **Bilingual English + MSA Arabic**: Automatic RTL detection and `Cairo` Arabic typography alongside `Inter`, `Mona Sans`, and `DepartureMono`.
- **Zero-Knowledge End-to-End Encrypted WAL Sync + Offline Read-Only Mode**: Connect a free personal [Turso](https://turso.tech) database (`libsql://...` + Auth Token) and set a client-side **Secret Encryption Key** on your iPhone & Mac. Trace encrypts every write locally with **Web Crypto PBKDF2-SHA256 (250k iterations) + AES-256-GCM** into an append-only encrypted WAL (`_trace_vault_ops`) with rolling 5-checkpoint retention (`_trace_vault_checkpoints`) — uploading only tiny encrypted deltas on normal writes, replaying only missing ops on sync, and automatically scrubbing all legacy plaintext tables from Turso. While offline, your phone switches strictly to **Offline Read-Only** mode.
- **1-Tap Local Backup & Restore**: Export/import raw `.sqlite` databases or full `.json` backups (API keys & cloud tokens are strictly excluded from all exports).

---

## Privacy Architecture

- **No backend server**: Deployed as static assets on GitHub Pages.
- **API Key isolation**: Your DeepSeek API key is saved only in your device's `localStorage`, sent directly to `https://api.deepseek.com`, and never included in `.sqlite` or `.json` backups.
- **Offline Database View**: Browse, search, edit, run SQL, and undo changes completely offline with zero API calls.

---

## Development & Verification

```bash
npm install
npm run typecheck
npm test
npm run dev
npm run build
```

Deployments to GitHub Pages run automatically via `.github/workflows/deploy.yml` on push to `main`.

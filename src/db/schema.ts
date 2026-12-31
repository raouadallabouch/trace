/**
 * Core SQLite schema bootstrapped automatically on a fresh Trace device.
 * Contains ZERO personal user data and ZERO hardcoded currency defaults.
 */
export const CORE_TABLES = new Set([
  "accounts",
  "transactions",
  "debts",
  "financial_notes",
  "audit_log",
])

export const DEBTS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS debts (
  id TEXT PRIMARY KEY,
  person TEXT NOT NULL CHECK (length(trim(person)) > 0),
  direction TEXT NOT NULL CHECK (direction IN ('owed_to_me', 'i_owe')),
  original_amount REAL NOT NULL CHECK (original_amount > 0),
  remaining_amount REAL NOT NULL CHECK (remaining_amount >= 0),
  currency TEXT NOT NULL CHECK (length(trim(currency)) > 0),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled')),
  account_id TEXT REFERENCES accounts(id) ON UPDATE CASCADE ON DELETE SET NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`

export const DEBTS_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_debts_status_direction ON debts(status, direction, updated_at DESC)`

export const INITIAL_SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  institution TEXT,
  account_type TEXT NOT NULL DEFAULT 'checking',
  currency TEXT NOT NULL CHECK (length(trim(currency)) > 0),
  balance REAL NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  counterparty_account_id TEXT REFERENCES accounts(id) ON UPDATE CASCADE ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN (
    'income',
    'expense',
    'transfer_in',
    'transfer_out',
    'opening_balance',
    'reconciliation_adjustment'
  )),
  amount REAL NOT NULL,
  balance_after REAL,
  currency TEXT NOT NULL CHECK (length(trim(currency)) > 0),
  category TEXT,
  merchant_or_party TEXT,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  audit_batch_id TEXT
);

CREATE TABLE IF NOT EXISTS financial_notes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tag TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

${DEBTS_TABLE_SQL};

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('ai', 'user')),
  tool_name TEXT NOT NULL,
  action_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  sql_executed TEXT,
  affected_tables TEXT,
  snapshot_id TEXT,
  reverted_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_transactions_account_date ON transactions(account_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_occurred_at ON transactions(occurred_at DESC);
${DEBTS_INDEX_SQL};
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON audit_log(created_at DESC);
`

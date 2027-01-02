export type GenderOption = "Male" | "Female" | null
export type ThemeMode = "system" | "light" | "dark"

export interface UserProfile {
  fullName: string | null
  gender: GenderOption
  dateOfBirth: string | null // ISO YYYY-MM-DD
  dobIsEstimated: boolean
}

export interface AiMemoryItem {
  id: string
  content: string
  category?: string | null
  updatedAt: string
}

export interface TokenUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

export interface VoiceTranscriptionSettings {
  apiKey: string
  language: string // "auto" or BCP-47 code
  wordTimestamps: boolean
  speakerLabels: boolean
  smartTranscription: boolean
  customVocabulary: string[]
}

export type SystemPromptSectionKey = "shared" | "accountant" | "analyst" | "advisor"

export interface SystemPromptOverrides {
  shared: string | null
  accountant: string | null
  analyst: string | null
  advisor: string | null
}

export interface AppSettings {
  apiKey: string
  apiBaseUrl: string
  model: string
  thinkingEnabled: boolean
  showTokenUsage: boolean
  tokenUsageTotals: TokenUsage
  voiceTranscription: VoiceTranscriptionSettings
  themeMode: ThemeMode
  defaultCurrency: string | null // Strictly unset (null) until user sets or confirms
  tursoUrl: string
  tursoAuthToken: string
  tursoEncryptionKey: string // Client-side E2EE secret (never sent to cloud, never exported)
  tursoLastSyncedAt: string | null
  customInstructions: string
  systemPromptOverrides: SystemPromptOverrides
  aiMemories: AiMemoryItem[]
  profile: UserProfile
}

export type CloudSyncState =
  | "local_only"
  | "syncing"
  | "synced"
  | "offline_readonly"
  | "error"

export type AccountType =
  | "checking"
  | "savings"
  | "passbook"
  | "cash"
  | "credit"
  | "investment"
  | "wallet"
  | "other"

export interface AccountRow {
  id: string
  name: string
  institution: string | null
  account_type: AccountType | string
  currency: string
  balance: number
  is_archived: number
  notes: string | null
  created_at: string
  updated_at: string
}

export type TransactionType =
  | "income"
  | "expense"
  | "transfer_in"
  | "transfer_out"
  | "opening_balance"
  | "reconciliation_adjustment"

export type ChatChannelId = "accountant" | "calculator" | "analyst" | "advisor"

export type DebtDirection = "owed_to_me" | "i_owe"
export type DebtStatus = "open" | "settled"

export interface DebtRow {
  id: string
  person: string
  direction: DebtDirection
  original_amount: number
  remaining_amount: number
  currency: string
  status: DebtStatus
  account_id: string | null
  reason: string
  occurred_at: string
  created_at: string
  updated_at: string
}

export interface TransactionRow {
  id: string
  account_id: string
  counterparty_account_id: string | null
  type: TransactionType
  amount: number
  balance_after: number | null
  currency: string
  category: string | null
  merchant_or_party: string | null
  reason: string
  occurred_at: string
  created_at: string
  audit_batch_id: string | null
}

export interface AuditLogRow {
  id: number
  batch_id: string
  actor: "ai" | "user"
  tool_name: string
  action_type: string
  summary: string
  reason: string
  sql_executed: string | null
  affected_tables: string | null
  snapshot_id: string | null
  reverted_at: string | null
  created_at: string
}

export interface ColumnInfo {
  cid: number
  name: string
  type: string
  notnull: number
  dflt_value: string | null
  pk: number
}

export interface ForeignKeyInfo {
  id: number
  seq: number
  table: string
  from: string
  to: string
  on_update: string
  on_delete: string
}

export interface TableSchemaInfo {
  name: string
  sql: string
  rowCount: number
  columns: ColumnInfo[]
  foreignKeys: ForeignKeyInfo[]
  isCore: boolean
}

export interface SqlQueryResult {
  columns: string[]
  rows: Record<string, unknown>[]
  rowCount: number
  truncated: boolean
}

export interface ToolExecutionReceipt {
  id: string
  toolName: string
  status: "success" | "declined" | "error"
  mutatedDb: boolean
  summary: string
  reason?: string
  sql?: string
  snapshotId?: string
  undone?: boolean
  affectedTables?: string[]
  balanceChange?: {
    accountName: string
    currency: string
    before: number
    after: number
    delta: number
  }
  profileChanges?: Record<string, unknown>
  rawArgs?: Record<string, unknown>
  errorMessage?: string
}

export interface DeepSeekToolCall {
  id: string
  type: "function"
  function: {
    name: string
    arguments: string
  }
}

export interface VoiceMessageMeta {
  audioId: string
  durationSec: number
  mimeType: string
  waveform: number[]
  transcript: string
  transcribing?: boolean
  transcriptionError?: string
}

export type RichChatCard =
  | {
      kind: "balance"
      title: string
      accounts: Array<{
        id: string
        name: string
        institution?: string | null
        accountType: string
        balance: number
        currency: string
      }>
      totals?: Array<{ currency: string; total: number }>
    }
  | {
      kind: "debt"
      debts: Array<{
        id: string
        person: string
        direction: DebtDirection
        originalAmount: number
        remainingAmount: number
        currency: string
        status: DebtStatus
        occurredAt: string
        reason?: string
      }>
    }
  | {
      kind: "receipt"
      receiptId: string
      tone: "create" | "update" | "delete" | "transfer" | "memory"
      label: string
      title: string
      subtitle?: string
      amountText?: string
      amountPositive?: boolean
      badge?: string
      date?: string
      fromLabel?: string
      toLabel?: string
      balanceBefore?: string
      balanceAfter?: string
      snapshotId?: string
      undone?: boolean
    }

export interface AudioBlobRecord {
  id: string
  mimeType: string
  bytes: Uint8Array
  createdAt: string
}

export interface ChatMessage {
  id: string
  channelId?: ChatChannelId
  role: "user" | "assistant"
  content: string
  reasoningContent?: string
  toolReceipts?: ToolExecutionReceipt[]
  richCards?: RichChatCard[]
  voiceMeta?: VoiceMessageMeta
  tokenUsage?: TokenUsage
  /** Local automatic reply (e.g. empty voice note notice) — never sent to AI history */
  localOnly?: boolean
  createdAt: string
  error?: string
  /** Optional metadata for zero-AI local calculator tape entries */
  calcMeta?: {
    rawExpression: string
    resolvedExpression?: string
    exactResult: string
    formattedResult: string
  }
  /** Stored raw API turn history for preserving exact DeepSeek thinking+tool traces */
  apiTurnMessages?: DeepSeekApiMessage[]
}

export interface DeepSeekApiMessage {
  role: "system" | "user" | "assistant" | "tool"
  content: string | null
  reasoning_content?: string | null
  tool_calls?: DeepSeekToolCall[]
  tool_call_id?: string
}

export interface SnapshotRecord {
  id: string
  batchId: string
  summary: string
  createdAt: string
  bytes: Uint8Array
}

export interface FullJsonBackup {
  format: "trace-backup-v1"
  exportedAt: string
  sqliteBase64: string
  tables: Record<string, Record<string, unknown>[]>
  profile: UserProfile
  defaultCurrency: string | null
  chatMessages: ChatMessage[]
}

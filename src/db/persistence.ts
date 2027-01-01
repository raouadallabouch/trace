import { openDB, type DBSchema, type IDBPDatabase } from "idb"
import type { AudioBlobRecord, ChatMessage, SnapshotRecord } from "@/types"

const IDB_NAME = "trace_local_store_v1"
const IDB_VERSION = 2
const MAX_SNAPSHOTS = 50

interface TraceIdbSchema extends DBSchema {
  sqlite_files: {
    key: string
    value: {
      key: string
      bytes: Uint8Array
      syncedSeq?: number | null
      updatedAt: string
    }
  }
  snapshots: {
    key: string
    value: SnapshotRecord
    indexes: { "by-created": string }
  }
  chat_messages: {
    key: string
    value: ChatMessage
    indexes: { "by-created": string }
  }
  audio_blobs: {
    key: string
    value: AudioBlobRecord
    indexes: { "by-created": string }
  }
}

export interface PersistenceAdapter {
  loadSqliteBytes(): Promise<Uint8Array | null>
  saveSqliteBytes(bytes: Uint8Array): Promise<void>
  loadSyncedSeq(): Promise<number | null>
  saveSyncedSeq(seq: number | null): Promise<void>
  saveSnapshot(record: SnapshotRecord): Promise<void>
  getSnapshot(id: string): Promise<SnapshotRecord | null>
  listSnapshots(): Promise<SnapshotRecord[]>
  clearSnapshots(): Promise<void>
  loadChatMessages(): Promise<ChatMessage[]>
  saveChatMessages(messages: ChatMessage[]): Promise<void>
  clearChatMessages(): Promise<void>
  saveAudioBlob(record: AudioBlobRecord): Promise<void>
  getAudioBlob(id: string): Promise<AudioBlobRecord | null>
  deleteAudioBlobs(ids: string[]): Promise<void>
  clearAudioBlobs(): Promise<void>
  clearAllSqliteAndSnapshots(): Promise<void>
  getStorageEstimate(): Promise<{ usageBytes: number | null; quotaBytes: number | null }>
}

/** Browser IndexedDB persistence adapter */
class IndexedDbPersistence implements PersistenceAdapter {
  private dbPromise: Promise<IDBPDatabase<TraceIdbSchema>> | null = null

  private getDb(): Promise<IDBPDatabase<TraceIdbSchema>> {
    if (!this.dbPromise) {
      this.dbPromise = openDB<TraceIdbSchema>(IDB_NAME, IDB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains("sqlite_files")) {
            db.createObjectStore("sqlite_files", { keyPath: "key" })
          }
          if (!db.objectStoreNames.contains("snapshots")) {
            const snapStore = db.createObjectStore("snapshots", { keyPath: "id" })
            snapStore.createIndex("by-created", "createdAt")
          }
          if (!db.objectStoreNames.contains("chat_messages")) {
            const chatStore = db.createObjectStore("chat_messages", { keyPath: "id" })
            chatStore.createIndex("by-created", "createdAt")
          }
          if (!db.objectStoreNames.contains("audio_blobs")) {
            const audioStore = db.createObjectStore("audio_blobs", { keyPath: "id" })
            audioStore.createIndex("by-created", "createdAt")
          }
        },
      })
    }
    return this.dbPromise
  }

  async loadSqliteBytes(): Promise<Uint8Array | null> {
    const db = await this.getDb()
    const entry = await db.get("sqlite_files", "main")
    if (!entry?.bytes) return null
    return entry.bytes instanceof Uint8Array ? entry.bytes : new Uint8Array(entry.bytes)
  }

  async saveSqliteBytes(bytes: Uint8Array): Promise<void> {
    const db = await this.getDb()
    const existing = await db.get("sqlite_files", "main")
    await db.put("sqlite_files", {
      key: "main",
      bytes: new Uint8Array(bytes),
      syncedSeq: existing?.syncedSeq ?? null,
      updatedAt: new Date().toISOString(),
    })
  }

  async loadSyncedSeq(): Promise<number | null> {
    const db = await this.getDb()
    const entry = await db.get("sqlite_files", "main")
    return typeof entry?.syncedSeq === "number" ? entry.syncedSeq : null
  }

  async saveSyncedSeq(seq: number | null): Promise<void> {
    const db = await this.getDb()
    const existing = await db.get("sqlite_files", "main")
    if (!existing) return
    await db.put("sqlite_files", {
      ...existing,
      syncedSeq: seq,
      updatedAt: new Date().toISOString(),
    })
  }

  async saveSnapshot(record: SnapshotRecord): Promise<void> {
    const db = await this.getDb()
    const tx = db.transaction("snapshots", "readwrite")
    await tx.store.put({
      ...record,
      bytes: new Uint8Array(record.bytes),
    })

    // Prune oldest snapshots beyond MAX_SNAPSHOTS
    const all = await tx.store.index("by-created").getAllKeys()
    if (all.length > MAX_SNAPSHOTS) {
      const toDelete = all.slice(0, all.length - MAX_SNAPSHOTS)
      for (const key of toDelete) {
        await tx.store.delete(key)
      }
    }
    await tx.done
  }

  async getSnapshot(id: string): Promise<SnapshotRecord | null> {
    const db = await this.getDb()
    const rec = await db.get("snapshots", id)
    if (!rec) return null
    return {
      ...rec,
      bytes: rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes),
    }
  }

  async listSnapshots(): Promise<SnapshotRecord[]> {
    const db = await this.getDb()
    const all = await db.getAllFromIndex("snapshots", "by-created")
    return all.reverse()
  }

  async clearSnapshots(): Promise<void> {
    const db = await this.getDb()
    await db.clear("snapshots")
  }

  async loadChatMessages(): Promise<ChatMessage[]> {
    const db = await this.getDb()
    return db.getAllFromIndex("chat_messages", "by-created")
  }

  async saveChatMessages(messages: ChatMessage[]): Promise<void> {
    const db = await this.getDb()
    const tx = db.transaction("chat_messages", "readwrite")
    await tx.store.clear()
    for (const msg of messages) {
      await tx.store.put(msg)
    }
    await tx.done
  }

  async clearChatMessages(): Promise<void> {
    const db = await this.getDb()
    await db.clear("chat_messages")
  }

  async saveAudioBlob(record: AudioBlobRecord): Promise<void> {
    const db = await this.getDb()
    await db.put("audio_blobs", {
      ...record,
      bytes: new Uint8Array(record.bytes),
    })
  }

  async getAudioBlob(id: string): Promise<AudioBlobRecord | null> {
    const db = await this.getDb()
    const rec = await db.get("audio_blobs", id)
    if (!rec) return null
    return {
      ...rec,
      bytes: rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes),
    }
  }

  async deleteAudioBlobs(ids: string[]): Promise<void> {
    if (ids.length === 0) return
    const db = await this.getDb()
    const tx = db.transaction("audio_blobs", "readwrite")
    for (const id of ids) {
      await tx.store.delete(id)
    }
    await tx.done
  }

  async clearAudioBlobs(): Promise<void> {
    const db = await this.getDb()
    await db.clear("audio_blobs")
  }

  async clearAllSqliteAndSnapshots(): Promise<void> {
    const db = await this.getDb()
    await db.clear("sqlite_files")
    await db.clear("snapshots")
  }

  async getStorageEstimate(): Promise<{ usageBytes: number | null; quotaBytes: number | null }> {
    if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate()
        return {
          usageBytes: est.usage ?? null,
          quotaBytes: est.quota ?? null,
        }
      } catch {
        return { usageBytes: null, quotaBytes: null }
      }
    }
    return { usageBytes: null, quotaBytes: null }
  }
}

/** In-memory adapter used seamlessly in Node/Vitest tests */
export class MemoryPersistence implements PersistenceAdapter {
  private sqliteBytes: Uint8Array | null = null
  private syncedSeq: number | null = null
  private snapshots = new Map<string, SnapshotRecord>()
  private messages: ChatMessage[] = []
  private audioBlobs = new Map<string, AudioBlobRecord>()

  async loadSqliteBytes(): Promise<Uint8Array | null> {
    return this.sqliteBytes ? new Uint8Array(this.sqliteBytes) : null
  }

  async saveSqliteBytes(bytes: Uint8Array): Promise<void> {
    this.sqliteBytes = new Uint8Array(bytes)
  }

  async loadSyncedSeq(): Promise<number | null> {
    return this.syncedSeq
  }

  async saveSyncedSeq(seq: number | null): Promise<void> {
    this.syncedSeq = seq
  }

  async saveSnapshot(record: SnapshotRecord): Promise<void> {
    this.snapshots.set(record.id, { ...record, bytes: new Uint8Array(record.bytes) })
    if (this.snapshots.size > MAX_SNAPSHOTS) {
      const oldestKey = this.snapshots.keys().next().value
      if (oldestKey) this.snapshots.delete(oldestKey)
    }
  }

  async getSnapshot(id: string): Promise<SnapshotRecord | null> {
    const rec = this.snapshots.get(id)
    return rec ? { ...rec, bytes: new Uint8Array(rec.bytes) } : null
  }

  async listSnapshots(): Promise<SnapshotRecord[]> {
    return Array.from(this.snapshots.values()).reverse()
  }

  async clearSnapshots(): Promise<void> {
    this.snapshots.clear()
  }

  async loadChatMessages(): Promise<ChatMessage[]> {
    return [...this.messages]
  }

  async saveChatMessages(messages: ChatMessage[]): Promise<void> {
    this.messages = [...messages]
  }

  async clearChatMessages(): Promise<void> {
    this.messages = []
  }

  async saveAudioBlob(record: AudioBlobRecord): Promise<void> {
    this.audioBlobs.set(record.id, { ...record, bytes: new Uint8Array(record.bytes) })
  }

  async getAudioBlob(id: string): Promise<AudioBlobRecord | null> {
    const rec = this.audioBlobs.get(id)
    return rec ? { ...rec, bytes: new Uint8Array(rec.bytes) } : null
  }

  async deleteAudioBlobs(ids: string[]): Promise<void> {
    for (const id of ids) {
      this.audioBlobs.delete(id)
    }
  }

  async clearAudioBlobs(): Promise<void> {
    this.audioBlobs.clear()
  }

  async clearAllSqliteAndSnapshots(): Promise<void> {
    this.sqliteBytes = null
    this.syncedSeq = null
    this.snapshots.clear()
  }

  async getStorageEstimate(): Promise<{ usageBytes: number | null; quotaBytes: number | null }> {
    return {
      usageBytes: this.sqliteBytes ? this.sqliteBytes.byteLength : 0,
      quotaBytes: null,
    }
  }
}

export function createDefaultPersistence(): PersistenceAdapter {
  if (typeof indexedDB !== "undefined") {
    return new IndexedDbPersistence()
  }
  return new MemoryPersistence()
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.storage?.persist) {
    try {
      return await navigator.storage.persist()
    } catch {
      return false
    }
  }
  return false
}

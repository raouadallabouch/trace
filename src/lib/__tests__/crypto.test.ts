import { describe, expect, it } from "vitest"
import { decryptVaultPayload, encryptVaultPayload, generateStrongVaultKey } from "../crypto"

describe("Web Crypto AES-256-GCM zero-knowledge vault encryption", () => {
  it("encrypts and decrypts English + Arabic UTF-8 payloads with unique salt/IV per write", async () => {
    const secret = "trace-iphone-mac-key-2026"
    const plaintext = JSON.stringify({
      account: "Main Checking",
      balance: 4890.56,
      note: "حساب التوفير الرئيسي",
    })

    const ct1 = await encryptVaultPayload(plaintext, secret)
    const ct2 = await encryptVaultPayload(plaintext, secret)

    // Ciphertext must never leak plaintext and must randomize salt & IV each write
    expect(ct1).not.toContain("4890.56")
    expect(ct1).not.toContain("Main Checking")
    expect(ct1).not.toBe(ct2)

    expect(await decryptVaultPayload(ct1, secret)).toBe(plaintext)
    expect(await decryptVaultPayload(ct2, secret)).toBe(plaintext)
  })

  it("rejects wrong passphrases, empty keys, short keys, and tampered ciphertext", async () => {
    const secret = "correct-horse-battery"
    const ct = await encryptVaultPayload('{"secret":123}', secret)

    await expect(decryptVaultPayload(ct, "wrong-passphrase")).rejects.toThrow(
      /Incorrect Secret Encryption Key/i
    )
    await expect(decryptVaultPayload(ct, "")).rejects.toThrow(/End-to-End Encrypted/i)
    await expect(encryptVaultPayload("data", "123")).rejects.toThrow(/at least 6/i)

    // Tamper 1 character inside AES-GCM ciphertext -> authentication tag must fail
    const parsed = JSON.parse(ct) as { ct: string }
    const flipped =
      (parsed.ct[0] === "A" ? "B" : "A") + parsed.ct.slice(1)
    const tampered = JSON.stringify({ ...parsed, ct: flipped })
    await expect(decryptVaultPayload(tampered, secret)).rejects.toThrow(
      /Incorrect Secret Encryption Key/i
    )
  })

  it("generates strong grouped vault keys", () => {
    const k1 = generateStrongVaultKey()
    const k2 = generateStrongVaultKey()
    expect(k1).toMatch(/^[a-z0-9]{4}(-[a-z0-9]{4}){4}$/)
    expect(k1).not.toBe(k2)
  })
})

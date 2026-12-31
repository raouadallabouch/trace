import { describe, expect, it } from "vitest"
import { detectDirection, formatMoney, hasArabic, normalizeCurrencyCode } from "../rtl"

describe("rtl & currency normalization helpers", () => {
  it("detects English vs Modern Standard Arabic reading directions", () => {
    expect(detectDirection("I spent 45 dh on groceries today.")).toBe("ltr")
    expect(detectDirection("لدي 1500 درهم في حسابي النقدي")).toBe("rtl")
    expect(detectDirection("أريد إضافة حساب بنكي جديد في البنك")).toBe("rtl")
    expect(hasArabic("مرحبا")).toBe(true)
    expect(hasArabic("Hello 123")).toBe(false)
  })

  it("normalizes common currency aliases and Arabic terms cleanly", () => {
    expect(normalizeCurrencyCode("dh")).toBe("MAD")
    expect(normalizeCurrencyCode("DHS")).toBe("MAD")
    expect(normalizeCurrencyCode("درهم")).toBe("MAD")
    expect(normalizeCurrencyCode("$")).toBe("USD")
    expect(normalizeCurrencyCode("€")).toBe("EUR")
    expect(normalizeCurrencyCode("usd")).toBe("USD")
  })

  it("formats signed and unsigned currency amounts", () => {
    expect(formatMoney(1500, "MAD")).toBe("1,500.00 MAD")
    expect(formatMoney(250.5, "MAD", true)).toBe("+250.50 MAD")
    expect(formatMoney(-85, "MAD", true)).toBe("-85.00 MAD")
  })
})

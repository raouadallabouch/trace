const ARABIC_CHAR_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/
const LATIN_CHAR_REGEX = /[A-Za-z]/

/** Returns true if text contains any Arabic script characters */
export function hasArabic(text: string): boolean {
  return ARABIC_CHAR_REGEX.test(text)
}

/**
 * Determines primary reading direction ("rtl" or "ltr") for a message or input.
 * Uses the first strong directional character when available, falling back to character ratio.
 */
export function detectDirection(text: string): "rtl" | "ltr" {
  if (!text) return "ltr"

  let arabicCount = 0
  let latinCount = 0
  let firstStrong: "rtl" | "ltr" | null = null

  for (const ch of text) {
    if (ARABIC_CHAR_REGEX.test(ch)) {
      arabicCount++
      if (!firstStrong) firstStrong = "rtl"
    } else if (LATIN_CHAR_REGEX.test(ch)) {
      latinCount++
      if (!firstStrong) firstStrong = "ltr"
    }
  }

  if (arabicCount === 0) return "ltr"
  if (latinCount === 0) return "rtl"
  if (arabicCount >= latinCount) return "rtl"
  return firstStrong === "rtl" && arabicCount >= 3 ? "rtl" : "ltr"
}

const CURRENCY_ALIASES: Record<string, string> = {
  DH: "MAD",
  DHS: "MAD",
  DIRHAM: "MAD",
  DIRHAMS: "MAD",
  "درهم": "MAD",
  "دراهم": "MAD",
  "د.م": "MAD",
  "د.م.": "MAD",
  $: "USD",
  DOLLAR: "USD",
  DOLLARS: "USD",
  "دولار": "USD",
  "€": "EUR",
  EURO: "EUR",
  EUROS: "EUR",
  "يورو": "EUR",
  "أورو": "EUR",
  "£": "GBP",
  POUND: "GBP",
  POUNDS: "GBP",
  "ريال": "SAR",
}

/** Normalizes currency symbols/aliases (e.g. dh, درهم, $) into uppercase ISO-like codes */
export function normalizeCurrencyCode(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  const upper = trimmed.toUpperCase()
  if (CURRENCY_ALIASES[trimmed]) return CURRENCY_ALIASES[trimmed]
  if (CURRENCY_ALIASES[upper]) return CURRENCY_ALIASES[upper]
  const cleanAlpha = upper.replace(/[^A-Z]/g, "")
  if (cleanAlpha.length >= 3 && cleanAlpha.length <= 5) {
    return cleanAlpha
  }
  return upper
}

export function formatMoney(amount: number, currency: string, showSign = false): string {
  const sign = showSign ? (amount > 0 ? "+" : amount < 0 ? "-" : "") : amount < 0 ? "-" : ""
  const abs = Math.abs(amount)
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${sign}${formatted} ${currency}`
}

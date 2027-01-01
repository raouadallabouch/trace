import Decimal from "decimal.js"
import type { AccountRow } from "@/types"

Decimal.set({
  precision: 28,
  rounding: Decimal.ROUND_HALF_UP,
})

type Token =
  | { type: "number"; value: string }
  | { type: "op"; value: "+" | "-" | "*" | "/" | "%" | "^" }
  | { type: "lparen" }
  | { type: "rparen" }

function tokenize(expr: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  const cleaned = expr.replace(/,/g, "").trim()

  while (i < cleaned.length) {
    const ch = cleaned[i]

    if (/\s/.test(ch)) {
      i++
      continue
    }

    if (/[0-9.]/.test(ch)) {
      let numStr = ""
      let dotCount = 0
      while (i < cleaned.length && /[0-9.]/.test(cleaned[i])) {
        if (cleaned[i] === ".") {
          dotCount++
          if (dotCount > 1) {
            throw new Error(`Invalid number literal near "${numStr}."`)
          }
        }
        numStr += cleaned[i]
        i++
      }
      if (numStr === ".") {
        throw new Error("Standalone decimal point is not a valid number")
      }
      tokens.push({ type: "number", value: numStr })
      continue
    }

    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "%" || ch === "^") {
      tokens.push({ type: "op", value: ch })
      i++
      continue
    }

    if (ch === "(") {
      tokens.push({ type: "lparen" })
      i++
      continue
    }

    if (ch === ")") {
      tokens.push({ type: "rparen" })
      i++
      continue
    }

    throw new Error(`Unsupported character "${ch}" in arithmetic expression`)
  }

  return tokens
}

/**
 * Safe recursive-descent arithmetic parser backed by Decimal.js (zero eval/Function).
 * Supports +, -, *, /, %, ^, parentheses, and unary +/-.
 */
export function evaluateExpression(expression: string): Decimal {
  const tokens = tokenize(expression)
  if (tokens.length === 0) {
    throw new Error("Empty arithmetic expression")
  }

  let pos = 0

  function peek(): Token | undefined {
    return tokens[pos]
  }

  function consume(): Token {
    const tok = tokens[pos]
    pos++
    return tok
  }

  function parseAddSub(): Decimal {
    let left = parseMulDiv()
    while (true) {
      const tok = peek()
      if (tok?.type === "op" && (tok.value === "+" || tok.value === "-")) {
        consume()
        const right = parseMulDiv()
        left = tok.value === "+" ? left.plus(right) : left.minus(right)
      } else {
        break
      }
    }
    return left
  }

  function parseMulDiv(): Decimal {
    let left = parsePower()
    while (true) {
      const tok = peek()
      if (tok?.type === "op" && (tok.value === "*" || tok.value === "/" || tok.value === "%")) {
        consume()
        const right = parsePower()
        if (tok.value === "*") {
          left = left.times(right)
        } else if (tok.value === "/") {
          if (right.isZero()) {
            throw new Error("Division by zero")
          }
          left = left.div(right)
        } else {
          if (right.isZero()) {
            throw new Error("Modulo by zero")
          }
          left = left.mod(right)
        }
      } else {
        break
      }
    }
    return left
  }

  function parsePower(): Decimal {
    const base = parseUnary()
    const tok = peek()
    if (tok?.type === "op" && tok.value === "^") {
      consume()
      const exponent = parsePower()
      if (exponent.abs().gt(1000)) {
        throw new Error("Exponent out of safe bounds")
      }
      return base.pow(exponent)
    }
    return base
  }

  function parseUnary(): Decimal {
    const tok = peek()
    if (tok?.type === "op" && tok.value === "+") {
      consume()
      return parseUnary()
    }
    if (tok?.type === "op" && tok.value === "-") {
      consume()
      return parseUnary().neg()
    }
    return parsePrimary()
  }

  function parsePrimary(): Decimal {
    const tok = peek()
    if (!tok) {
      throw new Error("Unexpected end of expression")
    }
    if (tok.type === "number") {
      consume()
      return new Decimal(tok.value)
    }
    if (tok.type === "lparen") {
      consume()
      const val = parseAddSub()
      const closing = peek()
      if (closing?.type !== "rparen") {
        throw new Error("Missing closing parenthesis")
      }
      consume()
      return val
    }
    throw new Error(`Unexpected token in expression`)
  }

  const result = parseAddSub()
  if (pos < tokens.length) {
    throw new Error("Unexpected trailing tokens in expression")
  }
  return result
}

export function roundMoney(value: number | string | Decimal, decimals = 2): number {
  return new Decimal(value).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber()
}

export function exactAdd(a: number | string, b: number | string, decimals = 2): number {
  return roundMoney(new Decimal(a).plus(new Decimal(b)), decimals)
}

export function exactDiff(reported: number | string, recorded: number | string, decimals = 2): number {
  return roundMoney(new Decimal(reported).minus(new Decimal(recorded)), decimals)
}

export function exactSum(values: Array<number | string>, decimals = 2): number {
  const total = values.reduce((acc, v) => acc.plus(new Decimal(v)), new Decimal(0))
  return roundMoney(total, decimals)
}

export function calculateAgeFromDob(dobIso: string, referenceDate: Date = new Date()): number | null {
  const trimmed = dobIso.trim()
  const refYear = referenceDate.getFullYear()
  const refMonth = referenceDate.getMonth() + 1
  const refDay = referenceDate.getDate()

  const yearOnly = /^(\d{4})$/.exec(trimmed)
  if (yearOnly) {
    const age = refYear - Number(yearOnly[1])
    return age >= 0 && age <= 130 ? age : null
  }

  const yearMonth = /^(\d{4})-(\d{2})$/.exec(trimmed)
  if (yearMonth) {
    const year = Number(yearMonth[1])
    const month = Number(yearMonth[2])
    if (month < 1 || month > 12) return null
    let age = refYear - year
    if (refMonth < month) age -= 1
    return age >= 0 && age <= 130 ? age : null
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null

  let age = refYear - year
  if (refMonth < month || (refMonth === month && refDay < day)) {
    age -= 1
  }
  return age >= 0 && age <= 130 ? age : null
}

/**
 * Computes ONLY the 4-digit birth year ("YYYY") from a user-stated age —
 * NEVER fabricates a month or day like "-01-01".
 */
export function estimateBirthYearFromAge(ageYears: number, referenceDate: Date = new Date()): string {
  if (!Number.isFinite(ageYears) || ageYears < 1 || ageYears > 120) {
    throw new Error("Age must be between 1 and 120")
  }
  const birthYear = referenceDate.getFullYear() - Math.floor(ageYears)
  return String(birthYear)
}

/** Alias kept for backwards compatibility; returns YYYY only (no fabricated month/day). */
export const estimateDobFromAge = estimateBirthYearFromAge

export interface CalculateToolInput {
  expression?: string
  operation?:
    | "evaluate"
    | "diff"
    | "sum"
    | "average"
    | "percent"
    | "age_to_birth_year"
    | "age_to_dob"
    | "date_offset"
  values?: Array<number | string>
  recorded_balance?: number | string
  reported_balance?: number | string
  part?: number | string
  whole?: number | string
  age?: number | string
  base_datetime?: string
  delta_minutes?: number | string
  delta_hours?: number | string
  delta_days?: number | string
  delta_months?: number | string
  delta_years?: number | string
  precision?: "minute" | "date" | "month" | "year"
  decimals?: number
}

export interface CalculateToolResult {
  operation: string
  exactString: string
  rounded: number
  details: Record<string, unknown>
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string") {
    const cleaned = value.replace(/,/g, "").trim()
    if (!cleaned) return null
    const parsed = Number(cleaned)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function pad2(n: number): string {
  return String(n).padStart(2, "0")
}

function formatLocalDateWithPrecision(
  d: Date,
  precision: "minute" | "date" | "month" | "year"
): string {
  const yyyy = String(d.getFullYear())
  const mm = pad2(d.getMonth() + 1)
  const dd = pad2(d.getDate())
  const hh = pad2(d.getHours())
  const min = pad2(d.getMinutes())
  if (precision === "year") return yyyy
  if (precision === "month") return `${yyyy}-${mm}`
  if (precision === "date") return `${yyyy}-${mm}-${dd}`
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`
}

function parseBaseDateTime(raw: string | undefined, referenceDate: Date): Date {
  if (!raw || !raw.trim()) return new Date(referenceDate.getTime())
  const s = raw.trim()

  const dtMatch = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(s)
  if (dtMatch) {
    return new Date(
      Number(dtMatch[1]),
      Number(dtMatch[2]) - 1,
      Number(dtMatch[3]),
      Number(dtMatch[4]),
      Number(dtMatch[5]),
      Number(dtMatch[6] ?? 0)
    )
  }

  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (dateMatch) {
    return new Date(Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3]), 0, 0, 0)
  }

  const ymMatch = /^(\d{4})-(\d{2})$/.exec(s)
  if (ymMatch) {
    return new Date(Number(ymMatch[1]), Number(ymMatch[2]) - 1, 1, 0, 0, 0)
  }

  const timeOnlyMatch = /^(\d{1,2}):(\d{2})$/.exec(s)
  if (timeOnlyMatch) {
    return new Date(
      referenceDate.getFullYear(),
      referenceDate.getMonth(),
      referenceDate.getDate(),
      Number(timeOnlyMatch[1]),
      Number(timeOnlyMatch[2]),
      0
    )
  }

  const parsed = new Date(s)
  if (!Number.isNaN(parsed.getTime())) return parsed
  throw new Error(`Invalid base_datetime: "${raw}"`)
}

export function computeDateOffset(
  params: {
    base_datetime?: string
    delta_minutes?: number
    delta_hours?: number
    delta_days?: number
    delta_months?: number
    delta_years?: number
    precision?: "minute" | "date" | "month" | "year"
  },
  referenceDate: Date = new Date()
): CalculateToolResult {
  const base = parseBaseDateTime(params.base_datetime, referenceDate)
  const dYears = params.delta_years ?? 0
  const dMonths = params.delta_months ?? 0
  const dDays = params.delta_days ?? 0
  const dHours = params.delta_hours ?? 0
  const dMinutes = params.delta_minutes ?? 0

  const result = new Date(base.getTime())
  if (dYears) result.setFullYear(result.getFullYear() + Math.trunc(dYears))
  if (dMonths) result.setMonth(result.getMonth() + Math.trunc(dMonths))
  if (dDays) result.setDate(result.getDate() + Math.trunc(dDays))
  if (dHours || dMinutes) {
    result.setTime(result.getTime() + Math.round((dHours * 60 + dMinutes) * 60 * 1000))
  }

  const hasTimeInput =
    Boolean(dMinutes || dHours) ||
    Boolean(params.base_datetime && /[T ]\d{1,2}:\d{2}|^\d{1,2}:\d{2}$/.test(params.base_datetime.trim()))
  const precision: "minute" | "date" | "month" | "year" =
    params.precision ??
    (hasTimeInput ? "minute" : dDays ? "date" : dMonths ? "month" : dYears ? "year" : "minute")

  const formatted = formatLocalDateWithPrecision(result, precision)
  return {
    operation: "date_offset",
    exactString: formatted,
    rounded: 0,
    details: {
      iso: formatted,
      precision,
      delta_minutes: dMinutes,
      delta_hours: dHours,
      delta_days: dDays,
      delta_months: dMonths,
      delta_years: dYears,
    },
  }
}

/**
 * Fallback parser so if an AI accidentally sends a date/time offset string
 * like "2027-01-01T17:51 - 30 minutes" or "17:51 - 30" to evaluate, it
 * resolves cleanly instead of throwing an unsupported-character error.
 */
function tryEvaluateDateOffsetExpression(
  expr: string,
  referenceDate: Date
): CalculateToolResult | null {
  const s = expr.replace(/[−–]/g, "-").trim()
  const match =
    /^(\d{4}-\d{2}-\d{2}(?:[T ]\d{1,2}:\d{2}(?::\d{2})?)?|\d{1,2}:\d{2})\s*([+-])\s*(\d+(?:\.\d+)?)\s*(min(?:ute)?s?|m|h(?:ou)?rs?|h|days?|d|weeks?|w|months?|mo|years?|y)?$/i.exec(
      s
    )
  if (!match) return null

  const baseStr = match[1]
  const sign = match[2] === "-" ? -1 : 1
  const amount = Number(match[3]) * sign
  const rawUnit = (match[4] ?? "").toLowerCase()
  const baseHasClock = baseStr.includes(":")

  if (!rawUnit) {
    return computeDateOffset(
      baseHasClock
        ? { base_datetime: baseStr, delta_minutes: amount, precision: "minute" }
        : { base_datetime: baseStr, delta_days: amount, precision: "date" },
      referenceDate
    )
  }
  if (rawUnit === "m" || rawUnit.startsWith("min")) {
    return computeDateOffset({ base_datetime: baseStr, delta_minutes: amount, precision: "minute" }, referenceDate)
  }
  if (rawUnit === "h" || rawUnit.startsWith("h")) {
    return computeDateOffset({ base_datetime: baseStr, delta_hours: amount, precision: "minute" }, referenceDate)
  }
  if (rawUnit === "d" || rawUnit.startsWith("day")) {
    return computeDateOffset(
      { base_datetime: baseStr, delta_days: amount, precision: baseHasClock ? "minute" : "date" },
      referenceDate
    )
  }
  if (rawUnit === "w" || rawUnit.startsWith("week")) {
    return computeDateOffset(
      { base_datetime: baseStr, delta_days: amount * 7, precision: baseHasClock ? "minute" : "date" },
      referenceDate
    )
  }
  if (rawUnit === "mo" || rawUnit.startsWith("month")) {
    return computeDateOffset(
      { base_datetime: baseStr, delta_months: amount, precision: baseHasClock ? "minute" : "date" },
      referenceDate
    )
  }
  if (rawUnit === "y" || rawUnit.startsWith("year")) {
    return computeDateOffset(
      { base_datetime: baseStr, delta_years: amount, precision: baseHasClock ? "minute" : "date" },
      referenceDate
    )
  }
  return null
}

function normalizeAiArithmeticExpression(expr: string): string {
  let s = expr
    .replace(/[×✕]/g, "*")
    .replace(/[÷]/g, "/")
    .replace(/[−–—]/g, "-")
    .trim()
  // Normalize "15% of 200" -> "(15 / 100) * (200)"
  s = s.replace(/(\d+(?:\.\d+)?)\s*%\s*of\s*(-?\d+(?:,\d{3})*(?:\.\d+)?)/gi, "(($1 / 100) * ($2))")
  // Normalize "200 + 10%" / "200 - 15%"
  s = s.replace(
    /(\d+(?:,\d{3})*(?:\.\d+)?)\s*([+-])\s*(\d+(?:\.\d+)?)\s*%(?!\s*\d)/g,
    "($1 $2 ($1 * $3 / 100))"
  )
  // Normalize standalone trailing "%" like "200 * 15%"
  s = s.replace(/(\d+(?:\.\d+)?)\s*%(?!\s*\d)/g, "($1 / 100)")
  return s
}

export function runCalculation(
  input: CalculateToolInput,
  referenceDate: Date = new Date()
): CalculateToolResult {
  const decimals = typeof input.decimals === "number" && input.decimals >= 0 && input.decimals <= 8
    ? Math.floor(input.decimals)
    : 2

  const op =
    input.operation ??
    (input.delta_minutes !== undefined ||
    input.delta_hours !== undefined ||
    input.delta_days !== undefined ||
    input.delta_months !== undefined ||
    input.delta_years !== undefined
      ? "date_offset"
      : input.expression
        ? "evaluate"
        : "diff")

  switch (op) {
    case "date_offset": {
      return computeDateOffset(
        {
          base_datetime: input.base_datetime,
          delta_minutes: toFiniteNumber(input.delta_minutes) ?? 0,
          delta_hours: toFiniteNumber(input.delta_hours) ?? 0,
          delta_days: toFiniteNumber(input.delta_days) ?? 0,
          delta_months: toFiniteNumber(input.delta_months) ?? 0,
          delta_years: toFiniteNumber(input.delta_years) ?? 0,
          precision: input.precision,
        },
        referenceDate
      )
    }

    case "evaluate": {
      if (!input.expression) throw new Error("Missing expression for evaluate operation")
      const dateFallback = tryEvaluateDateOffsetExpression(input.expression, referenceDate)
      if (dateFallback) return dateFallback

      const normalizedExpr = normalizeAiArithmeticExpression(input.expression)
      const val = evaluateExpression(normalizedExpr)
      return {
        operation: "evaluate",
        exactString: val.toFixed(),
        rounded: val.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber(),
        details: { expression: input.expression },
      }
    }

    case "diff": {
      const rec = toFiniteNumber(input.recorded_balance)
      const rep = toFiniteNumber(input.reported_balance)
      if (rec === null || rep === null) {
        throw new Error("diff requires numeric recorded_balance and reported_balance")
      }
      const diff = new Decimal(rep).minus(new Decimal(rec))
      const direction = diff.gt(0) ? "increase" : diff.lt(0) ? "decrease" : "no_change"
      return {
        operation: "diff",
        exactString: diff.toFixed(),
        rounded: diff.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber(),
        details: {
          recorded_balance: rec,
          reported_balance: rep,
          absolute_difference: diff.abs().toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber(),
          direction,
        },
      }
    }

    case "sum": {
      const vals = (input.values ?? [])
        .map((v) => toFiniteNumber(v))
        .filter((v): v is number => v !== null)
      if (vals.length === 0) {
        throw new Error("sum requires a non-empty values array")
      }
      const total = vals.reduce((acc, v) => acc.plus(new Decimal(v)), new Decimal(0))
      return {
        operation: "sum",
        exactString: total.toFixed(),
        rounded: total.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber(),
        details: { count: vals.length },
      }
    }

    case "average": {
      const vals = (input.values ?? [])
        .map((v) => toFiniteNumber(v))
        .filter((v): v is number => v !== null)
      if (vals.length === 0) {
        throw new Error("average requires a non-empty values array")
      }
      const total = vals.reduce((acc, v) => acc.plus(new Decimal(v)), new Decimal(0))
      const avg = total.div(vals.length)
      return {
        operation: "average",
        exactString: avg.toFixed(),
        rounded: avg.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber(),
        details: { count: vals.length, sum: total.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber() },
      }
    }

    case "percent": {
      const part = toFiniteNumber(input.part)
      const whole = toFiniteNumber(input.whole)
      if (part === null || whole === null) {
        throw new Error("percent requires numeric part and whole")
      }
      if (whole === 0) throw new Error("Cannot compute percentage when whole is 0")
      const pct = new Decimal(part).div(new Decimal(whole)).times(100)
      return {
        operation: "percent",
        exactString: pct.toFixed(),
        rounded: pct.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber(),
        details: { part, whole },
      }
    }

    case "age_to_birth_year":
    case "age_to_dob": {
      const age = toFiniteNumber(input.age)
      if (age === null) {
        throw new Error("age_to_birth_year requires numeric age")
      }
      const birthYear = estimateBirthYearFromAge(age, referenceDate)
      return {
        operation: "age_to_birth_year",
        exactString: birthYear,
        rounded: Number(birthYear),
        details: {
          age,
          birth_year: birthYear,
        },
      }
    }

    default:
      throw new Error(`Unsupported calculation operation: ${String(op)}`)
  }
}

/** Converts an account display name into a clean shortcut token (e.g. "Smart Épargne" -> "smart_epargne") */
export function accountToSlug(name: string): string {
  const ascii = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, "_")
    .replace(/^_+|_+$/g, "")
  return ascii || "account"
}

export interface CalculatorShortcutMatch {
  token: string
  label: string
  value: string
  currency?: string
}

export interface LocalCalculatorResult {
  rawExpression: string
  resolvedExpression: string
  substitutions: CalculatorShortcutMatch[]
  exactString: string
  formattedResult: string
  numericValue: number
}

function formatCalcNumber(val: Decimal): string {
  const rounded = val.toDecimalPlaces(6, Decimal.ROUND_HALF_UP)
  const isNeg = rounded.isNegative()
  const absStr = rounded.abs().toFixed()
  const [intPart, decPart] = absStr.split(".")
  const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  const trimmedDec = decPart ? decPart.replace(/0+$/, "") : ""
  const sign = isNeg && !rounded.isZero() ? "-" : ""
  return trimmedDec ? `${sign}${groupedInt}.${trimmedDec}` : `${sign}${groupedInt}`
}

type CalcToken =
  | { type: "number"; value: string }
  | { type: "op"; value: "+" | "-" | "*" | "/" | "^" }
  | { type: "percent" }
  | { type: "of" }
  | { type: "lparen" }
  | { type: "rparen" }

function tokenizeFinanceCalc(expr: string): CalcToken[] {
  const tokens: CalcToken[] = []
  let i = 0
  const cleaned = expr
    .replace(/[×·]/g, "*")
    .replace(/÷/g, "/")
    .replace(/[−–—]/g, "-")
    .replace(/,/g, "")
    .trim()

  while (i < cleaned.length) {
    const ch = cleaned[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = ""
      let dotCount = 0
      while (i < cleaned.length && /[0-9.]/.test(cleaned[i])) {
        if (cleaned[i] === ".") {
          dotCount++
          if (dotCount > 1) throw new Error(`Invalid number near "${numStr}."`)
        }
        numStr += cleaned[i]
        i++
      }
      if (numStr === ".") throw new Error("Standalone decimal point is not valid")
      tokens.push({ type: "number", value: numStr })
      continue
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^") {
      tokens.push({ type: "op", value: ch })
      i++
      continue
    }
    if (ch === "%") {
      tokens.push({ type: "percent" })
      i++
      continue
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" })
      i++
      continue
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" })
      i++
      continue
    }
    if (/^[a-zA-Z]+/.test(cleaned.slice(i))) {
      const wordMatch = /^[a-zA-Z]+/.exec(cleaned.slice(i))!
      const word = wordMatch[0].toLowerCase()
      if (word === "of") {
        tokens.push({ type: "of" })
        i += wordMatch[0].length
        continue
      }
      throw new Error(`Unknown word "${wordMatch[0]}" in expression`)
    }
    throw new Error(`Unsupported character "${ch}"`)
  }
  return tokens
}

interface CalcValue {
  val: Decimal
  isPercent: boolean
}

function evaluateFinanceExpression(expr: string): Decimal {
  const tokens = tokenizeFinanceCalc(expr)
  if (tokens.length === 0) throw new Error("Enter a calculation")

  let pos = 0
  const peek = () => tokens[pos]
  const consume = () => tokens[pos++]

  function parseAddSub(): CalcValue {
    let left = parseMulDiv()
    while (true) {
      const tok = peek()
      if (tok?.type === "op" && (tok.value === "+" || tok.value === "-")) {
        consume()
        const right = parseMulDiv()
        if (right.isPercent) {
          const delta = left.val.times(right.val)
          left = {
            val: tok.value === "+" ? left.val.plus(delta) : left.val.minus(delta),
            isPercent: false,
          }
        } else {
          left = {
            val: tok.value === "+" ? left.val.plus(right.val) : left.val.minus(right.val),
            isPercent: false,
          }
        }
      } else {
        break
      }
    }
    return left
  }

  function parseMulDiv(): CalcValue {
    let left = parsePower()
    while (true) {
      const tok = peek()
      if (tok?.type === "op" && (tok.value === "*" || tok.value === "/")) {
        consume()
        const right = parsePower()
        if (tok.value === "*") {
          left = { val: left.val.times(right.val), isPercent: false }
        } else {
          if (right.val.isZero()) throw new Error("Division by zero")
          left = { val: left.val.div(right.val), isPercent: false }
        }
      } else if (tok?.type === "of") {
        consume()
        const right = parsePower()
        left = { val: left.val.times(right.val), isPercent: false }
      } else {
        break
      }
    }
    return left
  }

  function parsePower(): CalcValue {
    const base = parseUnary()
    const tok = peek()
    if (tok?.type === "op" && tok.value === "^") {
      consume()
      const exp = parsePower()
      if (exp.val.abs().gt(1000)) throw new Error("Exponent out of safe bounds")
      return { val: base.val.pow(exp.val), isPercent: false }
    }
    return base
  }

  function parseUnary(): CalcValue {
    const tok = peek()
    if (tok?.type === "op" && tok.value === "+") {
      consume()
      return parseUnary()
    }
    if (tok?.type === "op" && tok.value === "-") {
      consume()
      const inner = parseUnary()
      return { val: inner.val.neg(), isPercent: inner.isPercent }
    }
    return parsePostfix()
  }

  function parsePostfix(): CalcValue {
    let node = parsePrimary()
    while (peek()?.type === "percent") {
      consume()
      node = { val: node.val.div(100), isPercent: true }
    }
    return node
  }

  function parsePrimary(): CalcValue {
    const tok = peek()
    if (!tok) throw new Error("Incomplete expression")
    if (tok.type === "number") {
      consume()
      return { val: new Decimal(tok.value), isPercent: false }
    }
    if (tok.type === "lparen") {
      consume()
      const inner = parseAddSub()
      if (peek()?.type !== "rparen") throw new Error("Missing closing parenthesis")
      consume()
      return { val: inner.val, isPercent: false }
    }
    throw new Error("Unexpected token in expression")
  }

  const result = parseAddSub()
  if (pos < tokens.length) throw new Error("Unexpected trailing input")
  return result.val
}

/**
 * Evaluates a local calculator expression with live account balance shortcuts:
 * - /total or /net -> sum of active accounts (in default currency or single active currency)
 * - @<slug_or_name> -> live balance of matching active account
 * - ans -> previous calculator result
 * - Financial percentages: "15% of 4890", "200 + 15%", "200 - 20%", "200 * 15%"
 */
export function evaluateCalculatorExpression(
  rawInput: string,
  context: {
    accounts: AccountRow[]
    defaultCurrency: string | null
    lastAnswer: string | null
  }
): LocalCalculatorResult {
  const rawExpression = rawInput.trim()
  if (!rawExpression) throw new Error("Enter an expression to calculate")

  const substitutions: CalculatorShortcutMatch[] = []
  let resolved = rawExpression

  // 1. Replace /total and /net
  resolved = resolved.replace(/\/(total|net)\b/gi, (match) => {
    const active = context.accounts.filter((a) => !a.is_archived)
    if (active.length === 0) {
      throw new Error("No active accounts exist yet for /total")
    }
    const currencies = Array.from(new Set(active.map((a) => a.currency)))
    let targetCurrency: string | null = null
    if (currencies.length === 1) {
      targetCurrency = currencies[0]
    } else if (context.defaultCurrency && currencies.includes(context.defaultCurrency)) {
      targetCurrency = context.defaultCurrency
    } else {
      throw new Error(
        `Multiple currencies active (${currencies.join(", ")}). Use an @account shortcut or set Default Currency.`
      )
    }

    const sum = active
      .filter((a) => a.currency === targetCurrency)
      .reduce((acc, a) => acc.plus(new Decimal(a.balance)), new Decimal(0))
    const valStr = sum.toFixed()
    substitutions.push({
      token: match,
      label: `Total (${targetCurrency})`,
      value: formatCalcNumber(sum),
      currency: targetCurrency,
    })
    return `(${valStr})`
  })

  // 2. Replace @account shortcuts
  resolved = resolved.replace(/@([a-zA-Z0-9_\-\u0600-\u06ff]+)/g, (match, rawQuery: string) => {
    const q = rawQuery.toLowerCase()
    const active = context.accounts.filter((a) => !a.is_archived)
    if (active.length === 0) {
      throw new Error(`No accounts exist yet for ${match}`)
    }

    const withSlugs = active.map((a) => ({
      account: a,
      slug: accountToSlug(a.name),
      nameLower: a.name.toLowerCase(),
      instLower: (a.institution ?? "").toLowerCase(),
    }))

    let matches = withSlugs.filter((item) => item.slug === q || item.nameLower === q)
    if (matches.length === 0) {
      matches = withSlugs.filter((item) => item.slug.startsWith(q) || item.nameLower.startsWith(q))
    }
    if (matches.length === 0) {
      matches = withSlugs.filter(
        (item) =>
          item.slug.includes(q) || item.nameLower.includes(q) || item.instLower.includes(q)
      )
    }

    if (matches.length === 0) {
      throw new Error(`No account matches "${match}"`)
    }
    if (matches.length > 1) {
      const names = matches.map((m) => m.account.name).join(", ")
      throw new Error(`Multiple accounts match "${match}": ${names}`)
    }

    const found = matches[0].account
    const dec = new Decimal(found.balance)
    substitutions.push({
      token: match,
      label: found.name,
      value: formatCalcNumber(dec),
      currency: found.currency,
    })
    return `(${dec.toFixed()})`
  })

  // 3. Replace standalone ANS token
  resolved = resolved.replace(/\bans\b/gi, (match) => {
    if (context.lastAnswer === null || context.lastAnswer === "") {
      throw new Error("No previous calculation result for ANS yet")
    }
    const dec = new Decimal(context.lastAnswer)
    substitutions.push({
      token: match.toUpperCase(),
      label: "Previous result",
      value: formatCalcNumber(dec),
    })
    return `(${dec.toFixed()})`
  })

  const value = evaluateFinanceExpression(resolved)
  return {
    rawExpression,
    resolvedExpression: resolved,
    substitutions,
    exactString: value.toFixed(),
    formattedResult: formatCalcNumber(value),
    numericValue: value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
  }
}

import Decimal from "decimal.js"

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
  operation?: "evaluate" | "diff" | "sum" | "average" | "percent" | "age_to_birth_year" | "age_to_dob"
  values?: number[]
  recorded_balance?: number
  reported_balance?: number
  part?: number
  whole?: number
  age?: number
  decimals?: number
}

export interface CalculateToolResult {
  operation: string
  exactString: string
  rounded: number
  details: Record<string, unknown>
}

export function runCalculation(
  input: CalculateToolInput,
  referenceDate: Date = new Date()
): CalculateToolResult {
  const decimals = typeof input.decimals === "number" && input.decimals >= 0 && input.decimals <= 8
    ? Math.floor(input.decimals)
    : 2

  const op = input.operation ?? (input.expression ? "evaluate" : "diff")

  switch (op) {
    case "evaluate": {
      if (!input.expression) throw new Error("Missing expression for evaluate operation")
      const val = evaluateExpression(input.expression)
      return {
        operation: "evaluate",
        exactString: val.toFixed(),
        rounded: val.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber(),
        details: { expression: input.expression },
      }
    }

    case "diff": {
      if (typeof input.recorded_balance !== "number" || typeof input.reported_balance !== "number") {
        throw new Error("diff requires numeric recorded_balance and reported_balance")
      }
      const diff = new Decimal(input.reported_balance).minus(new Decimal(input.recorded_balance))
      const direction = diff.gt(0) ? "increase" : diff.lt(0) ? "decrease" : "no_change"
      return {
        operation: "diff",
        exactString: diff.toFixed(),
        rounded: diff.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber(),
        details: {
          recorded_balance: input.recorded_balance,
          reported_balance: input.reported_balance,
          absolute_difference: diff.abs().toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber(),
          direction,
        },
      }
    }

    case "sum": {
      const vals = input.values ?? []
      if (!Array.isArray(vals) || vals.length === 0) {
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
      const vals = input.values ?? []
      if (!Array.isArray(vals) || vals.length === 0) {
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
      if (typeof input.part !== "number" || typeof input.whole !== "number") {
        throw new Error("percent requires numeric part and whole")
      }
      if (input.whole === 0) throw new Error("Cannot compute percentage when whole is 0")
      const pct = new Decimal(input.part).div(new Decimal(input.whole)).times(100)
      return {
        operation: "percent",
        exactString: pct.toFixed(),
        rounded: pct.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber(),
        details: { part: input.part, whole: input.whole },
      }
    }

    case "age_to_birth_year":
    case "age_to_dob": {
      if (typeof input.age !== "number") {
        throw new Error("age_to_birth_year requires numeric age")
      }
      const birthYear = estimateBirthYearFromAge(input.age, referenceDate)
      return {
        operation: "age_to_birth_year",
        exactString: birthYear,
        rounded: Number(birthYear),
        details: {
          age: input.age,
          birth_year: birthYear,
        },
      }
    }

    default:
      throw new Error(`Unsupported calculation operation: ${String(op)}`)
  }
}

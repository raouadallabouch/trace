import { describe, expect, it } from "vitest"
import {
  accountToSlug,
  calculateAgeFromDob,
  estimateDobFromAge,
  evaluateCalculatorExpression,
  evaluateExpression,
  exactAdd,
  exactDiff,
  runCalculation,
} from "../calculator"
import type { AccountRow } from "@/types"

describe("calculator (decimal.js exact math)", () => {
  it("eliminates classic IEEE-754 floating-point drift", () => {
    expect(evaluateExpression("0.1 + 0.2").toFixed()).toBe("0.3")
    expect(exactAdd(0.1, 0.2)).toBe(0.3)
    expect(exactDiff(1280.1, 1500.3)).toBe(-220.2)
  })

  it("handles operator precedence, parentheses, unary negation, and commas", () => {
    expect(evaluateExpression("(1,250.50 - 340.25) * 2 + -10.50").toFixed()).toBe("1810")
    expect(evaluateExpression("100 / 3").toDecimalPlaces(2).toNumber()).toBe(33.33)
  })

  it("rejects division by zero and unsafe characters / injection attempts", () => {
    expect(() => evaluateExpression("100 / 0")).toThrow(/division by zero/i)
    expect(() => evaluateExpression("process.exit(1)")).toThrow(/unsupported character/i)
    expect(() => evaluateExpression("1 + alert(1)")).toThrow(/unsupported character/i)
  })

  it("computes balance discrepancy diffs accurately", () => {
    const dec = runCalculation({
      operation: "diff",
      recorded_balance: 1500,
      reported_balance: 1280.45,
    })
    expect(dec.rounded).toBe(-219.55)
    expect(dec.details.direction).toBe("decrease")
    expect(dec.details.absolute_difference).toBe(219.55)

    const inc = runCalculation({
      operation: "diff",
      recorded_balance: 400,
      reported_balance: 650.25,
    })
    expect(inc.rounded).toBe(250.25)
    expect(inc.details.direction).toBe("increase")
  })

  it("computes sum, average, percent, and birth-year-only estimation without fabricating month/day", () => {
    expect(runCalculation({ operation: "sum", values: [12.34, 56.78, 0.88] }).rounded).toBe(70)
    expect(runCalculation({ operation: "average", values: [10, 20, 30] }).rounded).toBe(20)
    expect(runCalculation({ operation: "percent", part: 45, whole: 180 }).rounded).toBe(25)

    const ref = new Date("2026-12-31T12:00:00Z")
    expect(estimateDobFromAge(19, ref)).toBe("2007")
    expect(estimateDobFromAge(21, ref)).toBe("2005")
    expect(runCalculation({ operation: "age_to_birth_year", age: 19 }, ref).exactString).toBe("2007")
    expect(calculateAgeFromDob("2007", ref)).toBe(19)
    expect(calculateAgeFromDob("2005-05", ref)).toBe(21)
    expect(calculateAgeFromDob("2005-05-15", ref)).toBe(21)
    expect(calculateAgeFromDob("2005-12-31", ref)).toBe(21)
  })

  it("evaluates local financial calculator expressions with @account, /total, ANS, and %", () => {
    const accounts: AccountRow[] = [
      {
        id: "acc_cash",
        name: "Cash in Hand",
        institution: null,
        account_type: "cash",
        currency: "MAD",
        balance: 250,
        is_archived: 0,
        notes: null,
        created_at: "2026-12-31T00:00:00Z",
        updated_at: "2026-12-31T00:00:00Z",
      },
      {
        id: "acc_passbook",
        name: "Smart Épargne Passbook",
        institution: "Attijari Wafa Bank",
        account_type: "passbook",
        currency: "MAD",
        balance: 2235,
        is_archived: 0,
        notes: null,
        created_at: "2026-12-31T00:00:00Z",
        updated_at: "2026-12-31T00:00:00Z",
      },
    ]

    expect(accountToSlug("Smart Épargne Passbook")).toBe("smart_epargne_passbook")

    const r1 = evaluateCalculatorExpression("@cash + 250 × 2", {
      accounts,
      defaultCurrency: "MAD",
      lastAnswer: null,
    })
    expect(r1.exactString).toBe("750")
    expect(r1.formattedResult).toBe("750")
    expect(r1.substitutions).toHaveLength(1)

    const r2 = evaluateCalculatorExpression("/total − @cash", {
      accounts,
      defaultCurrency: "MAD",
      lastAnswer: r1.exactString,
    })
    expect(r2.exactString).toBe("2235")
    expect(r2.formattedResult).toBe("2,235")

    const r3 = evaluateCalculatorExpression("ANS + 10%", {
      accounts,
      defaultCurrency: "MAD",
      lastAnswer: "200",
    })
    expect(r3.exactString).toBe("220")

    const r4 = evaluateCalculatorExpression("15% of 4890", {
      accounts,
      defaultCurrency: "MAD",
      lastAnswer: null,
    })
    expect(r4.exactString).toBe("733.5")

    const r5 = evaluateCalculatorExpression("200 - 20%", {
      accounts,
      defaultCurrency: "MAD",
      lastAnswer: null,
    })
    expect(r5.exactString).toBe("160")

    expect(() =>
      evaluateCalculatorExpression("@nonexistent + 5", {
        accounts,
        defaultCurrency: "MAD",
        lastAnswer: null,
      })
    ).toThrow(/no account matches/i)
  })

  it("handles date/time offsets natively and as fallback inside evaluate, plus Unicode ops and numeric strings", () => {
    const ref = new Date(2027, 0, 1, 17, 51, 0)

    // Native date_offset ("30 minutes ago")
    const thirtyAgo = runCalculation({ operation: "date_offset", delta_minutes: -30 }, ref)
    expect(thirtyAgo.exactString).toBe("2027-01-01T17:21")

    // Fallback when AI passes an ISO timestamp arithmetic string into evaluate
    const fallback1 = runCalculation(
      { operation: "evaluate", expression: "2027-01-01T17:51 - 30 minutes" },
      ref
    )
    expect(fallback1.exactString).toBe("2027-01-01T17:21")

    const fallback2 = runCalculation(
      { operation: "evaluate", expression: "2027-01-01T17:51 - 30" },
      ref
    )
    expect(fallback2.exactString).toBe("2027-01-01T17:21")

    const fallback3 = runCalculation(
      { operation: "evaluate", expression: "2027-01-01 - 2 days" },
      ref
    )
    expect(fallback3.exactString).toBe("2026-12-30")

    // Unicode operators, % expressions, and string numbers
    expect(runCalculation({ operation: "evaluate", expression: "250 × 2 − 100" }).rounded).toBe(400)
    expect(runCalculation({ operation: "evaluate", expression: "200 - 15%" }).rounded).toBe(170)
    expect(
      runCalculation({ operation: "diff", recorded_balance: "1,000", reported_balance: "1,250.50" })
        .rounded
    ).toBe(250.5)
  })
})

import { describe, expect, it } from "vitest"
import { parseMarkdownBlocks } from "../MarkdownContent"

describe("MarkdownContent streaming safety", () => {
  it("never loops infinitely on partial headings, #### headings, hashtags, or streaming prefixes", () => {
    const trickyInputs = [
      "#",
      "##",
      "###",
      "####",
      "#### ملخص حساباتك الحالية",
      "#hashtag without space",
      "```",
      "```sql",
      ">",
      "-",
      "1.",
      "---",
      "| الحساب | الرصيد |",
    ]

    for (const input of trickyInputs) {
      const blocks = parseMarkdownBlocks(input)
      expect(blocks.length).toBeGreaterThan(0)
    }
  })

  it("cleanly parses every single character-by-character streaming prefix of a rich Arabic+English reply", () => {
    const fullReply = `### مرحباً بك! إليك ملخص حساباتك الحالية

| الحساب | النوع | الرصيد |
| :--- | :--- | :--- |
| L'Bankalik — Main Account | checking | 4,890.56 MAD |
| Smart Épargne Passbook | passbook | 2,235.00 MAD |
| Cash in Hand | cash | 250.00 MAD |

#### الخطوات القادمة
- سجّل مصاريفك اليومية بشكل طبيعي
- أخبرني بأي تحويلات بين حساباتك

> ملاحظة: رصيدك الإجمالي هو **7,375.56 MAD**.

\`\`\`sql
SELECT SUM(balance) FROM accounts;
\`\`\`

---
1. هل تريد إضافة هدف ادخار؟
2. هل لديك اشتراكات شهرية؟`

    for (let len = 1; len <= fullReply.length; len++) {
      const prefix = fullReply.slice(0, len)
      const blocks = parseMarkdownBlocks(prefix)
      expect(Array.isArray(blocks)).toBe(true)
    }

    const finalBlocks = parseMarkdownBlocks(fullReply)
    expect(finalBlocks.some((b) => b.type === "table")).toBe(true)
    expect(finalBlocks.some((b) => b.type === "heading" && b.level === 4)).toBe(true)
    expect(finalBlocks.some((b) => b.type === "code")).toBe(true)
  })
})

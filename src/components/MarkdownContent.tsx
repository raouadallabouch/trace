import React from "react"
import { detectDirection } from "@/lib/rtl"
import { cn } from "@/lib/utils"

interface MarkdownContentProps {
  content: string
  className?: string
}

export type MarkdownBlock =
  | { type: "code"; lang: string; code: string }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "heading"; level: number; text: string }
  | { type: "hr" }
  | { type: "blockquote"; lines: string[] }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "paragraph"; text: string }

const ARABIC_RUN_REGEX =
  /([\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+(?:\s+[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+)*)/g

const LTR_IN_RTL_REGEX =
  /([+-]?\d+(?:[.,:/-]\d+)*(?:[\s\u00A0]+[A-Z]{2,5}\b)?|[A-Za-z]+(?:['’&.+/-][A-Za-z0-9]+)*(?:[\s\u00A0]+[A-Za-z0-9]+(?:['’&.+/-][A-Za-z0-9]+)*)*)/g

const AMOUNT_CURRENCY_REGEX = /(\b\d[\d,.]*)\s+([A-Z]{2,5}\b)/g

/**
 * Post-AI typographic polish for plain text segments:
 * 1. Keeps numeric amounts glued to their currency code (e.g. "1,000 MAD").
 * 2. Prevents a short single orphan word (like "up.") from dangling alone on the final line.
 */
export function formatDisplayText(raw: string, preventOrphan = true): string {
  return raw
    .split("\n")
    .map((line) => {
      // Keep amount + currency code together on one line
      let formatted = line.replace(AMOUNT_CURRENCY_REGEX, "$1\u00A0$2")

      // Prevent a short orphan word on the last line of a multi-word sentence/line
      if (preventOrphan) {
        const trimmedEnd = formatted.trimEnd()
        const trailingWs = formatted.slice(trimmedEnd.length)
        const words = trimmedEnd.split(" ")
        if (words.length >= 4) {
          const lastWord = words[words.length - 1]
          const prevWord = words[words.length - 2]
          if (
            lastWord &&
            prevWord &&
            lastWord.length <= 12 &&
            prevWord.length + lastWord.length <= 22 &&
            !prevWord.includes("\u00A0")
          ) {
            words[words.length - 2] = `${prevWord}\u00A0${lastWord}`
            words.pop()
            formatted = words.join(" ") + trailingWs
          }
        }
      }
      return formatted
    })
    .join("\n")
}

export interface BidiSegment {
  text: string
  isolateDir: "rtl" | "ltr" | null
}

/**
 * Isolates embedded opposite-script runs inside <bdi> so mixed Arabic + English
 * quotes, punctuation, and currency amounts never scramble visually.
 */
export function splitBidiSegments(text: string, baseIsRtl: boolean): BidiSegment[] {
  const regex = baseIsRtl ? LTR_IN_RTL_REGEX : ARABIC_RUN_REGEX
  regex.lastIndex = 0
  const segments: BidiSegment[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, match.index), isolateDir: null })
    }
    segments.push({
      text: match[0],
      isolateDir: baseIsRtl ? "ltr" : "rtl",
    })
    lastIndex = match.index + match[0].length
  }

  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), isolateDir: null })
  }

  return segments.length > 0 ? segments : [{ text, isolateDir: null }]
}

function renderFormattedText(
  text: string,
  baseIsRtl: boolean,
  keyPrefix: string,
  applyOrphanGuard = true
): React.ReactNode {
  const prepared = formatDisplayText(text, applyOrphanGuard)
  const segments = splitBidiSegments(prepared, baseIsRtl)
  if (segments.length === 1 && segments[0].isolateDir === null) {
    return segments[0].text
  }
  return segments.map((seg, idx) => {
    if (seg.isolateDir === "rtl") {
      return (
        <bdi key={`${keyPrefix}_b_${idx}`} dir="rtl" lang="ar" className="font-arabic">
          {seg.text}
        </bdi>
      )
    }
    if (seg.isolateDir === "ltr") {
      return (
        <bdi key={`${keyPrefix}_b_${idx}`} dir="ltr" className="tabular-nums">
          {seg.text}
        </bdi>
      )
    }
    return <React.Fragment key={`${keyPrefix}_t_${idx}`}>{seg.text}</React.Fragment>
  })
}

function renderInline(text: string, baseIsRtl: boolean): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      const plain = text.slice(lastIndex, match.index)
      nodes.push(
        <React.Fragment key={key++}>
          {renderFormattedText(plain, baseIsRtl, `p${key}`, false)}
        </React.Fragment>
      )
    }
    const token = match[0]
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={key++}
          dir="ltr"
          className="font-mono text-[0.86em] px-1.5 py-0.5 rounded-[5px] bg-current/10 text-[var(--wa-ink)] [unicode-bidi:isolate]"
        >
          {token.slice(1, -1)}
        </code>
      )
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={key++} className="font-semibold text-[var(--wa-ink-strong)]">
          {renderFormattedText(token.slice(2, -2), baseIsRtl, `b${key}`, false)}
        </strong>
      )
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <em key={key++} className="italic">
          {renderFormattedText(token.slice(1, -1), baseIsRtl, `e${key}`, false)}
        </em>
      )
    }
    lastIndex = match.index + token.length
  }

  if (lastIndex < text.length) {
    const tail = text.slice(lastIndex)
    nodes.push(
      <React.Fragment key={key++}>
        {renderFormattedText(tail, baseIsRtl, `t${key}`, true)}
      </React.Fragment>
    )
  }
  return nodes
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(line)
}

function parseTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "")
  return trimmed.split("|").map((c) => c.trim())
}

const HEADING_REGEX = /^(#{1,6})\s+(.+)$/
const HR_REGEX = /^[-*_]{3,}\s*$/
const UL_REGEX = /^\s*[-*•]\s+/
const OL_REGEX = /^\s*\d+\.\s+/

function startsSpecialBlock(lines: string[], idx: number): boolean {
  const line = lines[idx]
  const trimmed = line.trim()
  if (!trimmed) return true
  if (trimmed.startsWith("```")) return true
  if (HEADING_REGEX.test(trimmed)) return true
  if (HR_REGEX.test(trimmed)) return true
  if (trimmed.startsWith(">")) return true
  if (UL_REGEX.test(line)) return true
  if (OL_REGEX.test(line)) return true
  if (line.includes("|") && idx + 1 < lines.length && isTableSeparator(lines[idx + 1])) return true
  return false
}

/**
 * Streaming-safe Markdown block parser.
 * Strictly guarantees `i` advances on every loop iteration so partial tokens
 * (e.g. "#", "###", "####", "-", ">") can NEVER cause an infinite loop.
 */
export function parseMarkdownBlocks(content: string): MarkdownBlock[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n")
  const blocks: MarkdownBlock[] = []
  let i = 0

  while (i < lines.length) {
    const startIdx = i
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim()
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      blocks.push({ type: "code", lang, code: codeLines.join("\n") })
      continue
    }

    // Markdown table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = parseTableRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(parseTableRow(lines[i]))
        i++
      }
      blocks.push({ type: "table", headers, rows })
      continue
    }

    // Headings (# through ######)
    const headingMatch = HEADING_REGEX.exec(trimmed)
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: headingMatch[1].length,
        text: headingMatch[2],
      })
      i++
      continue
    }

    // Horizontal rule
    if (HR_REGEX.test(trimmed)) {
      blocks.push({ type: "hr" })
      i++
      continue
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""))
        i++
      }
      blocks.push({ type: "blockquote", lines: quoteLines })
      continue
    }

    // Unordered list
    if (UL_REGEX.test(line)) {
      const items: string[] = []
      while (i < lines.length && UL_REGEX.test(lines[i])) {
        items.push(lines[i].replace(UL_REGEX, ""))
        i++
      }
      blocks.push({ type: "ul", items })
      continue
    }

    // Ordered list
    if (OL_REGEX.test(line)) {
      const items: string[] = []
      while (i < lines.length && OL_REGEX.test(lines[i])) {
        items.push(lines[i].replace(OL_REGEX, ""))
        i++
      }
      blocks.push({ type: "ol", items })
      continue
    }

    // Regular paragraph — ALWAYS consumes at least the current line
    const paraLines: string[] = [lines[i]]
    i++
    while (i < lines.length && !startsSpecialBlock(lines, i)) {
      paraLines.push(lines[i])
      i++
    }
    blocks.push({ type: "paragraph", text: paraLines.join("\n") })

    // Hard progress invariant safeguard
    if (i <= startIdx) {
      i = startIdx + 1
    }
  }

  return blocks
}

export const MarkdownContent: React.FC<MarkdownContentProps> = ({ content, className }) => {
  const dir = detectDirection(content)
  const isRtl = dir === "rtl"
  const blocks = parseMarkdownBlocks(content)

  return (
    <div
      dir={dir}
      lang={isRtl ? "ar" : undefined}
      className={cn(
        "space-y-2 text-[15.5px] leading-[1.46] text-[var(--wa-ink)] break-words",
        isRtl ? "font-arabic text-right" : "font-sans text-left",
        className
      )}
    >
      {blocks.map((block, idx) => {
        switch (block.type) {
          case "code":
            return (
              <div
                key={idx}
                dir="ltr"
                data-no-swipe="true"
                className="my-2 rounded-[8px] border border-[var(--wa-divider)] bg-[var(--wa-chrome)] overflow-x-auto text-left"
              >
                {block.lang && (
                  <div className="px-2.5 py-1 border-b border-[var(--wa-divider)] text-[11px] font-medium text-[var(--wa-muted)]">
                    {block.lang}
                  </div>
                )}
                <pre className="p-2.5 text-[12.5px] font-mono text-[var(--wa-ink)] leading-relaxed whitespace-pre">
                  {block.code}
                </pre>
              </div>
            )

          case "table":
            return (
              <div
                key={idx}
                data-no-swipe="true"
                className="my-2 overflow-x-auto rounded-[8px] border border-[var(--wa-divider)] bg-[var(--wa-surface)]"
              >
                <table className="w-full text-[13px] border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--wa-divider)] bg-[var(--wa-chrome)]">
                      {block.headers.map((h, hIdx) => (
                        <th
                          key={hIdx}
                          className="py-1.5 px-2.5 text-start text-[12px] font-semibold text-[var(--wa-ink)] whitespace-nowrap"
                        >
                          {renderInline(h, isRtl)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--wa-divider)]">
                    {block.rows.map((r, rIdx) => (
                      <tr key={rIdx}>
                        {r.map((cell, cIdx) => (
                          <td key={cIdx} className="py-1.5 px-2.5 text-[var(--wa-ink)] align-top tabular-nums">
                            {renderInline(cell, isRtl)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )

          case "heading":
            return (
              <div
                key={idx}
                className={cn(
                  "font-semibold text-[var(--wa-ink-strong)] tracking-[-0.01em] text-balance",
                  block.level === 1 && "text-[17px] mt-2 mb-0.5",
                  block.level === 2 && "text-[16px] mt-2 mb-0.5",
                  block.level >= 3 && "text-[15px] mt-1.5 mb-0.5"
                )}
              >
                {renderInline(block.text, isRtl)}
              </div>
            )

          case "hr":
            return <hr key={idx} className="my-2 border-[var(--wa-divider)]" />

          case "blockquote":
            return (
              <blockquote
                key={idx}
                className="my-1.5 ps-2.5 py-1 rounded-[6px] bg-current/5 border-s-[3px] border-[var(--wa-blue)] text-[var(--wa-ink)] space-y-0.5"
              >
                {block.lines.map((ql, qIdx) => (
                  <p key={qIdx} className="text-pretty">{renderInline(ql, isRtl)}</p>
                ))}
              </blockquote>
            )

          case "ul":
            return (
              <ul key={idx} className="my-1.5 space-y-1.5 ps-4 list-disc marker:text-[var(--wa-blue)]">
                {block.items.map((item, iIdx) => (
                  <li key={iIdx} className="leading-[1.46] text-pretty">
                    {renderInline(item, isRtl)}
                  </li>
                ))}
              </ul>
            )

          case "ol":
            return (
              <ol
                key={idx}
                className="my-1.5 space-y-1.5 ps-5 list-decimal marker:text-[13px] marker:text-[var(--wa-muted)]"
              >
                {block.items.map((item, iIdx) => (
                  <li key={iIdx} className="leading-[1.46] text-pretty">
                    {renderInline(item, isRtl)}
                  </li>
                ))}
              </ol>
            )

          case "paragraph":
            return (
              <p key={idx} className="leading-[1.46] whitespace-pre-wrap text-pretty">
                {renderInline(block.text, isRtl)}
              </p>
            )
        }
      })}
    </div>
  )
}

export default MarkdownContent

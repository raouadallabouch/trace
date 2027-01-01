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

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index))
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
          {token.slice(2, -2)}
        </strong>
      )
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>
      )
    }
    lastIndex = match.index + token.length
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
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
        "space-y-1.5 text-[15.5px] leading-[1.38] text-[var(--wa-ink)] break-words",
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
                          {renderInline(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--wa-divider)]">
                    {block.rows.map((r, rIdx) => (
                      <tr key={rIdx}>
                        {r.map((cell, cIdx) => (
                          <td key={cIdx} className="py-1.5 px-2.5 text-[var(--wa-ink)] align-top tabular-nums">
                            {renderInline(cell)}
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
                  "font-semibold text-[var(--wa-ink-strong)] tracking-[-0.01em]",
                  block.level === 1 && "text-[17px] mt-2 mb-0.5",
                  block.level === 2 && "text-[16px] mt-2 mb-0.5",
                  block.level >= 3 && "text-[15px] mt-1.5 mb-0.5"
                )}
              >
                {renderInline(block.text)}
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
                  <p key={qIdx}>{renderInline(ql)}</p>
                ))}
              </blockquote>
            )

          case "ul":
            return (
              <ul key={idx} className="my-1.5 space-y-1 ps-4 list-disc marker:text-[var(--wa-blue)]">
                {block.items.map((item, iIdx) => (
                  <li key={iIdx} className="leading-[1.38]">
                    {renderInline(item)}
                  </li>
                ))}
              </ul>
            )

          case "ol":
            return (
              <ol
                key={idx}
                className="my-1.5 space-y-1 ps-5 list-decimal marker:text-[13px] marker:text-[var(--wa-muted)]"
              >
                {block.items.map((item, iIdx) => (
                  <li key={iIdx} className="leading-[1.38]">
                    {renderInline(item)}
                  </li>
                ))}
              </ol>
            )

          case "paragraph":
            return (
              <p key={idx} className="leading-[1.38] whitespace-pre-wrap">
                {renderInline(block.text)}
              </p>
            )
        }
      })}
    </div>
  )
}

export default MarkdownContent

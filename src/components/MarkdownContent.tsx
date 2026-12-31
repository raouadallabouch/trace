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
          className="font-departure text-[0.82em] px-1.5 py-0.5 bg-neutral-100 border border-neutral-200 text-neutral-900 [unicode-bidi:isolate]"
        >
          {token.slice(1, -1)}
        </code>
      )
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={key++} className="font-semibold text-neutral-950">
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
      className={cn(
        "space-y-2 text-sm sm:text-[15px] text-neutral-800 break-words",
        isRtl ? "font-cairo text-right" : "font-sans text-left",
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
                className="my-2.5 border border-neutral-200 bg-neutral-50 overflow-x-auto text-left"
              >
                {block.lang && (
                  <div className="px-3 py-1 border-b border-neutral-200 text-[10px] font-departure uppercase tracking-wider text-neutral-500">
                    {block.lang}
                  </div>
                )}
                <pre className="p-3 text-xs font-departure text-neutral-900 leading-relaxed whitespace-pre">
                  {block.code}
                </pre>
              </div>
            )

          case "table":
            return (
              <div key={idx} className="my-3 overflow-x-auto border-t border-b border-neutral-200">
                <table className="w-full text-xs sm:text-sm border-collapse">
                  <thead>
                    <tr className="border-b border-neutral-950 bg-neutral-50">
                      {block.headers.map((h, hIdx) => (
                        <th
                          key={hIdx}
                          className="py-2 px-2.5 text-start font-departure text-[11px] uppercase tracking-wider text-neutral-700 font-semibold whitespace-nowrap"
                        >
                          {renderInline(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {block.rows.map((r, rIdx) => (
                      <tr key={rIdx}>
                        {r.map((cell, cIdx) => (
                          <td key={cIdx} className="py-2 px-2.5 text-neutral-800 align-top tabular-nums">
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
                  "font-bold text-neutral-950 tracking-tight",
                  block.level === 1 && "text-base sm:text-lg mt-3 mb-1",
                  block.level === 2 && "text-sm sm:text-base mt-3 mb-1",
                  block.level >= 3 &&
                    "text-xs sm:text-sm uppercase font-departure tracking-wider mt-2.5 mb-1 text-neutral-700"
                )}
              >
                {renderInline(block.text)}
              </div>
            )

          case "hr":
            return <hr key={idx} className="my-3 border-neutral-200" />

          case "blockquote":
            return (
              <blockquote
                key={idx}
                className="my-2 ps-3 border-s-2 border-neutral-950 text-neutral-700 space-y-1"
              >
                {block.lines.map((ql, qIdx) => (
                  <p key={qIdx}>{renderInline(ql)}</p>
                ))}
              </blockquote>
            )

          case "ul":
            return (
              <ul key={idx} className="my-2 space-y-1 ps-4 list-disc marker:text-[#0052ff]">
                {block.items.map((item, iIdx) => (
                  <li key={iIdx} className="leading-relaxed">
                    {renderInline(item)}
                  </li>
                ))}
              </ul>
            )

          case "ol":
            return (
              <ol
                key={idx}
                className="my-2 space-y-1 ps-5 list-decimal marker:font-departure marker:text-xs marker:text-neutral-500"
              >
                {block.items.map((item, iIdx) => (
                  <li key={iIdx} className="leading-relaxed">
                    {renderInline(item)}
                  </li>
                ))}
              </ol>
            )

          case "paragraph":
            return (
              <p key={idx} className="leading-relaxed whitespace-pre-wrap">
                {renderInline(block.text)}
              </p>
            )
        }
      })}
    </div>
  )
}

export default MarkdownContent

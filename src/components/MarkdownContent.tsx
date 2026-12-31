import React from "react"
import { detectDirection } from "@/lib/rtl"
import { cn } from "@/lib/utils"

interface MarkdownContentProps {
  content: string
  className?: string
}

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  // Match inline code, bold, italic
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

export const MarkdownContent: React.FC<MarkdownContentProps> = ({ content, className }) => {
  const dir = detectDirection(content)
  const isRtl = dir === "rtl"
  const lines = content.replace(/\r\n/g, "\n").split("\n")

  const blocks: React.ReactNode[] = []
  let i = 0
  let blockKey = 0

  while (i < lines.length) {
    const line = lines[i]

    if (!line.trim()) {
      i++
      continue
    }

    // Fenced code block
    if (line.trim().startsWith("```")) {
      const lang = line.trim().slice(3).trim()
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      blocks.push(
        <div
          key={blockKey++}
          dir="ltr"
          className="my-2.5 border border-neutral-200 bg-neutral-50 overflow-x-auto text-left"
        >
          {lang && (
            <div className="px-3 py-1 border-b border-neutral-200 text-[10px] font-departure uppercase tracking-wider text-neutral-500">
              {lang}
            </div>
          )}
          <pre className="p-3 text-xs font-departure text-neutral-900 leading-relaxed whitespace-pre">
            {codeLines.join("\n")}
          </pre>
        </div>
      )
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
      blocks.push(
        <div key={blockKey++} className="my-3 overflow-x-auto border-t border-b border-neutral-200">
          <table className="w-full text-xs sm:text-sm border-collapse">
            <thead>
              <tr className="border-b border-neutral-950 bg-neutral-50">
                {headers.map((h, idx) => (
                  <th
                    key={idx}
                    className="py-2 px-2.5 text-start font-departure text-[11px] uppercase tracking-wider text-neutral-700 font-semibold whitespace-nowrap"
                  >
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {rows.map((r, rIdx) => (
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
      continue
    }

    // Headings
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line.trim())
    if (headingMatch) {
      const level = headingMatch[1].length
      const text = headingMatch[2]
      blocks.push(
        <div
          key={blockKey++}
          className={cn(
            "font-bold text-neutral-950 tracking-tight",
            level === 1 && "text-base sm:text-lg mt-3 mb-1",
            level === 2 && "text-sm sm:text-base mt-3 mb-1",
            level === 3 && "text-xs sm:text-sm uppercase font-departure tracking-wider mt-2.5 mb-1 text-neutral-700"
          )}
        >
          {renderInline(text)}
        </div>
      )
      i++
      continue
    }

    // Horizontal rule
    if (/^[-*_]{3,}\s*$/.test(line.trim())) {
      blocks.push(<hr key={blockKey++} className="my-3 border-neutral-200" />)
      i++
      continue
    }

    // Blockquote
    if (line.trim().startsWith(">")) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""))
        i++
      }
      blocks.push(
        <blockquote
          key={blockKey++}
          className="my-2 ps-3 border-s-2 border-neutral-950 text-neutral-700 space-y-1"
        >
          {quoteLines.map((ql, idx) => (
            <p key={idx}>{renderInline(ql)}</p>
          ))}
        </blockquote>
      )
      continue
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ""))
        i++
      }
      blocks.push(
        <ul key={blockKey++} className="my-2 space-y-1 ps-4 list-disc marker:text-[#0052ff]">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInline(item)}
            </li>
          ))}
        </ul>
      )
      continue
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""))
        i++
      }
      blocks.push(
        <ol key={blockKey++} className="my-2 space-y-1 ps-5 list-decimal marker:font-departure marker:text-xs marker:text-neutral-500">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInline(item)}
            </li>
          ))}
        </ol>
      )
      continue
    }

    // Regular paragraph (group contiguous plain lines)
    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("```") &&
      !lines[i].trim().startsWith("#") &&
      !lines[i].trim().startsWith(">") &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i])
      i++
    }
    blocks.push(
      <p key={blockKey++} className="leading-relaxed whitespace-pre-wrap">
        {renderInline(paraLines.join("\n"))}
      </p>
    )
  }

  return (
    <div
      dir={dir}
      className={cn(
        "space-y-2 text-sm sm:text-[15px] text-neutral-800 break-words",
        isRtl ? "font-cairo text-right" : "font-sans text-left",
        className
      )}
    >
      {blocks}
    </div>
  )
}

export default MarkdownContent

import React, { useEffect, useMemo, useRef, useState } from "react"
import {
  ArrowLeft,
  Calculator,
  Check,
  Copy,
  Delete,
  Keyboard,
  LayoutGrid,
  Plus,
  Trash2,
} from "lucide-react"
import { accountToSlug, evaluateCalculatorExpression } from "@/lib/calculator"
import type { AccountRow, AppSettings, ChatMessage } from "@/types"

interface CalculatorViewProps {
  settings: AppSettings
  accounts: AccountRow[]
  balancesByCurrency: Array<{ currency: string; total: number; accountCount: number }>
  messages: ChatMessage[]
  readOnlyOffline?: boolean
  onAppendEntries: (entries: ChatMessage[], options?: { localOnly?: boolean }) => void
  onClearChannel: () => void
  onMobileBack?: () => void
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  } catch {
    return ""
  }
}

export const CalculatorView: React.FC<CalculatorViewProps> = ({
  settings,
  accounts,
  balancesByCurrency,
  messages,
  readOnlyOffline = false,
  onAppendEntries,
  onClearChannel,
  onMobileBack,
}) => {
  const [expression, setExpression] = useState("")
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [keypadOpen, setKeypadOpen] = useState(true)
  const [useNativeKeyboard, setUseNativeKeyboard] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)

  const inputRef = useRef<HTMLInputElement | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)

  // Find the most recent successful calculation answer for ANS chaining
  const lastAnswer = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m.role === "assistant" && m.calcMeta?.exactResult) {
        return m.calcMeta.exactResult
      }
    }
    return null
  }, [messages])

  // Live preview calculation while typing or tapping keypad
  const livePreview = useMemo(() => {
    const trimmed = expression.trim()
    if (!trimmed) return null
    try {
      return evaluateCalculatorExpression(trimmed, {
        accounts,
        defaultCurrency: settings.defaultCurrency,
        lastAnswer,
      })
    } catch {
      return null
    }
  }, [expression, accounts, settings.defaultCurrency, lastAnswer])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" })
  }, [messages.length])

  const insertToken = (token: string) => {
    setErrorMsg(null)
    const el = inputRef.current
    if (el && typeof el.selectionStart === "number" && typeof el.selectionEnd === "number") {
      const start = el.selectionStart
      const end = el.selectionEnd
      const next = expression.slice(0, start) + token + expression.slice(end)
      setExpression(next)
      requestAnimationFrame(() => {
        if (inputRef.current) {
          const pos = start + token.length
          inputRef.current.setSelectionRange(pos, pos)
        }
      })
    } else {
      setExpression((prev) => prev + token)
    }
  }

  const handleBackspace = () => {
    setErrorMsg(null)
    const el = inputRef.current
    if (el && typeof el.selectionStart === "number" && typeof el.selectionEnd === "number") {
      const start = el.selectionStart
      const end = el.selectionEnd
      if (start !== end) {
        const next = expression.slice(0, start) + expression.slice(end)
        setExpression(next)
        requestAnimationFrame(() => inputRef.current?.setSelectionRange(start, start))
        return
      }
      if (start > 0) {
        const next = expression.slice(0, start - 1) + expression.slice(start)
        setExpression(next)
        requestAnimationFrame(() => inputRef.current?.setSelectionRange(start - 1, start - 1))
        return
      }
    }
    setExpression((prev) => prev.slice(0, -1))
  }

  const handleClearInput = () => {
    setExpression("")
    setErrorMsg(null)
  }

  const handleEvaluate = () => {
    const trimmed = expression.trim()
    if (!trimmed) return
    setErrorMsg(null)

    try {
      const res = evaluateCalculatorExpression(trimmed, {
        accounts,
        defaultCurrency: settings.defaultCurrency,
        lastAnswer,
      })

      const now = new Date().toISOString()
      const stamp = Date.now().toString(36)
      const userEntry: ChatMessage = {
        id: `msg_${stamp}_cu`,
        channelId: "calculator",
        role: "user",
        content: res.rawExpression,
        createdAt: now,
      }

      const breakdownLine =
        res.substitutions.length > 0
          ? res.substitutions
              .map((s) => `${s.token} = ${s.value}${s.currency ? ` ${s.currency}` : ""}`)
              .join(" · ")
          : undefined

      const resultEntry: ChatMessage = {
        id: `msg_${stamp}_ca`,
        channelId: "calculator",
        role: "assistant",
        content: res.formattedResult,
        calcMeta: {
          rawExpression: res.rawExpression,
          resolvedExpression: breakdownLine,
          exactResult: res.exactString,
          formattedResult: res.formattedResult,
        },
        createdAt: new Date(Date.now() + 1).toISOString(),
      }

      onAppendEntries([userEntry, resultEntry], { localOnly: readOnlyOffline })
      setExpression("")
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Invalid expression")
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault()
      handleEvaluate()
    } else if (e.key === "Escape") {
      e.preventDefault()
      handleClearInput()
    }
  }

  const handleCopy = (id: string, value: string) => {
    try {
      void navigator.clipboard.writeText(value)
      setCopiedId(id)
      setTimeout(() => setCopiedId(null), 1500)
    } catch {
      // ignore clipboard restriction
    }
  }

  // Pair up user + assistant entries into clean tape rows
  const tapePairs = useMemo(() => {
    const pairs: Array<{ user: ChatMessage; result?: ChatMessage }> = []
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i]
      if (m.role === "user") {
        const next = messages[i + 1]
        if (next && next.role === "assistant") {
          pairs.push({ user: m, result: next })
          i++
        } else {
          pairs.push({ user: m })
        }
      } else {
        pairs.push({ user: m, result: m })
      }
    }
    return pairs
  }, [messages])

  const activeAccounts = useMemo(() => accounts.filter((a) => !a.is_archived), [accounts])

  const keypadBtnBase =
    "h-11 sm:h-12 border border-neutral-200 bg-white hover:bg-neutral-50 active:bg-neutral-100 font-departure text-sm sm:text-base text-neutral-950 flex items-center justify-center transition-colors cursor-pointer select-none"
  const keypadOpBtn =
    "h-11 sm:h-12 border border-neutral-200 bg-neutral-50 hover:bg-neutral-100 hover:border-neutral-400 active:bg-neutral-200 font-departure text-sm sm:text-base text-neutral-900 flex items-center justify-center transition-colors cursor-pointer select-none"

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full bg-white">
      {/* Channel Header */}
      <div className="px-4 sm:px-6 py-2.5 border-b border-neutral-200 flex items-center justify-between gap-2 bg-white/95 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {onMobileBack && (
            <button
              type="button"
              onClick={onMobileBack}
              className="md:hidden inline-flex items-center gap-1 px-2 py-1 border border-neutral-200 hover:border-neutral-950 font-departure text-[10px] uppercase tracking-wider text-neutral-700 cursor-pointer shrink-0"
              aria-label="Back to chats"
            >
              <ArrowLeft className="w-3 h-3" />
              <span>CHATS</span>
            </button>
          )}
          <div className="w-7 h-7 border border-neutral-950 bg-neutral-950 text-white flex items-center justify-center shrink-0">
            <Calculator className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-sm sm:text-base font-bold text-neutral-950 truncate">
                Calculator
              </h2>
              <span className="font-departure text-[9px] uppercase tracking-wider px-1.5 py-0.5 bg-neutral-100 border border-neutral-200 text-neutral-600">
                LOCAL · NO AI
              </span>
            </div>
            <p className="text-[11px] text-neutral-500 truncate hidden sm:block">
              Exact decimal math with live account balance shortcuts · works offline
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setKeypadOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-1 border font-departure text-[10px] uppercase tracking-wider transition-colors cursor-pointer ${
              keypadOpen
                ? "border-[#0052ff] bg-[#0052ff]/[0.06] text-[#0052ff]"
                : "border-neutral-200 text-neutral-600 hover:border-neutral-950"
            }`}
            title={keypadOpen ? "Hide calculator keypad" : "Show calculator keypad"}
          >
            <LayoutGrid className="w-3 h-3" />
            <span className="hidden sm:inline">KEYPAD</span>
          </button>

          {messages.length > 0 && !readOnlyOffline && (
            confirmClear ? (
              <div className="inline-flex items-center gap-1 border border-red-300 bg-red-50 px-2 h-7">
                <span className="font-departure text-[10px] uppercase text-red-700">CLEAR?</span>
                <button
                  type="button"
                  onClick={() => {
                    onClearChannel()
                    setConfirmClear(false)
                  }}
                  className="font-departure text-[10px] uppercase font-bold text-red-700 hover:underline px-1 cursor-pointer"
                >
                  YES
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="font-departure text-[10px] uppercase text-neutral-600 hover:underline px-1 cursor-pointer"
                >
                  NO
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="inline-flex items-center justify-center w-7 h-7 border border-neutral-200 hover:border-red-500 text-neutral-400 hover:text-red-600 transition-colors cursor-pointer"
                title="Clear calculator tape"
                aria-label="Clear calculator tape"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )
          )}
        </div>
      </div>

      {/* Scrollable Tape Stream */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4">
        <div className="max-w-3xl mx-auto space-y-3">
          {tapePairs.length === 0 ? (
            <div className="py-6 sm:py-10 space-y-5">
              <div className="space-y-2 max-w-xl">
                <p className="font-departure text-[11px] uppercase tracking-[0.14em] text-[#0052ff]">
                  ZERO-AI · OFFLINE DECIMAL CALCULATOR
                </p>
                <h1 className="font-display text-2xl sm:text-3xl font-black tracking-tight text-neutral-950 leading-[1.1]">
                  Instant math with your live balances.
                </h1>
                <p className="text-sm text-neutral-600 leading-relaxed">
                  Tap keys below or type directly. Insert live balances with <code className="font-departure text-xs px-1 py-0.5 bg-neutral-100">/total</code> or any <code className="font-departure text-xs px-1 py-0.5 bg-neutral-100">@account</code> chip, chain previous results with <code className="font-departure text-xs px-1 py-0.5 bg-neutral-100">ANS</code>, and run percentages like <code className="font-departure text-xs px-1 py-0.5 bg-neutral-100">15% of 4890</code> or <code className="font-departure text-xs px-1 py-0.5 bg-neutral-100">200 + 15%</code>.
                </p>
              </div>

              {balancesByCurrency.length > 0 && (
                <div className="border-t-2 border-neutral-950 pt-3 flex flex-wrap items-center gap-4">
                  {balancesByCurrency.map((b) => (
                    <div key={b.currency} className="space-y-0.5">
                      <span className="block font-departure text-[10px] uppercase tracking-wider text-neutral-400">
                        LIVE NET ({b.currency})
                      </span>
                      <span className="font-departure text-base font-bold text-neutral-950 tabular-nums">
                        {b.total.toLocaleString(undefined, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}{" "}
                        {b.currency}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            tapePairs.map(({ user, result }) => {
              const formatted = result?.calcMeta?.formattedResult ?? result?.content ?? ""
              const exact = result?.calcMeta?.exactResult ?? formatted.replace(/,/g, "")
              const breakdown = result?.calcMeta?.resolvedExpression

              return (
                <div
                  key={user.id}
                  className="border border-neutral-200 bg-neutral-50/40 px-3.5 py-2.5 space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-departure text-xs sm:text-sm text-neutral-700 break-all" dir="ltr">
                        {user.content}
                      </p>
                      {breakdown && (
                        <p className="font-departure text-[10px] text-neutral-400 break-all" dir="ltr">
                          {breakdown}
                        </p>
                      )}
                    </div>
                    <span className="font-departure text-[10px] text-neutral-400 shrink-0">
                      {formatTime(user.createdAt)}
                    </span>
                  </div>

                  {result && (
                    <div className="pt-1.5 border-t border-neutral-200 flex items-center justify-between gap-3">
                      <span
                        className="font-departure text-lg sm:text-xl font-bold text-neutral-950 tabular-nums"
                        dir="ltr"
                      >
                        = {formatted}
                      </span>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => insertToken(exact)}
                          className="inline-flex items-center gap-1 px-2 py-1 border border-neutral-200 bg-white hover:border-[#0052ff] hover:text-[#0052ff] font-departure text-[10px] uppercase tracking-wider text-neutral-600 transition-colors cursor-pointer"
                          title="Insert result into expression"
                        >
                          <Plus className="w-3 h-3" />
                          <span>USE</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCopy(result.id, exact)}
                          className="inline-flex items-center gap-1 px-2 py-1 border border-neutral-200 bg-white hover:border-neutral-950 font-departure text-[10px] uppercase tracking-wider text-neutral-600 transition-colors cursor-pointer"
                          title="Copy exact number"
                        >
                          {copiedId === result.id ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-600" />
                              <span className="text-emerald-700">COPIED</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>COPY</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Bottom Calculator Console & Custom Swiss Keypad */}
      <div className="border-t border-neutral-200 bg-neutral-50/70 px-3 sm:px-6 pt-2.5 pb-3 safe-pb shrink-0">
        <div className="max-w-3xl mx-auto space-y-2">
          {/* Account Balance & Shortcut Chips */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
            {activeAccounts.length > 0 && (
              <button
                type="button"
                onClick={() => insertToken("/total")}
                className="px-2 py-1 border border-neutral-950 bg-neutral-950 text-white hover:bg-[#0052ff] hover:border-[#0052ff] font-departure text-[10px] uppercase tracking-wider whitespace-nowrap transition-colors cursor-pointer shrink-0"
              >
                /total
              </button>
            )}
            <button
              type="button"
              onClick={() => insertToken("ANS")}
              disabled={lastAnswer === null}
              className="px-2 py-1 border border-neutral-300 bg-white hover:border-[#0052ff] hover:text-[#0052ff] font-departure text-[10px] uppercase tracking-wider text-neutral-700 whitespace-nowrap transition-colors cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              ANS{lastAnswer !== null ? ` (${Number(lastAnswer).toLocaleString(undefined, { maximumFractionDigits: 2 })})` : ""}
            </button>
            {activeAccounts.map((acc) => {
              const slug = accountToSlug(acc.name)
              return (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => insertToken(`@${slug}`)}
                  className="px-2 py-1 border border-neutral-200 bg-white hover:border-[#0052ff] hover:text-[#0052ff] text-[11px] text-neutral-700 whitespace-nowrap transition-colors cursor-pointer shrink-0 tabular-nums"
                  title={`Insert @${slug} (${acc.balance.toFixed(2)} ${acc.currency})`}
                >
                  <span className="font-medium">{acc.name}</span>{" "}
                  <span className="font-departure text-[10px] text-neutral-500" dir="ltr">
                    {acc.balance.toFixed(2)} {acc.currency}
                  </span>
                </button>
              )
            })}
          </div>

          {/* Expression Display + Live Preview */}
          <div className="border border-neutral-950 bg-white focus-within:border-[#0052ff] transition-colors">
            <div className="flex items-center gap-2 px-3 py-2">
              <input
                ref={inputRef}
                type="text"
                dir="ltr"
                inputMode={keypadOpen && !useNativeKeyboard ? "none" : "text"}
                value={expression}
                onChange={(e) => {
                  setExpression(e.target.value)
                  setErrorMsg(null)
                }}
                onKeyDown={handleKeyDown}
                placeholder="0  (e.g. @cash + 250 × 2, or 15% of /total)"
                className="flex-1 min-w-0 bg-transparent font-departure text-base sm:text-lg text-neutral-950 placeholder:text-neutral-400 outline-none tabular-nums"
              />

              {/* Toggle native keyboard for mobile users who want to type @names manually */}
              <button
                type="button"
                onClick={() => {
                  setUseNativeKeyboard((v) => !v)
                  requestAnimationFrame(() => inputRef.current?.focus())
                }}
                className={`p-1.5 border transition-colors cursor-pointer shrink-0 sm:hidden ${
                  useNativeKeyboard
                    ? "border-[#0052ff] text-[#0052ff] bg-[#0052ff]/[0.06]"
                    : "border-neutral-200 text-neutral-500"
                }`}
                title="Toggle device keyboard"
                aria-label="Toggle device keyboard"
              >
                <Keyboard className="w-4 h-4" />
              </button>

              {!keypadOpen && (
                <button
                  type="button"
                  onClick={handleEvaluate}
                  disabled={!expression.trim()}
                  className="h-8 px-4 bg-[#0052ff] hover:bg-[#0038b8] text-white font-departure text-xs uppercase tracking-wider cursor-pointer disabled:opacity-40"
                >
                  =
                </button>
              )}
            </div>

            {/* Live instant preview / error bar */}
            <div className="px-3 py-1 border-t border-neutral-100 bg-neutral-50/70 flex items-center justify-between min-h-[26px]">
              {errorMsg ? (
                <span className="font-departure text-[11px] text-red-600 truncate">{errorMsg}</span>
              ) : livePreview ? (
                <>
                  <span className="font-departure text-[10px] uppercase tracking-wider text-neutral-400">
                    PREVIEW
                  </span>
                  <span
                    className="font-departure text-xs sm:text-sm font-bold text-[#0052ff] tabular-nums"
                    dir="ltr"
                  >
                    = {livePreview.formattedResult}
                  </span>
                </>
              ) : (
                <span className="font-departure text-[10px] uppercase tracking-wider text-neutral-400">
                  {readOnlyOffline
                    ? "OFFLINE LOCAL TAPE · READY"
                    : "EXACT DECIMAL ENGINE · READY"}
                </span>
              )}
            </div>
          </div>

          {/* Custom 5x5 Swiss-Modernist Calculator Keypad */}
          {keypadOpen && (
            <div className="grid grid-cols-5 gap-1.5 select-none" dir="ltr">
              {/* Row 1 */}
              <button
                type="button"
                onClick={handleClearInput}
                className="h-11 sm:h-12 border border-red-200 bg-red-50/60 hover:bg-red-100 text-red-700 font-departure text-xs sm:text-sm font-bold flex items-center justify-center transition-colors cursor-pointer"
              >
                AC
              </button>
              <button
                type="button"
                onClick={handleBackspace}
                aria-label="Backspace"
                className={keypadOpBtn}
              >
                <Delete className="w-4 h-4" />
              </button>
              <button type="button" onClick={() => insertToken("(")} className={keypadOpBtn}>
                (
              </button>
              <button type="button" onClick={() => insertToken(")")} className={keypadOpBtn}>
                )
              </button>
              <button type="button" onClick={() => insertToken("%")} className={keypadOpBtn}>
                %
              </button>

              {/* Row 2 */}
              <button type="button" onClick={() => insertToken("7")} className={keypadBtnBase}>
                7
              </button>
              <button type="button" onClick={() => insertToken("8")} className={keypadBtnBase}>
                8
              </button>
              <button type="button" onClick={() => insertToken("9")} className={keypadBtnBase}>
                9
              </button>
              <button type="button" onClick={() => insertToken(" ÷ ")} className={keypadOpBtn}>
                ÷
              </button>
              <button type="button" onClick={() => insertToken(" ^ ")} className={keypadOpBtn}>
                ^
              </button>

              {/* Row 3 */}
              <button type="button" onClick={() => insertToken("4")} className={keypadBtnBase}>
                4
              </button>
              <button type="button" onClick={() => insertToken("5")} className={keypadBtnBase}>
                5
              </button>
              <button type="button" onClick={() => insertToken("6")} className={keypadBtnBase}>
                6
              </button>
              <button type="button" onClick={() => insertToken(" × ")} className={keypadOpBtn}>
                ×
              </button>
              <button
                type="button"
                onClick={() => insertToken(" of ")}
                className={`${keypadOpBtn} text-xs uppercase`}
                title="Percentage of value (e.g. 15% of 4890)"
              >
                OF
              </button>

              {/* Row 4 */}
              <button type="button" onClick={() => insertToken("1")} className={keypadBtnBase}>
                1
              </button>
              <button type="button" onClick={() => insertToken("2")} className={keypadBtnBase}>
                2
              </button>
              <button type="button" onClick={() => insertToken("3")} className={keypadBtnBase}>
                3
              </button>
              <button type="button" onClick={() => insertToken(" − ")} className={keypadOpBtn}>
                −
              </button>
              <button
                type="button"
                onClick={() => insertToken("ANS")}
                disabled={lastAnswer === null}
                className={`${keypadOpBtn} text-xs uppercase disabled:opacity-40 disabled:cursor-not-allowed`}
              >
                ANS
              </button>

              {/* Row 5 */}
              <button
                type="button"
                onClick={() => insertToken("0")}
                className={`${keypadBtnBase} col-span-2`}
              >
                0
              </button>
              <button type="button" onClick={() => insertToken(".")} className={keypadBtnBase}>
                .
              </button>
              <button type="button" onClick={() => insertToken(" + ")} className={keypadOpBtn}>
                +
              </button>
              <button
                type="button"
                onClick={handleEvaluate}
                className="h-11 sm:h-12 border border-[#0038b8] bg-[#0052ff] hover:bg-[#0038b8] active:bg-[#002d94] text-white font-departure text-lg font-bold flex items-center justify-center transition-colors cursor-pointer"
              >
                =
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default CalculatorView

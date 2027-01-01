import React, { useEffect, useMemo, useRef, useState } from "react"
import {
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  Copy,
  Delete,
  Keyboard,
  LayoutGrid,
  Lock,
  Plus,
  Trash2,
} from "lucide-react"
import { accountToSlug, evaluateCalculatorExpression } from "@/lib/calculator"
import { verifyActionPasskey } from "@/lib/biometrics"
import type { AccountRow, AppSettings, ChatMessage } from "@/types"
import { ChannelAvatar } from "./ChannelSidebar"

interface CalculatorViewProps {
  isVisible?: boolean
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
    return new Date(iso).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
  } catch {
    return ""
  }
}

export const CalculatorView: React.FC<CalculatorViewProps> = ({
  isVisible = true,
  settings,
  accounts,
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
  const [showScrollDown, setShowScrollDown] = useState(false)

  const inputRef = useRef<HTMLInputElement | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)
  const nearBottomRef = useRef(true)

  const getDistanceFromBottom = (): number => {
    if (typeof window === "undefined") return 0
    if (window.innerWidth >= 768 && scrollContainerRef.current) {
      const el = scrollContainerRef.current
      return Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight)
    }
    return Math.max(0, document.documentElement.scrollHeight - window.scrollY - window.innerHeight)
  }

  const scrollToBottom = (behavior: ScrollBehavior = "smooth") => {
    nearBottomRef.current = true
    setShowScrollDown(false)
    if (typeof window !== "undefined" && window.innerWidth >= 768 && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({
        top: scrollContainerRef.current.scrollHeight,
        behavior,
      })
    } else if (typeof window !== "undefined") {
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior,
      })
    } else {
      bottomRef.current?.scrollIntoView({ behavior })
    }
  }

  const lastAnswer = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m.role === "assistant" && m.calcMeta?.exactResult) {
        return m.calcMeta.exactResult
      }
    }
    return null
  }, [messages])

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
    if (!isVisible) {
      setShowScrollDown(false)
      return
    }
    const updateScrollState = () => {
      const dist = getDistanceFromBottom()
      nearBottomRef.current = dist < 130
      setShowScrollDown(dist > 130)
    }
    const el = scrollContainerRef.current
    el?.addEventListener("scroll", updateScrollState, { passive: true })
    window.addEventListener("scroll", updateScrollState, { passive: true })
    window.addEventListener("resize", updateScrollState, { passive: true })
    updateScrollState()
    return () => {
      el?.removeEventListener("scroll", updateScrollState)
      window.removeEventListener("scroll", updateScrollState)
      window.removeEventListener("resize", updateScrollState)
    }
  }, [isVisible])

  useEffect(() => {
    if (!isVisible) return
    scrollToBottom("smooth")
  }, [isVisible, messages.length])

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
    if (e.key === "Enter" || e.key === "=") {
      e.preventDefault()
      handleEvaluate()
    } else if (e.key === "Escape") {
      e.preventDefault()
      handleClearInput()
    }
  }

  // On Desktop, allow typing numbers/operators directly from physical keyboard even when the input isn't focused
  const calcActionsRef = useRef({
    insertToken,
    handleBackspace,
    handleEvaluate,
    handleClearInput,
  })
  calcActionsRef.current = {
    insertToken,
    handleBackspace,
    handleEvaluate,
    handleClearInput,
  }

  useEffect(() => {
    if (!isVisible) return

    if (typeof window !== "undefined" && window.innerWidth >= 768) {
      requestAnimationFrame(() => inputRef.current?.focus())
    }

    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const active = document.activeElement
      if (active === inputRef.current) return
      if (
        active instanceof HTMLElement &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT" ||
          active.isContentEditable)
      ) {
        return
      }

      const key = e.key
      if (key === "Enter" || key === "=") {
        e.preventDefault()
        calcActionsRef.current.handleEvaluate()
      } else if (key === "Backspace") {
        e.preventDefault()
        calcActionsRef.current.handleBackspace()
      } else if (key === "Escape") {
        e.preventDefault()
        calcActionsRef.current.handleClearInput()
      } else if (key === "+") {
        e.preventDefault()
        calcActionsRef.current.insertToken(" + ")
      } else if (key === "-") {
        e.preventDefault()
        calcActionsRef.current.insertToken(" − ")
      } else if (key === "*") {
        e.preventDefault()
        calcActionsRef.current.insertToken(" × ")
      } else if (key === "/") {
        e.preventDefault()
        calcActionsRef.current.insertToken("/")
      } else if (/^[0-9.%()^@a-zA-Z ]$/.test(key)) {
        e.preventDefault()
        calcActionsRef.current.insertToken(key)
      }
    }

    window.addEventListener("keydown", onGlobalKeyDown)
    return () => window.removeEventListener("keydown", onGlobalKeyDown)
  }, [isVisible])

  const handleCopy = (id: string, value: string) => {
    try {
      void navigator.clipboard.writeText(value)
      setCopiedId(id)
      setTimeout(() => setCopiedId(null), 1500)
    } catch {
      // ignore clipboard errors
    }
  }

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

  // Authentic iOS keyboard keycap styles matching Figma message.1 keyboard
  const iosDigitKey =
    "h-11 sm:h-12 rounded-[7px] bg-[var(--wa-keypad-digit)] hover:bg-[var(--wa-keypad-digit-hover)] active:opacity-80 text-[var(--wa-keypad-ink)] text-[19px] font-normal shadow-[0_1px_0_rgba(0,0,0,0.3)] flex items-center justify-center transition-colors cursor-pointer select-none"
  const iosUtilKey =
    "h-11 sm:h-12 rounded-[7px] bg-[var(--wa-keypad-util)] hover:bg-[var(--wa-keypad-util-hover)] active:opacity-80 text-[var(--wa-keypad-ink)] text-[15px] font-medium shadow-[0_1px_0_rgba(0,0,0,0.3)] flex items-center justify-center transition-colors cursor-pointer select-none"

  return (
    <div className="relative flex flex-col flex-1 min-h-0 w-full">
      {/* WhatsApp iOS Contact Header (100% Solid #F4F2FA, fixed on mobile, zero blur) */}
      <header className="ios-fixed-header bg-[var(--wa-chrome)] border-b border-[var(--wa-divider)] shrink-0">
        <div className="w-full px-2 sm:px-4 md:h-[54px] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
            {onMobileBack && (
              <button
                type="button"
                onClick={onMobileBack}
                className="md:hidden inline-flex items-center text-[var(--wa-blue)] hover:opacity-75 py-1 pe-1 cursor-pointer shrink-0"
                aria-label="Back to Chats"
              >
                <ChevronLeft className="w-7 h-7 -ms-1" strokeWidth={2.2} />
                <span className="text-[16px] -ms-1">Chats</span>
              </button>
            )}

            <ChannelAvatar channelId="calculator" size="sm" />

            <div className="min-w-0">
              <h2 className="text-[16px] sm:text-[17px] font-semibold tracking-[-0.35px] text-[var(--wa-ink)] leading-tight truncate">
                Calculator
              </h2>
              <p className="text-[12px] text-[var(--wa-muted)] leading-tight truncate">
                local · no AI · works offline
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setKeypadOpen((v) => !v)}
              className={`px-2.5 py-1 rounded-full text-[12.5px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
                keypadOpen
                  ? "bg-[var(--wa-blue)]/15 text-[var(--wa-blue)]"
                  : "bg-[var(--wa-surface)] border border-[var(--wa-divider)] text-[var(--wa-muted)] hover:text-[var(--wa-ink)]"
              }`}
              title={keypadOpen ? "Hide keypad" : "Show keypad"}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Keypad</span>
            </button>

            {messages.length > 0 && !readOnlyOffline && (
              confirmClear ? (
                <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--wa-surface)] border border-[var(--wa-red)]/40 px-2.5 py-1 text-[12px]">
                  <span className="text-[var(--wa-red)] font-medium">Clear?</span>
                  <button
                    type="button"
                    onClick={() => {
                      void (async () => {
                        try {
                          const ok = await verifyActionPasskey()
                          if (!ok) {
                            setErrorMsg("Verification was cancelled.")
                            return
                          }
                          onClearChannel()
                          setConfirmClear(false)
                        } catch (err) {
                          setErrorMsg(
                            err instanceof Error ? err.message : "Verification failed."
                          )
                          setConfirmClear(false)
                        }
                      })()
                    }}
                    className="font-semibold text-[var(--wa-red)] cursor-pointer"
                  >
                    Yes
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="text-[var(--wa-muted)] cursor-pointer"
                  >
                    No
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--wa-blue)] hover:bg-current/5 transition-colors cursor-pointer"
                  title="Clear calculator history"
                  aria-label="Clear calculator history"
                >
                  <Trash2 className="w-[18px] h-[18px]" strokeWidth={1.9} />
                </button>
              )
            )}
          </div>
        </div>
      </header>

      {/* Warm WhatsApp Wallpaper Tape Stream — full-width WhatsApp Desktop framing */}
      <div
        ref={scrollContainerRef}
        data-chat-scroll="true"
        className={`flex-1 md:overflow-y-auto wa-wallpaper ios-header-offset px-3 sm:px-6 lg:px-10 ${
          keypadOpen ? "pb-[370px] md:pb-4" : "pb-[125px] md:pb-4"
        }`}
      >
        <div className="w-full pt-3 md:pt-4 space-y-2.5">
          <div className="flex justify-center py-0.5">
            <div className="max-w-[360px] px-3.5 py-2 rounded-[10px] bg-[var(--wa-banner-bg)] text-[var(--wa-banner-ink)] text-[12px] leading-[1.4] text-center shadow-[0_1px_1px_rgba(0,0,0,0.09)]">
              <Lock className="w-3 h-3 inline-block -mt-0.5 mr-1 text-current" />
              <span>
                100% local exact calculator with zero AI. Tap any account chip,{" "}
                <strong>/total</strong>, or <strong>ANS</strong> to calculate with live balances.
              </span>
            </div>
          </div>

          {tapePairs.map(({ user, result }) => {
            const formatted = result?.calcMeta?.formattedResult ?? result?.content ?? ""
            const exact = result?.calcMeta?.exactResult ?? formatted.replace(/,/g, "")
            const breakdown = result?.calcMeta?.resolvedExpression

            return (
              <div key={user.id} className="space-y-1.5 wa-bubble-in">
                {/* Outgoing Green Bubble: User Expression */}
                <div className="flex justify-end">
                  <div className="max-w-[85%] sm:max-w-[68%] lg:max-w-[540px] bg-[var(--wa-bubble-out)] text-[var(--wa-ink)] rounded-[12px] rounded-tr-[4px] px-3 py-1.5 wa-bubble-shadow">
                    <p
                      className="text-[16px] leading-[1.35] font-medium tabular-nums break-all"
                      dir="ltr"
                    >
                      {user.content}
                    </p>
                    <div className="mt-0.5 flex items-center justify-end gap-1 select-none">
                      <span className="text-[11px] text-[var(--wa-ink)]/65 tabular-nums">
                        {formatTime(user.createdAt)}
                      </span>
                      <CheckCheck className="w-[15px] h-[15px] text-[var(--wa-check)]" />
                    </div>
                  </div>
                </div>

                {/* Incoming White Bubble: Exact Result */}
                {result && (
                  <div className="flex justify-start">
                    <div className="max-w-[88%] sm:max-w-[70%] lg:max-w-[560px] bg-[var(--wa-bubble-in)] text-[var(--wa-ink)] rounded-[12px] rounded-tl-[4px] px-3.5 py-2 wa-bubble-shadow space-y-1.5">
                      {breakdown && (
                        <p className="text-[11.5px] text-[var(--wa-muted)] tabular-nums" dir="ltr">
                          {breakdown}
                        </p>
                      )}
                      <p
                        className="text-[22px] font-bold tracking-[-0.4px] text-[var(--wa-ink-strong)] tabular-nums leading-tight"
                        dir="ltr"
                      >
                        = {formatted}
                      </p>
                      <div className="flex items-center justify-between gap-3 pt-0.5">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => insertToken(exact)}
                            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[var(--wa-chrome)] hover:bg-[var(--wa-blue)]/15 text-[12px] font-medium text-[var(--wa-blue)] transition-colors cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                            <span>Use</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCopy(result.id, exact)}
                            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[var(--wa-chrome)] hover:bg-[var(--wa-surface-active)] text-[12px] font-medium text-[var(--wa-ink)] transition-colors cursor-pointer"
                          >
                            {copiedId === result.id ? (
                              <>
                                <Check className="w-3 h-3 text-[var(--wa-green-text)]" />
                                <span className="text-[var(--wa-green-text)]">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3 text-[var(--wa-muted)]" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        </div>
                        <span className="text-[11px] text-[var(--wa-muted)] tabular-nums">
                          {formatTime(result.createdAt)}
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Floating Scroll-to-Bottom Button */}
      {showScrollDown && isVisible && (
        <button
          type="button"
          onClick={() => scrollToBottom("smooth")}
          aria-label="Scroll to latest calculation"
          title="Jump to latest calculation"
          className={`fixed md:absolute right-3.5 sm:right-5 z-20 w-10 h-10 rounded-full bg-[var(--wa-surface)] hover:bg-[var(--wa-surface-hover)] active:scale-95 border border-[var(--wa-divider)] text-[var(--wa-ink)] shadow-[0_3px_12px_rgba(0,0,0,0.26)] flex items-center justify-center transition-all cursor-pointer ${
            keypadOpen
              ? "bottom-[362px] md:bottom-[348px]"
              : "bottom-[118px] md:bottom-[114px]"
          }`}
        >
          <ChevronDown className="w-5 h-5" strokeWidth={2.3} />
        </button>
      )}

      {/* WhatsApp Composer + Account Balance Chips + Native iOS-Style Keypad */}
      <div className="ios-chat-composer fixed bottom-0 left-0 right-0 z-30 md:static shrink-0">
        {/* Top strip: Balance shortcut pills + Rounded Expression Bar (#F4F2FA) */}
        <div className="bg-[var(--wa-chrome)] border-t-[0.5px] border-[var(--wa-bar-border)] px-3 sm:px-5 py-2 space-y-2">
          <div className="w-full space-y-2">
            {/* Horizontally scrollable rounded balance chips */}
            <div
              data-no-swipe="true"
              className="flex items-center gap-1.5 overflow-x-auto no-scrollbar"
            >
              {activeAccounts.length > 0 && (
                <button
                  type="button"
                  onClick={() => insertToken("/total")}
                  className="px-2.5 py-1 rounded-full bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] text-white text-[12px] font-medium whitespace-nowrap transition-colors cursor-pointer shrink-0"
                >
                  /total
                </button>
              )}
              <button
                type="button"
                onClick={() => insertToken("ANS")}
                disabled={lastAnswer === null}
                className="px-2.5 py-1 rounded-full bg-[var(--wa-surface)] border border-[var(--wa-divider)] hover:border-[var(--wa-blue)] text-[12px] font-medium text-[var(--wa-ink)] whitespace-nowrap transition-colors cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                ANS
                {lastAnswer !== null
                  ? ` (${Number(lastAnswer).toLocaleString(undefined, { maximumFractionDigits: 2 })})`
                  : ""}
              </button>
              {activeAccounts.map((acc) => {
                const slug = accountToSlug(acc.name)
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => insertToken(`@${slug}`)}
                    className="px-2.5 py-1 rounded-full bg-[var(--wa-surface)] border border-[var(--wa-divider)] hover:border-[var(--wa-blue)] text-[12px] text-[var(--wa-ink)] whitespace-nowrap transition-colors cursor-pointer shrink-0 tabular-nums"
                    title={`Insert @${slug} (${acc.balance.toFixed(2)} ${acc.currency})`}
                  >
                    <span className="font-medium">{acc.name}</span>{" "}
                    <span className="text-[var(--wa-muted)]" dir="ltr">
                      {acc.balance.toFixed(2)} {acc.currency}
                    </span>
                  </button>
                )
              })}
            </div>

            {/* Rounded White Expression Pill + Live Preview */}
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0 bg-[var(--wa-surface)] border border-[var(--wa-divider)] focus-within:border-[var(--wa-blue)]/60 rounded-[20px] px-3.5 py-1.5 flex items-center gap-2">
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
                  placeholder="0"
                  className="flex-1 min-w-0 bg-transparent text-[17px] text-[var(--wa-ink)] placeholder:text-[var(--wa-muted)] outline-none tabular-nums"
                />

                {errorMsg ? (
                  <span className="text-[12px] text-[var(--wa-red)] truncate max-w-[45%] shrink-0">
                    {errorMsg}
                  </span>
                ) : livePreview ? (
                  <span
                    className="text-[15px] font-semibold text-[var(--wa-blue)] tabular-nums shrink-0"
                    dir="ltr"
                  >
                    = {livePreview.formattedResult}
                  </span>
                ) : null}

                <button
                  type="button"
                  onClick={() => {
                    setUseNativeKeyboard((v) => !v)
                    requestAnimationFrame(() => inputRef.current?.focus())
                  }}
                  className={`p-1 rounded-full transition-colors cursor-pointer shrink-0 sm:hidden ${
                    useNativeKeyboard ? "text-[var(--wa-blue)] bg-[var(--wa-blue)]/10" : "text-[var(--wa-muted)]"
                  }`}
                  title="Toggle system keyboard"
                  aria-label="Toggle system keyboard"
                >
                  <Keyboard className="w-4 h-4" />
                </button>
              </div>

              {!keypadOpen && (
                <button
                  type="button"
                  onClick={handleEvaluate}
                  disabled={!expression.trim()}
                  className="w-[36px] h-[36px] rounded-full bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] disabled:bg-[var(--wa-bar-border)] text-white text-[18px] font-semibold flex items-center justify-center cursor-pointer shrink-0"
                >
                  =
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Native iOS Keyboard Tray (#CFD3DC) matching Figma message.1 keyboard */}
        {keypadOpen && (
          <div className="bg-[var(--wa-keypad-tray)] px-2 sm:px-5 pt-2 safe-pb">
            <div className="w-full md:max-w-2xl md:mx-auto grid grid-cols-5 gap-1.5 select-none" dir="ltr">
              {/* Row 1 */}
              <button
                type="button"
                onClick={handleClearInput}
                className="h-11 sm:h-12 rounded-[7px] bg-[var(--wa-keypad-util)] hover:bg-[var(--wa-keypad-util-hover)] active:opacity-80 text-[var(--wa-red)] text-[15px] font-semibold shadow-[0_1px_0_rgba(0,0,0,0.3)] flex items-center justify-center transition-colors cursor-pointer"
              >
                AC
              </button>
              <button
                type="button"
                onClick={handleBackspace}
                aria-label="Backspace"
                className={iosUtilKey}
              >
                <Delete className="w-5 h-5" />
              </button>
              <button type="button" onClick={() => insertToken("(")} className={iosUtilKey}>
                (
              </button>
              <button type="button" onClick={() => insertToken(")")} className={iosUtilKey}>
                )
              </button>
              <button type="button" onClick={() => insertToken("%")} className={iosUtilKey}>
                %
              </button>

              {/* Row 2 */}
              <button type="button" onClick={() => insertToken("7")} className={iosDigitKey}>
                7
              </button>
              <button type="button" onClick={() => insertToken("8")} className={iosDigitKey}>
                8
              </button>
              <button type="button" onClick={() => insertToken("9")} className={iosDigitKey}>
                9
              </button>
              <button type="button" onClick={() => insertToken(" ÷ ")} className={iosUtilKey}>
                ÷
              </button>
              <button type="button" onClick={() => insertToken(" ^ ")} className={iosUtilKey}>
                ^
              </button>

              {/* Row 3 */}
              <button type="button" onClick={() => insertToken("4")} className={iosDigitKey}>
                4
              </button>
              <button type="button" onClick={() => insertToken("5")} className={iosDigitKey}>
                5
              </button>
              <button type="button" onClick={() => insertToken("6")} className={iosDigitKey}>
                6
              </button>
              <button type="button" onClick={() => insertToken(" × ")} className={iosUtilKey}>
                ×
              </button>
              <button
                type="button"
                onClick={() => insertToken(" of ")}
                className={iosUtilKey}
                title="Percentage of value"
              >
                of
              </button>

              {/* Row 4 */}
              <button type="button" onClick={() => insertToken("1")} className={iosDigitKey}>
                1
              </button>
              <button type="button" onClick={() => insertToken("2")} className={iosDigitKey}>
                2
              </button>
              <button type="button" onClick={() => insertToken("3")} className={iosDigitKey}>
                3
              </button>
              <button type="button" onClick={() => insertToken(" − ")} className={iosUtilKey}>
                −
              </button>
              <button
                type="button"
                onClick={() => insertToken("ANS")}
                disabled={lastAnswer === null}
                className={`${iosUtilKey} text-[13px] disabled:opacity-45 disabled:cursor-not-allowed`}
              >
                ANS
              </button>

              {/* Row 5 */}
              <button
                type="button"
                onClick={() => insertToken("0")}
                className={`${iosDigitKey} col-span-2`}
              >
                0
              </button>
              <button type="button" onClick={() => insertToken(".")} className={iosDigitKey}>
                .
              </button>
              <button type="button" onClick={() => insertToken(" + ")} className={iosUtilKey}>
                +
              </button>
              <button
                type="button"
                onClick={handleEvaluate}
                className="h-11 sm:h-12 rounded-[7px] bg-[var(--wa-blue)] hover:bg-[var(--wa-blue-hover)] active:bg-[#0055b8] text-white text-[22px] font-medium shadow-[0_1px_0_rgba(0,0,0,0.3)] flex items-center justify-center transition-colors cursor-pointer"
              >
                =
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default React.memo(CalculatorView)

import React from "react"
import { ArrowRight, Brain, Check, Loader2, RotateCcw } from "lucide-react"
import { formatMoney } from "@/lib/rtl"
import type { RichChatCard } from "@/types"

interface RichChatCardsProps {
  cards: RichChatCard[]
  isTopBlock?: boolean
  onOpenDatabase?: () => void
  onUndo?: (snapshotId: string, receiptId: string) => Promise<void>
  undoingId?: string | null
}

function formatAccountTypeLabel(raw: string): string {
  return raw
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

export const RichChatCards: React.FC<RichChatCardsProps> = ({
  cards,
  isTopBlock = false,
  onOpenDatabase,
  onUndo,
  undoingId = null,
}) => {
  if (!cards || cards.length === 0) return null

  return (
    <div className="space-y-2">
      {cards.map((card, idx) => {
        const cardRadius =
          isTopBlock && idx === 0 ? "rounded-[10px] rounded-tl-[4px]" : "rounded-[10px]"

        if (card.kind === "balance") {
          const single = card.accounts.length === 1 ? card.accounts[0] : null

          if (single) {
            return (
              <div
                key={`bal_${single.id}_${idx}`}
                onClick={onOpenDatabase}
                role={onOpenDatabase ? "button" : undefined}
                tabIndex={onOpenDatabase ? 0 : undefined}
                onKeyDown={
                  onOpenDatabase
                    ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault()
                          onOpenDatabase()
                        }
                      }
                    : undefined
                }
                className={`${cardRadius} bg-[var(--wa-chrome)] border border-[var(--wa-divider)] px-3 py-2.5 space-y-1.5 ${
                  onOpenDatabase ? "cursor-pointer hover:border-[var(--wa-blue)]/50 transition-colors" : ""
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[14.5px] font-semibold text-[var(--wa-ink-strong)] leading-snug truncate">
                      {single.name}
                    </p>
                    {single.institution && (
                      <p className="text-[12px] text-[var(--wa-muted)] leading-snug truncate">
                        {single.institution}
                      </p>
                    )}
                  </div>
                  <span className="shrink-0 px-2 py-0.5 rounded-full bg-[var(--wa-search)] text-[11px] font-medium text-[var(--wa-muted)]">
                    {formatAccountTypeLabel(single.accountType)}
                  </span>
                </div>

                <div
                  dir="ltr"
                  className="text-[22px] font-bold tracking-[-0.02em] text-[var(--wa-ink-strong)] tabular-nums leading-tight"
                >
                  {formatMoney(single.balance, single.currency)}
                </div>
              </div>
            )
          }

          return (
            <div
              key={`bal_multi_${idx}`}
              className={`${cardRadius} bg-[var(--wa-chrome)] border border-[var(--wa-divider)] overflow-hidden`}
            >
              <div className="px-3 py-2 border-b border-[var(--wa-divider)] flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--wa-muted)]">
                  {card.title}
                </span>
                {onOpenDatabase && (
                  <button
                    type="button"
                    onClick={onOpenDatabase}
                    className="text-[12px] font-medium text-[var(--wa-blue)] hover:opacity-80 cursor-pointer"
                  >
                    Open
                  </button>
                )}
              </div>

              <div className="divide-y divide-[var(--wa-divider)]">
                {card.accounts.map((acc) => (
                  <div
                    key={acc.id}
                    className="px-3 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-[14px] font-medium text-[var(--wa-ink)] leading-snug truncate">
                        {acc.name}
                      </p>
                      <p className="text-[11.5px] text-[var(--wa-muted)] truncate">
                        {acc.institution
                          ? `${acc.institution} · ${formatAccountTypeLabel(acc.accountType)}`
                          : formatAccountTypeLabel(acc.accountType)}
                      </p>
                    </div>
                    <span
                      dir="ltr"
                      className="text-[14.5px] font-semibold text-[var(--wa-ink-strong)] tabular-nums shrink-0"
                    >
                      {formatMoney(acc.balance, acc.currency)}
                    </span>
                  </div>
                ))}
              </div>

              {card.totals && card.totals.length > 0 && (
                <div className="px-3 py-2.5 bg-[var(--wa-surface)] border-t border-[var(--wa-divider)] space-y-1">
                  {card.totals.map((t) => (
                    <div
                      key={t.currency}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="text-[12.5px] font-semibold text-[var(--wa-muted)]">
                        Total ({t.currency})
                      </span>
                      <span
                        dir="ltr"
                        className="text-[16px] font-bold text-[var(--wa-ink-strong)] tabular-nums"
                      >
                        {formatMoney(t.total, t.currency)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        }

        if (card.kind === "debt") {
          return (
            <div key={`debt_grp_${idx}`} className="space-y-2">
              {card.debts.map((debt, debtIdx) => {
                const debtRadius =
                  isTopBlock && idx === 0 && debtIdx === 0
                    ? "rounded-[10px] rounded-tl-[4px]"
                    : "rounded-[10px]"
                const isOwedToMe = debt.direction === "owed_to_me"
                const isSettled = debt.status === "settled" || debt.remainingAmount <= 0
                const paidAmount = Math.max(0, debt.originalAmount - debt.remainingAmount)
                const progressPct =
                  debt.originalAmount > 0
                    ? Math.min(100, Math.round((paidAmount / debt.originalAmount) * 100))
                    : 0

                const pillClass = isSettled
                  ? "bg-[var(--wa-search)] text-[var(--wa-muted)]"
                  : isOwedToMe
                    ? "bg-[var(--wa-green-text)]/15 text-[var(--wa-green-text)]"
                    : "bg-[var(--wa-red)]/15 text-[var(--wa-red)]"

                const pillText = isSettled
                  ? "Settled"
                  : isOwedToMe
                    ? "Owed to you"
                    : "You owe"

                return (
                  <div
                    key={debt.id}
                    onClick={onOpenDatabase}
                    role={onOpenDatabase ? "button" : undefined}
                    className={`${debtRadius} bg-[var(--wa-chrome)] border border-[var(--wa-divider)] px-3 py-2.5 space-y-1.5 ${
                      onOpenDatabase ? "cursor-pointer hover:border-[var(--wa-blue)]/50 transition-colors" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[14.5px] font-semibold text-[var(--wa-ink-strong)] leading-snug truncate">
                        {debt.person}
                      </p>
                      <span className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-semibold ${pillClass}`}>
                        {pillText}
                      </span>
                    </div>

                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        dir="ltr"
                        className={`text-[21px] font-bold tracking-[-0.02em] tabular-nums leading-tight ${
                          isSettled
                            ? "text-[var(--wa-muted)] line-through"
                            : isOwedToMe
                              ? "text-[var(--wa-green-text)]"
                              : "text-[var(--wa-red)]"
                        }`}
                      >
                        {formatMoney(
                          isSettled ? debt.originalAmount : debt.remainingAmount,
                          debt.currency
                        )}
                      </span>
                      {debt.occurredAt && (
                        <span dir="ltr" className="text-[11.5px] text-[var(--wa-muted)] tabular-nums">
                          {debt.occurredAt.slice(0, 10)}
                        </span>
                      )}
                    </div>

                    {paidAmount > 0 && !isSettled && (
                      <div className="space-y-1 pt-0.5">
                        <div className="h-1.5 rounded-full bg-[var(--wa-search)] overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              isOwedToMe ? "bg-[var(--wa-green-text)]" : "bg-[var(--wa-blue)]"
                            }`}
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                        <p dir="ltr" className="text-[11px] text-[var(--wa-muted)] tabular-nums">
                          Paid {formatMoney(paidAmount, debt.currency)} of{" "}
                          {formatMoney(debt.originalAmount, debt.currency)}
                        </p>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )
        }

        // kind === "receipt"
        const isMemory = card.tone === "memory"
        const isDelete = card.tone === "delete"
        const isTransfer = card.tone === "transfer" && card.fromLabel && card.toLabel

        const badgeClass = isDelete
          ? "bg-[var(--wa-red)] text-white"
          : isMemory
            ? "bg-[#5856d6] text-white"
            : card.tone === "create"
              ? "bg-[var(--wa-green-text)] text-white"
              : "bg-[var(--wa-blue)] text-white"

        return (
          <div
            key={`rcpt_${card.receiptId}_${idx}`}
            className={`${cardRadius} border px-3 py-2.5 space-y-1.5 ${
              isMemory
                ? "bg-[#5856d6]/[0.08] border-[#5856d6]/30"
                : isDelete
                  ? "bg-[var(--wa-red)]/[0.06] border-[var(--wa-red)]/30"
                  : "bg-[var(--wa-chrome)] border-[var(--wa-divider)]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <span
                  className={`inline-flex items-center gap-1 text-[10.5px] font-semibold px-2 py-0.5 rounded-[6px] ${badgeClass}`}
                >
                  {isMemory && <Brain className="w-3 h-3" />}
                  <span>{card.label}</span>
                </span>
                {card.badge && !isMemory && (
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-[6px] bg-[var(--wa-search)] text-[var(--wa-muted)] capitalize">
                    {card.badge}
                  </span>
                )}
                {card.date && (
                  <span dir="ltr" className="text-[11px] text-[var(--wa-muted)] tabular-nums">
                    {card.date}
                  </span>
                )}
                {card.undone && (
                  <span className="text-[11px] font-medium text-[var(--wa-muted)] inline-flex items-center gap-0.5">
                    <Check className="w-3 h-3" />
                    Reverted
                  </span>
                )}
              </div>

              {card.amountText && (
                <span
                  dir="ltr"
                  className={`text-[15.5px] font-bold tabular-nums shrink-0 ${
                    isDelete
                      ? "text-[var(--wa-red)]"
                      : card.amountPositive === true
                        ? "text-[var(--wa-green-text)]"
                        : card.amountPositive === false
                          ? "text-[var(--wa-ink-strong)]"
                          : "text-[var(--wa-ink-strong)]"
                  }`}
                >
                  {card.amountText}
                </span>
              )}
            </div>

            {isTransfer ? (
              <div className="flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--wa-ink)]">
                <span className="px-2 py-0.5 rounded-[6px] bg-[var(--wa-search)] truncate">
                  {card.fromLabel}
                </span>
                <ArrowRight className="w-3.5 h-3.5 text-[var(--wa-blue)] shrink-0" />
                <span className="px-2 py-0.5 rounded-[6px] bg-[var(--wa-search)] truncate">
                  {card.toLabel}
                </span>
              </div>
            ) : (
              <p className="text-[14px] font-medium text-[var(--wa-ink-strong)] leading-snug">
                {card.title}
              </p>
            )}

            <div className="flex items-end justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                {card.balanceBefore && card.balanceAfter && (
                  <div
                    dir="ltr"
                    className="flex items-center gap-1.5 text-[12px] text-[var(--wa-muted)] tabular-nums"
                  >
                    <span>{card.balanceBefore}</span>
                    <ArrowRight className="w-3 h-3 shrink-0" />
                    <span className="font-semibold text-[var(--wa-ink)]">
                      {card.balanceAfter}
                    </span>
                  </div>
                )}
                {card.subtitle && (
                  <p className="text-[12px] text-[var(--wa-muted)] leading-snug">
                    {card.subtitle}
                  </p>
                )}
              </div>

              {card.snapshotId && !card.undone && onUndo && (
                <button
                  type="button"
                  disabled={undoingId === card.receiptId}
                  onClick={() => void onUndo(card.snapshotId!, card.receiptId)}
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-[var(--wa-blue)]/40 bg-[var(--wa-blue)]/10 hover:bg-[var(--wa-blue)] hover:text-white text-[11.5px] font-medium text-[var(--wa-blue)] transition-colors cursor-pointer disabled:opacity-50"
                >
                  {undoingId === card.receiptId ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <RotateCcw className="w-3 h-3" />
                  )}
                  <span>Undo</span>
                </button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export default RichChatCards

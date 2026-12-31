import React from "react"
import { cn } from "@/lib/utils"

const STEPPED_BLUE_SHADES = ["#0040d0", "#2563eb", "#3b82f6", "#70aaff", "#c2dcff"]

export const TraceLogo: React.FC<{ className?: string; compact?: boolean }> = ({
  className,
  compact = false,
}) => {
  return (
    <div className={cn("inline-flex items-center gap-2.5 select-none", className)}>
      <svg
        width="26"
        height="26"
        viewBox="0 0 64 64"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect width="64" height="64" fill="#ffffff" />
        <rect x="2" y="2" width="60" height="60" stroke="#0f0f11" strokeWidth="4" />
        <rect x="12" y="13" width="40" height="8" fill="#0f0f11" />
        <rect x="28" y="21" width="8" height="30" fill="#0f0f11" />
        <rect x="40" y="27" width="12" height="4" fill="#0052ff" />
        <rect x="40" y="33" width="12" height="4" fill="#2563eb" />
        <rect x="40" y="39" width="12" height="4" fill="#3b82f6" />
        <rect x="40" y="45" width="12" height="6" fill="#70aaff" />
        <rect x="12" y="27" width="12" height="3" fill="#0052ff" />
        <rect x="12" y="34" width="8" height="3" fill="#d4d4d8" />
        <rect x="12" y="41" width="10" height="3" fill="#d4d4d8" />
        <rect x="12" y="48" width="12" height="3" fill="#d4d4d8" />
      </svg>

      <div className="flex flex-col leading-none">
        <div className="flex items-center gap-2">
          <span className="font-display font-black tracking-tight text-neutral-950 text-base sm:text-lg uppercase">
            TRACE
          </span>
          {!compact && (
            <span
              aria-hidden="true"
              className="hidden sm:grid grid-cols-5 w-10 h-2.5 overflow-hidden"
            >
              {STEPPED_BLUE_SHADES.map((shade, idx) => (
                <span key={idx} style={{ backgroundColor: shade }} className="block h-full w-full" />
              ))}
            </span>
          )}
        </div>
        {!compact && (
          <span className="font-departure text-[9px] uppercase tracking-[0.14em] text-neutral-500 mt-0.5">
            AI LEDGER
          </span>
        )}
      </div>
    </div>
  )
}

export default TraceLogo

import React from "react"
import { cn } from "@/lib/utils"

const GLYPH_DELAYS_8 = [
  "0ms",
  "110ms",
  "30ms",
  "190ms",
  "70ms",
  "270ms",
  "150ms",
  "350ms",
]

export interface GlyphButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "reversed" | "standard"
  children: React.ReactNode
}

export const GlyphButton: React.FC<GlyphButtonProps> = ({
  variant = "reversed",
  children,
  className,
  type = "button",
  ...props
}) => {
  return (
    <button
      type={type}
      className={cn(
        "glyph-cta group relative inline-flex items-center justify-center overflow-hidden rounded-none cursor-pointer select-none font-departure uppercase tracking-[0.05em] transition-colors",
        variant === "reversed" && "glyph-cta-reversed",
        variant === "standard" && "glyph-cta-standard",
        className
      )}
      {...props}
    >
      <svg
        aria-hidden="true"
        className="glyph-cta-fill"
        viewBox="0 0 800 100"
        preserveAspectRatio="none"
        shapeRendering="crispEdges"
      >
        {GLYPH_DELAYS_8.map((delay, i) => (
          <rect
            key={i}
            x={i * 100}
            y={0}
            width={100}
            height={100}
            className="glyph-cta-rect"
            style={{ "--glyph-delay": delay } as React.CSSProperties}
          />
        ))}
      </svg>
      <span className="glyph-cta-label">{children}</span>
    </button>
  )
}

export default GlyphButton

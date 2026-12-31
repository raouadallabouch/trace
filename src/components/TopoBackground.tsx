import React from "react"

/** Subtle organic topographic contour motif echoing raouad-allabouch */
export const TopoBackground: React.FC = () => (
  <svg
    aria-hidden="true"
    className="pointer-events-none select-none fixed inset-0 w-full h-full opacity-[0.18] z-0"
    viewBox="0 0 1440 900"
    fill="none"
    preserveAspectRatio="none"
  >
    <path
      d="M-60,210 C320,90 680,340 1060,180 C1240,105 1380,190 1500,150"
      stroke="#9ca3af"
      strokeWidth="1"
      strokeDasharray="5 5"
    />
    <path
      d="M-40,560 C380,710 820,410 1190,620 C1340,700 1420,590 1520,640"
      stroke="#cbd5e1"
      strokeWidth="1"
    />
    <path
      d="M-40,390 C440,260 880,540 1240,350 C1360,290 1440,360 1520,310"
      stroke="#0052ff"
      strokeWidth="1"
      strokeOpacity="0.25"
    />
  </svg>
)

export default TopoBackground

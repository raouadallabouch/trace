import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { registerSW } from "virtual:pwa-register"
import App from "./App"
import "./index.css"

registerSW({ immediate: true })

// Lock trackpad pinch-zoom (macOS Ctrl+wheel / Safari gestures), multi-touch pinch zoom, and keyboard zoom
if (typeof window !== "undefined") {
  window.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
      }
    },
    { passive: false }
  )

  const blockGesture = (e: Event) => {
    e.preventDefault()
  }
  document.addEventListener("gesturestart", blockGesture, { passive: false })
  document.addEventListener("gesturechange", blockGesture, { passive: false })
  document.addEventListener("gestureend", blockGesture, { passive: false })

  document.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length > 1) {
        e.preventDefault()
      }
    },
    { passive: false }
  )

  window.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && (e.key === "+" || e.key === "-" || e.key === "=" || e.key === "_" || e.key === "0")) {
      e.preventDefault()
    }
  })

  // iOS Safari / PWA Virtual Keyboard Visual Viewport Sync:
  // Keeps fixed header pinned to visual top and fixed chat composer glued flush above the keyboard
  // (never floating mid-screen with chat bubbles peeking underneath), while keeping zero transform when closed.
  const vv = window.visualViewport
  if (vv) {
    let baseViewportHeight = Math.max(window.innerHeight, vv.height)
    let rafId = 0

    const isEditableFocused = (): boolean => {
      const el = document.activeElement
      if (!el) return false
      const tag = el.tagName
      return tag === "TEXTAREA" || tag === "INPUT" || (el as HTMLElement).isContentEditable
    }

    const syncVisualViewport = () => {
      rafId = 0
      const root = document.documentElement

      if (window.innerWidth >= 768) {
        root.classList.remove("ios-kb-open")
        root.style.removeProperty("--ios-vv-top")
        root.style.removeProperty("--ios-vv-bottom")
        root.style.removeProperty("--ios-kb-height")
        return
      }

      const editable = isEditableFocused()
      if (!editable && vv.height >= baseViewportHeight - 20) {
        baseViewportHeight = Math.max(window.innerHeight, vv.height)
      }

      const heightDiff = Math.max(window.innerHeight - vv.height, baseViewportHeight - vv.height)
      const kbOpen = editable && (heightDiff > 80 || vv.offsetTop > 4)

      if (kbOpen) {
        const vvTop = Math.max(0, Math.round(vv.offsetTop))
        const vvBottom = Math.max(120, Math.round(vv.offsetTop + vv.height))
        const kbHeight = Math.max(0, Math.round(heightDiff))
        root.style.setProperty("--ios-vv-top", `${vvTop}px`)
        root.style.setProperty("--ios-vv-bottom", `${vvBottom}px`)
        root.style.setProperty("--ios-kb-height", `${kbHeight}px`)
        root.classList.add("ios-kb-open")
      } else {
        root.classList.remove("ios-kb-open")
        root.style.removeProperty("--ios-vv-top")
        root.style.removeProperty("--ios-vv-bottom")
        root.style.removeProperty("--ios-kb-height")
      }
    }

    const scheduleSync = () => {
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(syncVisualViewport)
    }

    vv.addEventListener("resize", scheduleSync)
    vv.addEventListener("scroll", scheduleSync)
    window.addEventListener("scroll", scheduleSync, { passive: true })
    window.addEventListener("orientationchange", () => {
      baseViewportHeight = window.innerHeight
      scheduleSync()
    })
    document.addEventListener("focusin", () => {
      scheduleSync()
      window.setTimeout(scheduleSync, 120)
      window.setTimeout(scheduleSync, 320)
    })
    document.addEventListener("focusout", () => {
      window.setTimeout(scheduleSync, 80)
      window.setTimeout(scheduleSync, 260)
    })
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
)

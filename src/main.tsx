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
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
)

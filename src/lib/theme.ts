import type { ThemeMode } from "@/types"

export const LIGHT_SOLID_CHROME_BG = "#f4f2fa"
export const DARK_SOLID_CHROME_BG = "#0b141a"

export function resolveEffectiveDark(mode: ThemeMode): boolean {
  if (mode === "dark") return true
  if (mode === "light") return false
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches
  }
  return false
}

/**
 * Applies Light/Dark theme class and strictly syncs html/body background +
 * meta[name="theme-color"] so iOS 26+ standalone PWA keeps a solid no-blur Dynamic Island bar.
 */
export function applyThemeMode(mode: ThemeMode): boolean {
  const isDark = resolveEffectiveDark(mode)
  if (typeof document === "undefined") return isDark

  const solidBg = isDark ? DARK_SOLID_CHROME_BG : LIGHT_SOLID_CHROME_BG
  document.documentElement.classList.toggle("dark", isDark)
  document.documentElement.style.backgroundColor = solidBg
  document.documentElement.style.colorScheme = isDark ? "dark" : "light"
  if (document.body) {
    document.body.style.backgroundColor = solidBg
  }
  const meta = document.getElementById("metaThemeColor")
  if (meta) {
    meta.setAttribute("content", solidBg)
  }
  return isDark
}

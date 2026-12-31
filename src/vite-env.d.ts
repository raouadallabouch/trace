/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

declare module "sql.js/dist/sql-wasm-browser.js" {
  import type initSqlJs from "sql.js"
  const initBrowserSqlJs: typeof initSqlJs
  export default initBrowserSqlJs
}

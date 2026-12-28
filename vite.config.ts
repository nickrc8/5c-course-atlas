import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";

// Which origins the built page may load from. GitHub Pages cannot send headers, so it goes in a
// meta tag (which also means no frame-ancestors). Build only: the dev server needs inline scripts.
// A Supabase custom domain would need adding to connect-src.
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self' https://*.supabase.co",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const csp: Plugin = {
  name: "atlas-csp",
  apply: "build",
  transformIndexHtml: () => [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CSP }, injectTo: "head-prepend" }],
};

// base "./" keeps asset and data URLs relative, so the site works at
// https://<user>.github.io/<repo>/ without knowing the repo name.
export default defineConfig({
  base: "./",
  plugins: [react(), csp],
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});

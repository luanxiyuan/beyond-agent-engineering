// Runs the renderer alone in a normal browser, against the in-memory mock Api (no Electron).
// Usage: npm run dev:web   then open the printed URL. Add ?fast to speed up the simulated run,
// ?empty to start without projects, ?missing to see a project whose repo folder is gone.
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/** The Electron page ships a strict CSP. The dev server injects inline scripts for hot reload, so drop it there. */
const relaxCspInDev = (): Plugin => ({
  name: 'relax-csp-in-dev',
  apply: 'serve',
  transformIndexHtml: (html) => html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/i, '')
})

export default defineConfig({
  root: resolve('src/renderer'),
  plugins: [react(), relaxCspInDev()],
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@': resolve('src/renderer/src')
    }
  },
  server: { port: 5199, strictPort: false, host: '127.0.0.1' },
  build: { outDir: resolve('out/web'), emptyOutDir: true }
})

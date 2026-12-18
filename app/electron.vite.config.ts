import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

const alias = {
  '@shared': resolve('src/shared'),
  '@engine': resolve('src/engine')
}

// The strict CSP in index.html blocks the inline React Fast Refresh script, so it is removed for the dev server only.
const devNoCsp = {
  name: 'dev-no-csp',
  apply: 'serve' as const,
  transformIndexHtml: (html: string) => html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@anthropic-ai/claude-agent-sdk', '@agentclientprotocol/sdk', 'yaml', 'fflate'] })],
    resolve: { alias },
    build: { rollupOptions: { input: { index: resolve('src/main/index.ts') } } }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias },
    build: { rollupOptions: { input: { index: resolve('src/preload/index.ts') } } }
  },
  renderer: {
    plugins: [react(), devNoCsp],
    resolve: { alias: { '@shared': resolve('src/shared'), '@': resolve('src/renderer/src') } }
  }
})

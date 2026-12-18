import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// Runs against the real agent CLIs installed on this machine. Costs a few cheap model calls.
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@engine': resolve('src/engine') } },
  test: { include: ['tests/real/**/*.real.ts'], testTimeout: 600000, hookTimeout: 60000, environment: 'node', fileParallelism: false }
})

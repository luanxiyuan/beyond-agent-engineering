import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@engine': resolve('src/engine') } },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 20000, environment: 'node' }
})

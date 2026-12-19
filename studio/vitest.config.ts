import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  define: {
    __AIDEVLIB_ENABLE_PROTOTYPE_EXTENSION__: JSON.stringify(true)
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/renderer/src'),
      '@shared': resolve(__dirname, 'src/shared'),
      '@studio-prototype-extension': resolve(
        __dirname,
        'src/renderer/src/extensions/prototype-extension.ts'
      ),
      '@studio-prototype-main-extension': resolve(
        __dirname,
        'src/main/extensions/prototype-main-extension.ts'
      )
    }
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx']
  }
})

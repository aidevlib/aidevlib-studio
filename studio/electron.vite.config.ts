import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolvePrototypeAgentDir } from './scripts/resolve-prototype-agent.mjs'

const studioRoot = resolve('.')
const studioPkg = JSON.parse(readFileSync(join(studioRoot, 'package.json'), 'utf8')) as {
  version?: string
}
const appVersion = studioPkg.version ?? '0.1.0'
const prototypeAgentDir = resolvePrototypeAgentDir(studioRoot)
const enablePrototypeExtension = prototypeAgentDir !== null

const sharedDefine = {
  __AIDEVLIB_ENABLE_PROTOTYPE_EXTENSION__: JSON.stringify(enablePrototypeExtension),
  __AIDEVLIB_APP_VERSION__: JSON.stringify(appVersion)
}

const prototypeMainAliases: Record<string, string> = enablePrototypeExtension
  ? {
      '@aidevlib/prototype-agent/main': join(prototypeAgentDir, 'dist/main.js'),
      '@studio-prototype-main-extension': resolve('src/main/extensions/prototype-main-extension.ts')
    }
  : {
      '@studio-prototype-main-extension': resolve(
        'src/main/extensions/prototype-main-extension.noop.ts'
      )
    }

const prototypeRendererAliases: Record<string, string> = enablePrototypeExtension
  ? {
      '@aidevlib/prototype-agent/renderer.css': join(prototypeAgentDir, 'dist/renderer.css'),
      '@aidevlib/prototype-agent/renderer': join(prototypeAgentDir, 'dist/renderer.js'),
      '@studio-prototype-extension': resolve('src/renderer/src/extensions/prototype-extension.ts')
    }
  : {
      '@studio-prototype-extension': resolve(
        'src/renderer/src/extensions/prototype-extension.noop.ts'
      )
    }

export default defineConfig({
  main: {
    define: sharedDefine,
    resolve: {
      alias: prototypeMainAliases
    },
    plugins: [
      externalizeDepsPlugin({
        exclude: [
          '@aidevlib/agent-chat-engine',
          '@aidevlib/runtime-context',
          '@aidevlib/terminal-client',
          '@aidevlib/process-host'
        ]
      })
    ],
    build: {
      rollupOptions: {
        external: ['node:sqlite', '@anthropic-ai/claude-agent-sdk']
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
  renderer: {
    define: sharedDefine,
    server: {
      fs: {
        allow: prototypeAgentDir ? [studioRoot, prototypeAgentDir] : [studioRoot]
      }
    },
    resolve: {
      dedupe: ['react', 'react-dom', 'zustand'],
      alias: {
        '@': resolve('src/renderer/src'),
        '@shared': resolve('src/shared'),
        ...prototypeRendererAliases
      }
    },
    plugins: [react(), tailwindcss()]
  }
})

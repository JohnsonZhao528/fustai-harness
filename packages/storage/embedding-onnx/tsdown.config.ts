import { defineConfig } from 'tsdown'
import { pruneRuntime } from './scripts/prune-runtime.ts'

export default defineConfig({
  entry: ['lib/types/index.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
  hooks: {
    'build:done': () => {
      for (const line of pruneRuntime()) console.log(line)
    },
  },
})

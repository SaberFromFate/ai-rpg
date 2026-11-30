import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const root = import.meta.dirname

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@airpg/ui': path.resolve(root, '../../packages/ui/src'),
      '@airpg/core': path.resolve(root, '../../packages/core/src'),
    },
  },
  // Tauri expects a fixed port and surfaces the Rust build errors itself.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: '127.0.0.1',
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  build: {
    target: 'chrome110',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
  },
})

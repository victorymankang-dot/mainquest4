import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: '/mainquest4/',
  plugins: [react()],
  // onnxruntime-web loads its .wasm files relative to its own module URL; keep it out of pre-bundling.
  optimizeDeps: { exclude: ['onnxruntime-web'] },
})

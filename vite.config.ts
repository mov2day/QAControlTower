import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // strictPort: if 5173 is taken, fail loudly. A silent hop to another port is an origin the API refuses.
  server: { port: 5173, strictPort: true, proxy: { '/api': 'http://localhost:8787' } },
})

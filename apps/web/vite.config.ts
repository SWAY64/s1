import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The web app talks to the API through /api on the same origin (no CORS needed).
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:4000', changeOrigin: false } },
  },
});

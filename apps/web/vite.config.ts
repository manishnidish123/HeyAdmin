import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // Proxy API calls so the browser stays same-origin in development (cookies, CSRF).
    proxy: { '/api': 'http://localhost:3003' },
  },
});

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // Lets an ngrok tunnel forward to this dev server (needed to test the HubSpot OAuth redirect).
    allowedHosts: ['.ngrok-free.dev', '.ngrok-free.app'],
    // Proxy API calls so the browser stays same-origin in development (cookies, CSRF).
    proxy: { '/api': { target: 'http://localhost:3003', xfwd: true } },
  },
});

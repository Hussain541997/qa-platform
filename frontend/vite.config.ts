import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { env } from 'node:process';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': env.API_PROXY_TARGET ?? 'http://localhost:4000'
    }
  }
});

import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the SPA calls the API through this proxy, so requests are
// same-origin: session cookies work and no CORS configuration is needed.
// `changeOrigin: false` keeps the browser's Host header, which the API compares
// with `Origin` to refuse cross-site requests.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Same alias as jsconfig.json, which editors and the shadcn CLI read.
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  // Imported on demand. Found only then, it would make the dev server reload the page.
  optimizeDeps: { include: ['jsqr', '@stripe/react-stripe-js', '@stripe/stripe-js/pure'] },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:3000', changeOrigin: false },
    },
  },
});

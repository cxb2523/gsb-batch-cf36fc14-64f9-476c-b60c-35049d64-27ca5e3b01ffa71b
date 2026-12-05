import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string
}

const BRIDGE_DEV_PROXY = {
  '/ws': {
    target: 'ws://127.0.0.1:8765',
    ws: true,
  },
  '/api': {
    target: 'http://127.0.0.1:8765',
  },
}

// https://vite.dev/config/
export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  server: {
    proxy: BRIDGE_DEV_PROXY,
  },
  preview: {
    proxy: BRIDGE_DEV_PROXY,
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'apple-touch-icon.png', 'logo.svg'],
      workbox: {
        globIgnores: ['**/firmware/**'],
        navigateFallbackDenylist: [/^\/api\//, /^\/ws(?:\/|$|\?)/, /^\/firmware\//],
      },
      manifest: {
        name: 'OpenSerial Studio',
        short_name: 'OpenSerial',
        description: 'Universal Hardware Dashboard using Web Serial & Homelab Bridge',
        theme_color: '#09090b',
        background_color: '#09090b',
        display: 'standalone',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
    }),
  ],
})

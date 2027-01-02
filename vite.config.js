import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const buildId = `${Date.now().toString(36)}`
const builtAt = new Date().toISOString()

function emitVersionJsonPlugin() {
  return {
    name: 'emit-version-json',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ buildId, builtAt }),
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), emitVersionJsonPlugin()],
  define: {
    __APP_BUILD_ID__: JSON.stringify(buildId),
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, '/')
          if (!norm.includes('/node_modules/')) return undefined
          if (norm.includes('/node_modules/react/') || norm.includes('/node_modules/react-dom/') || norm.includes('/node_modules/scheduler/')) {
            return 'vendor-react'
          }
          if ((norm.includes('/firebase/') || norm.includes('/@firebase/')) && !norm.includes('storage')) {
            return 'vendor-firebase'
          }
          if (norm.includes('/echarts/') || norm.includes('/zrender/')) {
            return 'vendor-echarts'
          }
          if (norm.includes('/leaflet/')) {
            return 'vendor-leaflet'
          }
          return undefined
        },
      },
    },
    chunkSizeWarningLimit: 1000,
  },
})

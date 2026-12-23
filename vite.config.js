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
          if (!id.includes('node_modules')) return undefined
          if (id.includes('/react/') || id.includes('\\react\\') || id.includes('react-dom') || id.includes('scheduler')) {
            return 'vendor-react'
          }
          if (id.includes('firebase') || id.includes('@firebase')) {
            return 'vendor-firebase'
          }
          if (id.includes('leaflet')) {
            return 'vendor-leaflet'
          }
          if (id.includes('lucide-react')) {
            return 'vendor-ui'
          }
          return undefined
        },
      },
    },
    chunkSizeWarningLimit: 1000,
  },
})

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import { triggerSafeReload } from './lib/lazyWithRetry.js'
import { initPwa } from './lib/pwa.js'

window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault()
  triggerSafeReload()
})

initPwa()

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary fallbackLabel="Andes Manager">
      <App />
    </ErrorBoundary>
  </StrictMode>,
)

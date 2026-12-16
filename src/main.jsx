import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { triggerSafeReload } from './lib/lazyWithRetry.js'

window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault()
  triggerSafeReload()
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

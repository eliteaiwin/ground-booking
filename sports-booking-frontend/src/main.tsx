import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import '@fontsource/inter/700.css'
import '@fontsource/space-grotesk/600.css'
import '@fontsource/space-grotesk/700.css'
import './index.css'
import App from './App.tsx'
import { initColorMode } from './lib/colorMode'

initColorMode()

// After a deploy, a page loaded earlier may ask for script files that no longer exist: reload once to get the new ones.
window.addEventListener('vite:preloadError', () => {
  if (sessionStorage.getItem('reloaded_after_deploy')) return
  sessionStorage.setItem('reloaded_after_deploy', '1')
  window.location.reload()
})

// Shrink the page header once the page is scrolled; the gap between on/off stops it flickering as the header resizes.
let compact = false
const onScroll = () => {
  const y = window.scrollY
  const next = compact ? y > 8 : y > 120
  if (next !== compact) {
    compact = next
    document.documentElement.classList.toggle('compact', compact)
  }
}
window.addEventListener('scroll', onScroll, { passive: true })

// Ask the iPhone app for the real notch/status-bar height (it sets --safe-area-inset-* on <html>):
// on load, a little later, and every time the app comes back to the foreground.
type SafeAreaBridge = { webkit?: { messageHandlers?: { safeArea?: { postMessage: (m: string) => void } } } }
const askSafeArea = () => (window as unknown as SafeAreaBridge).webkit?.messageHandlers?.safeArea?.postMessage('get')
askSafeArea()
;[500, 2000, 5000].forEach(ms => setTimeout(askSafeArea, ms))
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') askSafeArea() })
window.addEventListener('pageshow', askSafeArea)
document.addEventListener('resume', askSafeArea)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

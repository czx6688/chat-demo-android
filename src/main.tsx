import { createRoot } from 'react-dom/client'
import { loadApiKey } from './services/settings.js'
import { App } from './app/App.js'
import { setupTheme } from './app/theme.js'
import { ensureKatex } from './services/markdown/katex.js'
import './app/theme.css'
import './app/global.css'
import './app/skin.css'
import './app/glass.css'

ensureKatex()
setupTheme()

const root = createRoot(document.getElementById('root') as HTMLElement)
void loadApiKey().then(
  () => root.render(<App />),
  () =>
    root.render(
      <main role="alert">
        {navigator.language.startsWith('zh')
          ? '无法读取安全存储。请解锁手机并重启应用。'
          : 'Secure storage is unavailable. Unlock your device and reopen the app.'}
      </main>
    )
)

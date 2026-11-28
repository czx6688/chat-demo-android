import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { isAndroid } from './privateDevice.js'

/** 系统深浅色；Android 上以原生 uiMode 为准，Web 上回退到 prefers-color-scheme */
export type OsTheme = 'light' | 'dark'

/** 原生 SystemTheme 插件：读取 Android uiMode，并在系统深浅色切换时推送 themeChange */
interface SystemThemePlugin {
  getTheme(): Promise<{ dark: boolean }>
  addListener(
    eventName: 'themeChange',
    listener: (result: { dark?: boolean }) => void
  ): Promise<PluginListenerHandle>
}

const systemTheme = registerPlugin<SystemThemePlugin>('SystemTheme')

type ThemeListener = (theme: OsTheme) => void

const listeners = new Set<ThemeListener>()

const query =
  typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null

const readQueryTheme = (): OsTheme => (query?.matches === true ? 'dark' : 'light')

// 首帧用 matchMedia 作为初值，Android 启动后再由原生 getTheme() 异步校正。
let current: OsTheme = readQueryTheme()

const update = (theme: OsTheme) => {
  if (theme === current) {
    return
  }
  current = theme
  listeners.forEach((listener) => listener(theme))
}

const applyNativeTheme = (result: { dark?: boolean } | undefined) => {
  if (typeof result?.dark !== 'boolean') {
    return
  }
  update(result.dark ? 'dark' : 'light')
}

/** 主动向原生要一次当前深浅色，兜底丢失的 themeChange 事件 */
const refreshFromNative = () => {
  void systemTheme
    .getTheme()
    .then(applyNativeTheme)
    .catch(() => {
      // 插件不可用时保留 matchMedia 的值
    })
}

const watchVisibilityChange = () => {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshFromNative()
    }
  })
}

let started = false

/** 注册系统主题来源；Web 只用 matchMedia，Android 额外监听原生事件，失败时静默回退 */
const start = () => {
  if (started) {
    return
  }
  started = true
  query?.addEventListener('change', () => update(readQueryTheme()))
  if (!isAndroid) {
    return
  }
  try {
    void systemTheme.addListener('themeChange', applyNativeTheme).catch(() => {})
    refreshFromNative()
    watchVisibilityChange()
  } catch {
    // 原生插件不可用时继续使用 matchMedia
  }
}

/** 当前系统深浅色（同步读取最近一次已知值） */
export const getOsTheme = (): OsTheme => current

/** 订阅系统深浅色变化，返回取消订阅函数 */
export const subscribeOsTheme = (listener: ThemeListener): (() => void) => {
  start()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

import { SystemBars, SystemBarsStyle } from '@capacitor/core'
import { isAndroid, privateDevice } from '../services/privateDevice.js'
import { useSyncExternalStore } from 'react'
import { useSettings, type SkinId, type ThemePreference } from '../services/settings.js'
import { getOsTheme, subscribeOsTheme } from '../services/systemTheme.js'

export type Theme = 'light' | 'dark'

const resolveTheme = (preference: ThemePreference, osTheme: Theme): Theme =>
  preference === 'system' ? osTheme : preference

/** 当前实际生效的深浅色：手动选择优先，「跟随系统」时取系统设置 */
export const useTheme = (): Theme => {
  const preference = useSettings((state) => state.themePreference)
  const osTheme = useSyncExternalStore(subscribeOsTheme, getOsTheme)
  return resolveTheme(preference, osTheme)
}

/** 把浏览器返回的 rgb()/rgba() 颜色转成 Android Color.parseColor 支持的 #RRGGBB */
const toHexColor = (value: string): string | null => {
  const rgb = value.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i)
  if (rgb) {
    const hex = rgb
      .slice(1, 4)
      .map((part) =>
        Math.max(0, Math.min(255, Number(part)))
          .toString(16)
          .padStart(2, '0')
      )
      .join('')
    return `#${hex}`
  }
  const trimmed = value.trim()
  if (/^#[0-9a-f]{6,8}$/i.test(trimmed)) {
    return trimmed
  }
  return null
}

let appliedNativeBackground: string | null = null

/**
 * 把页面实际背景色同步给原生窗口/状态栏。
 * Capacitor SystemBars 每次设置图标样式时会把 DecorView 底色重置成主题的
 * windowBackground（深色 #151517），和皮肤的背景色不一致，顶部就会出现灰色条。
 */
const syncNativeBackground = (force = false) => {
  if (!isAndroid) {
    return
  }
  const background = toHexColor(getComputedStyle(document.body).backgroundColor)
  if (!background || (!force && background === appliedNativeBackground)) {
    return
  }
  appliedNativeBackground = background
  void privateDevice.setBackgroundColor({ color: background }).catch(() => {})
}

const syncPageBackground = () => {
  const backgroundColor = getComputedStyle(document.body).backgroundColor
  document.documentElement.style.backgroundColor = backgroundColor
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', backgroundColor)
  syncNativeBackground()
}

/** 同步系统栏图标明暗；失败时保持系统默认样式 */
const syncSystemBars = (theme: Theme) => {
  if (!isAndroid) {
    return
  }
  try {
    void SystemBars.setStyle({
      style: theme === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
    })
      .then(() => syncNativeBackground(true))
      .catch(() => syncNativeBackground(true))
  } catch {
    // 原生 SystemBars 不可用时忽略
    syncNativeBackground(true)
  }
}

/** 同步页面主题、根画布背景、系统栏样式和支持 theme-color 的浏览器栏。 */
const applyTheme = (theme: Theme) => {
  const body = document.body
  // 主题切换帧禁用过渡，使页面颜色同步更新
  body.classList.add('change-theme')
  body.classList.toggle('dark', theme === 'dark')
  body.classList.toggle('light', theme === 'light')
  if (theme === 'dark') {
    body.setAttribute('data-ds-dark-theme', 'dark')
  } else {
    body.removeAttribute('data-ds-dark-theme')
  }
  document.documentElement.style.colorScheme = theme
  // 首次背景色同步在样式表加载完成后执行，适配 WebKit 的 defer 脚本执行顺序。
  if (document.readyState === 'complete') {
    syncPageBackground()
  }
  syncSystemBars(theme)
  setTimeout(() => {
    body.classList.remove('change-theme')
  }, 0)
}

let appliedTheme: Theme | null = null

const syncTheme = () => {
  const theme = resolveTheme(useSettings.getState().themePreference, getOsTheme())
  if (theme === appliedTheme) {
    return
  }
  appliedTheme = theme
  applyTheme(theme)
}

let appliedSkin: SkinId | null = null

/** 皮肤只改变颜色变量，切换后同步根画布背景与 theme-color */
const syncSkin = () => {
  const skin = useSettings.getState().skin
  if (skin === appliedSkin) {
    return
  }
  appliedSkin = skin
  document.body.setAttribute('data-ds-skin', skin)
  if (document.readyState === 'complete') {
    syncPageBackground()
  }
}

/** 首屏渲染前同步应用一次，之后随主题/皮肤设置与系统深浅色变化更新 */
export const setupTheme = () => {
  const opaque = window.matchMedia(
    '(prefers-reduced-transparency: reduce), (forced-colors: active)'
  )
  const syncGlass = () => {
    document.body.toggleAttribute(
      'data-ds-glass',
      useSettings.getState().liquidGlass && !opaque.matches
    )
  }
  opaque.addEventListener('change', syncGlass)
  syncGlass()
  syncSkin()
  syncTheme()
  if (document.readyState !== 'complete') {
    window.addEventListener('load', syncPageBackground, { once: true })
  }
  // 系统深浅色（含 Android 原生的异步校正）与主题、皮肤设置变化都会重新同步
  subscribeOsTheme(syncTheme)
  useSettings.subscribe((state, previous) => {
    if (state.liquidGlass !== previous.liquidGlass) {
      syncGlass()
    }
    syncTheme()
    syncSkin()
  })
}

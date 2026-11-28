import { isAndroid } from '../privateDevice.js'
import { getRegionName, provinces, type UserLocation } from '../location.js'
import type { Locale } from '../settings.js'
import { localClock } from './deviceContext.js'

const locationName = (location: UserLocation | null, locale: Locale): string => {
  if (!location) {
    return ''
  }
  if (location.region === 'CN' && locale === 'zh-CN') {
    const province = provinces.find((item) => item.code === location.province)
    const city = province?.cities.find((item) => item.code === location.city)
    return city?.name ?? province?.name ?? getRegionName('CN', locale)
  }
  return getRegionName(location.region, locale)
}

/** Keep DeepSeek's five fields and put the exact clock in the free-text location segment. */
export const createLatestReminder = (
  { locale, location }: { locale: Locale; location: UserLocation | null },
  now = new Date(),
  deviceLocation?: string,
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone
): string => {
  const clock = localClock(now, zone)
  if (!clock) {
    throw new Error('Device local time or time zone unavailable')
  }
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: zone }).format(now)
  const context = [
    deviceLocation ?? locationName(location, locale),
    locale === 'zh-CN'
      ? '设备本地时间 ' + clock.local_time + '（' + clock.time_zone + '）'
      : 'Device local time ' + clock.local_time + ' (' + clock.time_zone + ')',
  ].filter(Boolean)
  return [
    clock.local_time.slice(0, 10),
    weekday,
    context.join(', '),
    isAndroid ? 'App' : 'Web',
    locale === 'zh-CN' ? '中文' : 'English',
  ].join(',')
}

import { registerPlugin } from '@capacitor/core'
import { isAndroid } from '../privateDevice.js'
import { useSettings } from '../settings.js'

export type CityPermission = 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale'
type City = { country: string; city: string; observed: number }
export const cityLocation = registerPlugin<{
  checkPermissions(): Promise<{ city: CityPermission }>
  requestPermissions(options: { permissions: string[] }): Promise<{ city: CityPermission }>
  lookup(): Promise<Partial<City>>
  forget(): Promise<void>
}>('CityLocation')

export function localClock(
  now = new Date(),
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone
) {
  try {
    if (!zone || !Number.isFinite(now.getTime())) {
      return undefined
    }
    const fields = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now)
    const get = (key: Intl.DateTimeFormatPartTypes) =>
      fields.find((part) => part.type === key)?.value
    return {
      local_time:
        get('year') +
        '-' +
        get('month') +
        '-' +
        get('day') +
        ' ' +
        get('hour') +
        ':' +
        get('minute'),
      time_zone: zone,
    }
  } catch {
    return undefined
  }
}

async function lookupContext(ready: Promise<unknown>) {
  const settings = useSettings.getState()
  let location: { country: string; city: string; city_updated_at: string } | undefined
  if (
    isAndroid &&
    settings.autoCity &&
    (await cityLocation.checkPermissions().catch(() => null))?.city === 'granted'
  ) {
    const value = await cityLocation.lookup().catch((): Partial<City> => ({}))
    // 查询可与附件准备并行，时效、用户偏好和系统授权仍在即将发送时复查。
    await ready
    const age = Date.now() - Number(value.observed)
    if (
      value.city &&
      value.country &&
      age >= 0 &&
      age < 21600000 &&
      useSettings.getState().autoCity &&
      (await cityLocation.checkPermissions().catch(() => null))?.city === 'granted'
    ) {
      location = {
        country: value.country,
        city: value.city,
        city_updated_at: new Date(Number(value.observed)).toISOString(),
      }
    }
  }
  return { location }
}

/** 附件准备期间并行查询。可选的城市信息不能长时间挡住消息请求。 */
export async function readDeviceContext(ready: Promise<unknown>) {
  if (!isAndroid || !useSettings.getState().autoCity) {
    return { location: undefined }
  }
  const lookup = lookupContext(ready).catch(() => ({ location: undefined }))
  await ready
  let timer: ReturnType<typeof setTimeout> | undefined
  const fallback = new Promise<{ location: undefined }>((resolve) => {
    timer = setTimeout(() => resolve({ location: undefined }), 400)
  })
  try {
    return await Promise.race([lookup, fallback])
  } finally {
    clearTimeout(timer)
  }
}

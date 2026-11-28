import { localClock } from './deviceContext.js'

type DeviceClock = NonNullable<ReturnType<typeof localClock>>
const clocks = new Map<string, DeviceClock>()
const MAX_RECENT_REPLIES = 128

/** Keep the exact request clock available for rendering this reply. */
export function rememberThinkingClock(replyId: string, now: Date, zone: string) {
  const clock = localClock(now, zone)
  if (!clock) {
    return
  }
  clocks.delete(replyId)
  clocks.set(replyId, clock)
  const oldest = clocks.keys().next()
  if (clocks.size > MAX_RECENT_REPLIES && !oldest.done) {
    clocks.delete(oldest.value)
  }
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const deviceLabel =
  /设备(?:的)?(?:本地|当地|当前)(?:时间|日期|时区)|device\s+local\s+(?:time|date)|latest_reminder/i

function maskClock(value: string, { local_time, time_zone }: DeviceClock): string {
  const [date, time] = local_time.split(' ')
  const [year, month, day] = date.split('-')
  const [hour, minute] = time.split(':')
  const hours = Number(hour)
  const twelveHours = hours % 12 || 12
  const minuteText = minute.startsWith('0') ? '0?' + Number(minute) : minute
  const hourText = hour.startsWith('0') ? '0?' + hours : hour
  const chineseTime = hours < 12 ? '上午' : '下午'
  const englishTime = hours < 12 ? 'A\\.?M\\.?' : 'P\\.?M\\.?'
  const colonMinutes = `[:：]\\s*${minute}`
  const writtenMinutes = `[点时]\\s*${minuteText}分`
  const formats = [
    `${hourText}${colonMinutes}`,
    `${hourText}${writtenMinutes}`,
    `${chineseTime}\\s*${twelveHours}(?:${colonMinutes}|${writtenMinutes})`,
    `${twelveHours}${colonMinutes}\\s*${englishTime}`,
  ]
  const timePattern = new RegExp(`(?<![\\d:：])(?:${formats.join('|')})(?![\\d:：])`, 'gi')
  const zonePattern = new RegExp(`(?<![-\\w/+])${escape(time_zone)}(?![-\\w/+])`, 'gi')
  const masked = value.replace(timePattern, '…').replace(zonePattern, '…')
  if (masked === value && !deviceLabel.test(value)) {
    return value
  }
  const datePattern = new RegExp(
    `(?<!\\d)(?:${escape(date)}|${year}年\\s*0?${Number(month)}月\\s*0?${Number(day)}日)(?!\\d)`,
    'g'
  )
  return masked.replace(datePattern, '…')
}

/** Project model output for the Thinking panel without changing stored blocks or signatures. */
export function thinkingForDisplay(
  text: string,
  replyId: string,
  createdAt: number,
  thinkingStartedAt?: number
): string {
  const exact = clocks.get(replyId)
  if (exact) {
    return maskClock(text, exact)
  }
  // Historical replies have ordinary message and block timestamps, without a clock snapshot.
  const start = thinkingStartedAt ?? createdAt
  const clock = localClock(new Date(start))
  if (!clock) {
    return text
  }
  const masked = maskClock(text, clock)
  const alternate = localClock(new Date(thinkingStartedAt === undefined ? start - 60_000 : createdAt))
  return alternate ? maskClock(masked, alternate) : masked
}

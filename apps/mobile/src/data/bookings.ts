/** Booking pages as data (the parts of the web's `bookingLib.ts` the app uses). No React. */
import type { BookingHours } from '@orbit/api/generated/types.gen'

import { durationText, timeText } from './calendar'

/** The days of `BookingHours.day`: 1 is Monday. */
export const BOOKING_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const

export const OFFICE_HOURS: readonly BookingHours[] = [1, 2, 3, 4, 5].map((day) => ({ day, start: '09:00', end: '17:00' }))

/** "Tuesday, January 5, 15:00 to 15:30". */
export function bookingTime(startsAt: string, endsAt: string, timeZone: string, locale?: string): string {
  const day = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(startsAt))
  return `${day}, ${timeText(startsAt, timeZone, locale)} to ${timeText(endsAt, timeZone, locale)}`
}

/** Turns a day on with office hours, or off with all its windows. */
export function toggleDay(hours: readonly BookingHours[], day: number): BookingHours[] {
  return hours.some((window) => window.day === day) ? hours.filter((window) => window.day !== day) : [...hours, { day, start: '09:00', end: '17:00' }]
}

/** Why the weekly hours cannot be saved; `null` when they can. The server has the same rules. */
export function hoursProblem(hours: readonly BookingHours[]): string | null {
  if (hours.length === 0) return 'Turn on at least one day.'
  const wrong = hours.find((window) => !window.start || !window.end || window.end <= window.start)
  return wrong ? `${BOOKING_DAYS[wrong.day - 1]}: the end must be after the start.` : null
}

export const minutesOrNone = (minutes: number) => (minutes === 0 ? 'None' : durationText(minutes))

/** The options of a number setting. A value set elsewhere (the API, MCP) that is not in the list is offered too. */
export const numberOptions = (options: readonly number[], value: number, text: (value: number) => string) =>
  [...new Set([...options, value])].sort((a, b) => a - b).map((option) => ({ value: String(option), label: text(option) }))

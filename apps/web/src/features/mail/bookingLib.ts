// Booking pages: the pure parts (free times by day, the weekly hours, the links in the composer's snippet menu).
import type { BookingHours, BookingPage, MailSnippet } from '@orbit/api/generated/types.gen'

/** The days of `BookingHours.day`: 1 is Monday. */
export const BOOKING_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const

/** `2027-01-05` of a day a calendar picked (a `Date` at local midnight). */
export const calendarDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

/** The `Date` a calendar shows for `2027-01-05`. */
export function dayDate(day: string): Date {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year, month - 1, date)
}

/** The free times of each day in `timeZone`, by `2027-01-05`; the days and their times in order. */
export function slotsByDay(slots: readonly string[], timeZone: string): Map<string, string[]> {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const days = new Map<string, string[]>()
  for (const slot of slots) {
    const [{ value: month }, , { value: date }, , { value: year }] = parts.formatToParts(new Date(slot))
    const day = `${year}-${month}-${date}`
    const times = days.get(day)
    if (times) times.push(slot)
    else days.set(day, [slot])
  }
  return days
}

/** "15:00" or "3:00 PM", as the reader's language writes it. */
export const slotTime = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(iso))

/** "Tuesday, January 5, 15:00 to 15:30". */
export function bookingTime(startsAt: string, endsAt: string, timeZone: string): string {
  const day = new Intl.DateTimeFormat(undefined, { timeZone, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(startsAt))
  return `${day}, ${slotTime(startsAt, timeZone)} to ${slotTime(endsAt, timeZone)}`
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

const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

/** The active booking pages as entries of the composer's `;` menu: each puts a link in the message. */
export function bookingSnippets(pages: readonly BookingPage[]): MailSnippet[] {
  return pages
    .filter((page) => page.active)
    .map((page) => ({
      id: `booking:${page.id}`,
      name: `Booking link: ${page.title}`,
      body_html: `<p><a href="${escapeHtml(page.url)}">Book a time: ${escapeHtml(page.title)}</a></p>`,
      created_at: page.created_at,
      updated_at: page.updated_at,
    }))
}

// The calendar's pure parts: which day and lane each item goes to, and how a repeat and a reminder read.
import { addDays, localDay, offsetMs } from '@orbit/database/dates'
import type { CalendarBooking, CalendarEvent, CalendarRange, CalendarRepeat, CalendarTask } from '@orbit/api/generated/types.gen'

export const DAY_MINUTES = 1440
const MINUTE = 60_000
const DAY = DAY_MINUTES * MINUTE

export type CalendarView = 'day' | 'week' | 'month'

/** Whose tasks show: `me`, `all`, `none`, or a member's id. */
export interface CalendarFilter {
  /** The calendars that are hidden, by id. */
  hidden: string[]
  tasks: string
  /** Only this project's tasks; `''` for every project. */
  project: string
}

export const DEFAULT_FILTER: CalendarFilter = { hidden: [], tasks: 'me', project: '' }

interface ItemBase {
  key: string
  title: string
  color: string
  /** The first and last local day, both included (`YYYY-MM-DD`). */
  startDay: string
  endDay: string
  /** The instants of an item with a time; `null` for one that covers whole days. */
  time: { start: number; end: number } | null
}
export type CalendarItem = ItemBase &
  ({ kind: 'event'; event: CalendarEvent } | { kind: 'task'; task: CalendarTask } | { kind: 'booking'; booking: CalendarBooking })

const BOOKING_COLOR = '#14b8a6'
const dayText = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** The last day an end that is not included touches. */
const lastDay = (end: number, timeZone: string) => localDay(end - 1, timeZone)

/** What the filter lets through, by start; an all-day event keeps its days in every zone. */
export function calendarItems(range: CalendarRange, colors: ReadonlyMap<string, string>, filter: CalendarFilter, me: string, timeZone: string): CalendarItem[] {
  const items: CalendarItem[] = []
  for (const event of range.events) {
    if (filter.hidden.includes(event.calendar_id)) continue
    const start = Date.parse(event.starts_at)
    const end = Date.parse(event.ends_at)
    items.push({
      kind: 'event',
      event,
      key: `${event.id}:${event.occurrence ?? ''}`,
      title: event.title,
      // an event of a calendar the reader does not see (they are one of its people)
      color: colors.get(event.calendar_id) ?? '#6366f1',
      startDay: event.all_day ? dayText(start) : localDay(start, timeZone),
      endDay: event.all_day ? dayText(end - 1) : lastDay(end, timeZone),
      time: event.all_day ? null : { start, end },
    })
  }
  for (const booking of range.bookings) {
    const start = Date.parse(booking.starts_at)
    const end = Date.parse(booking.ends_at)
    items.push({ kind: 'booking', booking, key: booking.id, title: `${booking.title}, ${booking.guest_name}`, color: BOOKING_COLOR, startDay: localDay(start, timeZone), endDay: lastDay(end, timeZone), time: { start, end } })
  }
  if (filter.tasks !== 'none') {
    const person = filter.tasks === 'me' ? me : filter.tasks
    for (const task of range.tasks) {
      if (filter.project && task.project_id !== filter.project) continue
      if (person !== 'all' && !task.assignee_ids.includes(person)) continue
      const endDay = localDay(Date.parse(task.due_at), timeZone)
      const startDay = task.due_start_at ? localDay(Date.parse(task.due_start_at), timeZone) : endDay
      items.push({ kind: 'task', task, key: task.id, title: `${task.project_key}-${task.number} ${task.title}`, color: task.status_color, startDay, endDay, time: null })
    }
  }
  return items.sort((a, b) => a.startDay.localeCompare(b.startDay) || (a.time?.start ?? 0) - (b.time?.start ?? 0) || a.title.localeCompare(b.title))
}

export const isDone = (item: CalendarItem) => item.kind === 'task' && ['completed', 'cancelled', 'duplicate'].includes(item.task.status_category)
/** The reader declined it: it shows struck through. */
export const isDeclined = (item: CalendarItem, me: string) => item.kind === 'event' && item.event.people.some((person) => person.user_id === me && person.response === 'declined')

/** An item in a row of days: from `column` for `length` days, in `lane` (0 is the top). */
export interface CalendarBar {
  item: CalendarItem
  column: number
  length: number
  lane: number
}

/** The items on `days` as bars: earlier and longer ones first, each in the first lane free on all its days. */
export function placeBars(items: readonly CalendarItem[], days: readonly string[]): CalendarBar[] {
  const first = days[0]!
  const last = days[days.length - 1]!
  const lanes: boolean[][] = []
  const span = (item: CalendarItem) => Date.parse(item.endDay) - Date.parse(item.startDay)
  return items
    .filter((item) => item.startDay <= last && item.endDay >= first)
    .sort((a, b) => a.startDay.localeCompare(b.startDay) || span(b) - span(a) || Number(a.time !== null) - Number(b.time !== null))
    .map((item) => {
      const column = Math.max(0, days.indexOf(item.startDay))
      const end = item.endDay > last ? days.length - 1 : days.indexOf(item.endDay)
      let lane = 0
      while (lanes[lane]?.slice(column, end + 1).some(Boolean)) lane++
      lanes[lane] ??= Array<boolean>(days.length).fill(false)
      lanes[lane]!.fill(true, column, end + 1)
      return { item, column, length: end - column + 1, lane }
    })
}

/** The occurrence a link names by its day; the nearest one when none is on it (a notice counts the day in the reader's zone, an occurrence in the event's). */
export function occurrenceOn(events: readonly CalendarEvent[], day: string, timeZone: string): CalendarEvent | undefined {
  const distance = (event: CalendarEvent) => Math.abs(Date.parse(event.all_day ? event.starts_at.slice(0, 10) : localDay(Date.parse(event.starts_at), timeZone)) - Date.parse(day))
  return [...events].sort((a, b) => distance(a) - distance(b))[0]
}

/** Shows above the hours: whole days, and what lasts a day or longer. */
export const isLong = (item: CalendarItem) => item.time === null || item.time.end - item.time.start >= DAY

/** An item in the hours of one day: minutes after midnight, and its share of the width beside what overlaps it. */
export interface CalendarBlock {
  item: CalendarItem
  top: number
  height: number
  column: number
  columns: number
}

/** The shortest block, so its title can be read and clicked. */
const MIN_BLOCK = 24

/** Minutes after the local midnight of its day. */
export const minutesOf = (ms: number, timeZone: string) => Math.floor((((ms + offsetMs(ms, timeZone)) % DAY) + DAY) % DAY / MINUTE)

export function placeBlocks(items: readonly CalendarItem[], day: string, timeZone: string): CalendarBlock[] {
  const blocks = items
    .filter((item) => !isLong(item) && item.startDay <= day && item.endDay >= day)
    .map((item) => {
      const top = item.startDay < day ? 0 : minutesOf(item.time!.start, timeZone)
      const bottom = item.endDay > day ? DAY_MINUTES : minutesOf(item.time!.end - 1, timeZone) + 1
      // an hour that the clock repeats would give a height below zero
      return { item, top, height: Math.max(bottom - top, MIN_BLOCK), column: 0, columns: 1 }
    })
    .sort((a, b) => a.top - b.top || b.height - a.height)
  let group: CalendarBlock[] = []
  let groupEnd = -1
  const close = () => {
    const columns = Math.max(0, ...group.map((block) => block.column)) + 1
    for (const block of group) block.columns = columns
    group = []
  }
  for (const block of blocks) {
    if (block.top >= groupEnd) {
      close()
      groupEnd = -1
    }
    const taken = new Set(group.filter((other) => other.top + other.height > block.top).map((other) => other.column))
    while (taken.has(block.column)) block.column++
    group.push(block)
    groupEnd = Math.max(groupEnd, block.top + block.height)
  }
  close()
  return blocks
}

/** The instant of a day and an `HH:MM` time in `timeZone`. */
export function instantOf(day: string, time: string, timeZone: string): string {
  const wall = Date.parse(`${day}T${time}:00Z`)
  const first = wall - offsetMs(wall, timeZone)
  // the offset can differ at the answer (a clock change in between)
  return new Date(wall - offsetMs(first, timeZone)).toISOString()
}

/** `HH:MM` of an instant in `timeZone`. */
export function clockOf(ms: number, timeZone: string): string {
  const minutes = minutesOf(ms, timeZone)
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** "Every 2 weeks on Monday and Friday, until 2027-03-01". */
export function repeatText(repeat: CalendarRepeat): string {
  const unit = repeat.interval === 1 ? repeat.every : `${repeat.interval} ${repeat.every}s`
  const names = repeat.days.map((day) => WEEKDAYS[day - 1])
  const on = names.length > 0 ? ` on ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]}` : ''
  return `Every ${unit}${on}${repeat.until ? `, until ${repeat.until}` : ''}`
}

export function reminderText(minutes: number): string {
  if (minutes < 0) return `On the day at ${clockOf(-minutes * MINUTE, 'UTC')}`
  if (minutes === 0) return 'At the start'
  const [amount, unit] = minutes % DAY_MINUTES === 0 ? [minutes / DAY_MINUTES, 'day'] : minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute']
  return `${amount} ${unit}${amount === 1 ? '' : 's'} before`
}

/** "Tue, Jan 5, 15:00 to 16:00", a range of days for whole days. */
export function whenText(item: { all_day: boolean; starts_at: string; ends_at: string }, timeZone: string): string {
  const zone = item.all_day ? 'UTC' : timeZone
  const start = new Date(item.starts_at)
  const end = new Date(Date.parse(item.ends_at) - (item.all_day ? 1 : 0))
  const day = (date: Date) => new Intl.DateTimeFormat(undefined, { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric' }).format(date)
  const time = (date: Date) => new Intl.DateTimeFormat(undefined, { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(date)
  const sameDay = day(start) === day(end)
  if (item.all_day) return sameDay ? day(start) : `${day(start)} to ${day(end)}`
  return `${day(start)}, ${time(start)} to ${sameDay ? '' : `${day(end)}, `}${time(end)}`
}

/** The first and last day a view shows, and the instants to ask the server for (a day more: all-day events are UTC days). */
export const queryRange = (first: string, last: string) => ({ from: `${addDays(first, -1)}T00:00:00.000Z`, to: `${addDays(last, 2)}T00:00:00.000Z` })

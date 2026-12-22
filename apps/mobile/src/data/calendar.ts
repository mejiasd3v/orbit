/**
 * The calendar as data (the web's `calendarLib.ts`): which day each item goes to, how times, repeats and reminders
 * read, what the event form edits and what it sends. No React.
 */
import { addDays, addMonths, localDay, offsetMs } from '@orbit/database/dates'
import type { CalendarBooking, CalendarEvent, CalendarRange, CalendarRepeat, CalendarTask, CreateCalendarEventBody, UpdateCalendarEventBody } from '@orbit/api/generated/types.gen'

const MINUTE = 60_000
const DAY_MINUTES = 1440

// ---- time zones

const knownZone = (zone: string | null | undefined): string | null => {
  if (!zone) return null
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return zone
  } catch {
    return null
  }
}

export const isTimeZone = (zone: string) => knownZone(zone) !== null

const deviceTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

/** The zone a member reads times in: the profile's, else this device's. */
export const memberTimeZone = (profile: string | null | undefined): string => knownZone(profile) ?? knownZone(deviceTimeZone()) ?? 'UTC'

/** The instant of a day and an `HH:MM` time in `timeZone`. */
export function instantOf(day: string, time: string, timeZone: string): string {
  const wall = Date.parse(`${day}T${time}:00Z`)
  const first = wall - offsetMs(wall, timeZone)
  // the offset can differ at the answer (a clock change in between)
  return new Date(wall - offsetMs(first, timeZone)).toISOString()
}

/** `HH:MM` of an instant in `timeZone`. */
export function clockOf(ms: number, timeZone: string): string {
  return new Date(ms + offsetMs(ms, timeZone)).toISOString().slice(11, 16)
}

// ---- days

interface Times {
  all_day: boolean
  starts_at: string
  ends_at: string
}

/** The first and last day an event touches. The days of an all-day event are UTC days, the same in every zone; the end
 *  is not included in either kind. */
export function eventDays(event: Times, timeZone: string): { first: string; last: string } {
  const zone = event.all_day ? 'UTC' : timeZone
  const start = Date.parse(event.starts_at)
  return { first: localDay(start, zone), last: localDay(Math.max(start, Date.parse(event.ends_at) - 1), zone) }
}

/** The instants to ask the server for to fill `month` (`YYYY-MM`): a day more on each side, as all-day events are UTC
 *  days. */
export function monthQuery(month: string): { from: string; to: string } {
  const first = `${month}-01`
  return { from: `${addDays(first, -1)}T00:00:00.000Z`, to: `${addDays(addMonths(first, 1), 1)}T00:00:00.000Z` }
}

export const stepMonth = (month: string, months: number) => addMonths(`${month}-01`, months).slice(0, 7)

export const isDay = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value)

// ---- what shows

export type TaskFilter = 'mine' | 'all' | 'none'

export interface CalendarFilter {
  /** The calendars that are hidden, by id. */
  hidden: string[]
  tasks: TaskFilter
}

export const DEFAULT_FILTER: CalendarFilter = { hidden: [], tasks: 'mine' }

/** The filter this device keeps; a broken value reads as the default. */
export function parseFilter(raw: string | null): CalendarFilter {
  try {
    const value = JSON.parse(raw ?? 'null') as Partial<CalendarFilter> | null
    return {
      hidden: Array.isArray(value?.hidden) ? value.hidden.filter((id) => typeof id === 'string') : [],
      tasks: value?.tasks === 'all' || value?.tasks === 'none' ? value.tasks : 'mine',
    }
  } catch {
    return DEFAULT_FILTER
  }
}

/** The part of an item on one day: all of it, or the first, a middle or the last day of a longer one. */
type DayPart = 'whole' | 'first' | 'middle' | 'last'

export type AgendaItem = { key: string; part: DayPart } & (
  | { kind: 'event'; event: CalendarEvent }
  | { kind: 'booking'; booking: CalendarBooking }
  | { kind: 'task'; task: CalendarTask }
)

export interface AgendaDay {
  day: string
  items: AgendaItem[]
}

/** On a day: what covers it first, then by start, then the tasks that are due. */
function order(item: AgendaItem): number {
  if (item.kind === 'task') return Number.MAX_SAFE_INTEGER
  if (item.part === 'middle' || item.part === 'last' || (item.kind === 'event' && item.event.all_day)) return 0
  return Date.parse(item.kind === 'event' ? item.event.starts_at : item.booking.starts_at)
}

/**
 * The days of `month` that have something, with their items in order. `keep` days (today, a linked day) are there also
 * when they are empty. A longer event is on each of its days, a task on the day of its deadline.
 */
export function agendaDays(range: CalendarRange, month: string, filter: CalendarFilter, me: string, timeZone: string, keep: readonly string[] = []): AgendaDay[] {
  const first = `${month}-01`
  const last = addDays(addMonths(first, 1), -1)
  const days = new Map<string, AgendaItem[]>()
  const list = (day: string) => {
    const items = days.get(day) ?? []
    days.set(day, items)
    return items
  }
  for (const day of keep) if (day >= first && day <= last) list(day)
  const place = (span: { first: string; last: string }, item: (part: DayPart) => AgendaItem) => {
    for (let day = span.first < first ? first : span.first; day <= span.last && day <= last; day = addDays(day, 1)) {
      list(day).push(item(span.first === span.last ? 'whole' : day === span.first ? 'first' : day === span.last ? 'last' : 'middle'))
    }
  }
  for (const event of range.events) {
    if (!filter.hidden.includes(event.calendar_id)) place(eventDays(event, timeZone), (part) => ({ kind: 'event', key: `${event.id}:${event.occurrence ?? ''}`, part, event }))
  }
  for (const booking of range.bookings) place(eventDays({ ...booking, all_day: false }, timeZone), (part) => ({ kind: 'booking', key: booking.id, part, booking }))
  if (filter.tasks !== 'none') {
    for (const task of [...range.tasks].sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at))) {
      if (filter.tasks === 'mine' && !task.assignee_ids.includes(me)) continue
      const day = localDay(Date.parse(task.due_at), timeZone)
      place({ first: day, last: day }, (part) => ({ kind: 'task', key: task.id, part, task }))
    }
  }
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, items]) => ({ day, items: items.sort((a, b) => order(a) - order(b)) }))
}

export const isTaskDone = (task: Pick<CalendarTask, 'status_category'>) => ['completed', 'cancelled', 'duplicate'].includes(task.status_category)

/** The tapped `occurrence` of an event, or the one a link or a notice names: the one on `day`, else the nearest (its day can differ by one
 *  between the zone of the sender and the reader's). */
export function findOccurrence(events: readonly CalendarEvent[], eventId: string, day: string, timeZone: string, occurrence?: string | null): CalendarEvent | undefined {
  const distance = (event: CalendarEvent) => {
    const days = eventDays(event, timeZone)
    if (days.first <= day && days.last >= day) return 0
    return Math.abs(Date.parse(days.first) - Date.parse(day))
  }
  const own = events.filter((event) => event.id === eventId)
  return (occurrence && own.find((event) => event.occurrence === occurrence)) || own.sort((a, b) => distance(a) - distance(b))[0]
}

// ---- words

const formatters = new Map<string, Intl.DateTimeFormat>()
/** Kept: a formatter is slow to make on a phone, and a month has many rows. */
function formatter(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale ?? ''}${JSON.stringify(options)}`
  const found = formatters.get(key) ?? new Intl.DateTimeFormat(locale, options)
  formatters.set(key, found)
  return found
}

const dayText = (at: number, timeZone: string, locale?: string) => formatter(locale, { timeZone, weekday: 'short', month: 'short', day: 'numeric' }).format(at)
export const timeText = (iso: string | number, timeZone: string, locale?: string) => formatter(locale, { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(iso))

/** `Tuesday, January 5` of a `YYYY-MM-DD` day. */
export const dayTitle = (day: string, locale?: string) => formatter(locale, { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(Date.parse(`${day}T00:00:00Z`))
/** `January 2027` of a `YYYY-MM` month. */
export const monthTitle = (month: string, locale?: string) => formatter(locale, { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(Date.parse(`${month}-01T00:00:00Z`))

/** `Tue, Jan 5, 3:00 PM`; only the day of an all-day event. */
export function startText(startsAt: string, allDay: boolean, timeZone: string, locale?: string): string {
  const at = Date.parse(startsAt)
  return allDay ? dayText(at, 'UTC', locale) : `${dayText(at, timeZone, locale)}, ${timeText(at, timeZone, locale)}`
}

/** `Tue, Jan 5, 3:00 PM to 4:00 PM`, a range of days for whole days. */
export function whenText(event: Times, timeZone: string, locale?: string): string {
  const { first, last } = eventDays(event, timeZone)
  const start = startText(event.starts_at, event.all_day, timeZone, locale)
  if (event.all_day) return first === last ? start : `${start} to ${dayText(Date.parse(`${last}T00:00:00Z`), 'UTC', locale)}`
  // an end at midnight belongs to the day it closes; with more days it reads as its own day and time
  return `${start} to ${first === last ? timeText(event.ends_at, timeZone, locale) : startText(event.ends_at, false, timeZone, locale)}`
}

/** The time column of an agenda row: the start over the end, or how a longer item covers the day. */
export function rowTimes(item: AgendaItem, timeZone: string, locale?: string): string[] {
  if (item.kind === 'task') return ['Due', timeText(item.task.due_at, timeZone, locale)]
  const times = item.kind === 'event' ? item.event : item.booking
  if (item.part === 'middle' || (item.kind === 'event' && item.event.all_day)) return ['All day']
  if (item.part === 'last') return ['Until', timeText(times.ends_at, timeZone, locale)]
  const start = timeText(times.starts_at, timeZone, locale)
  return item.part === 'first' ? [start] : [start, timeText(times.ends_at, timeZone, locale)]
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** "Every 2 weeks on Monday and Friday, until 2027-03-01". */
export function repeatText(repeat: CalendarRepeat): string {
  const unit = repeat.interval === 1 ? repeat.every : `${repeat.interval} ${repeat.every}s`
  const names = repeat.days.map((day) => WEEKDAYS[day - 1])
  const on = names.length > 0 ? ` on ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]}` : ''
  return `Every ${unit}${on}${repeat.until ? `, until ${repeat.until}` : ''}`
}

/** `30 minutes`, `1 hour`, `2 days`. */
export function durationText(minutes: number): string {
  const [amount, unit] = minutes >= DAY_MINUTES && minutes % DAY_MINUTES === 0 ? [minutes / DAY_MINUTES, 'day'] : minutes >= 60 && minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute']
  return `${amount} ${unit}${amount === 1 ? '' : 's'}`
}

/** `10 minutes before`. An all-day event starts at midnight, so its reminder reads as a day and a time. */
export function reminderText(minutes: number | null, allDay: boolean): string {
  if (minutes === null) return 'None'
  if (!allDay) return minutes === 0 ? 'At the start' : `${durationText(minutes)} before`
  const days = Math.max(0, Math.ceil(minutes / DAY_MINUTES))
  return `${days === 0 ? 'On the day' : `${durationText(days * DAY_MINUTES)} before`} at ${clockOf((days * DAY_MINUTES - minutes) * MINUTE, 'UTC')}`
}

// ---- the event form

export type RepeatChoice = 'none' | 'day' | 'week' | 'weeks' | 'month' | 'year' | 'custom'

export const REPEAT_CHOICES: readonly { value: Exclude<RepeatChoice, 'custom'>; label: string }[] = [
  { value: 'none', label: 'Does not repeat' },
  { value: 'day', label: 'Every day' },
  { value: 'week', label: 'Every week' },
  { value: 'weeks', label: 'Every 2 weeks' },
  { value: 'month', label: 'Every month' },
  { value: 'year', label: 'Every year' },
]

const DEFAULT_REMINDER = 10
/** The reminders of the form, with one set elsewhere. Of an all-day event: 09:00 on the day or the day before. */
export const reminderChoices = (allDay: boolean, current: number | null): (number | null)[] => [...new Set([null, ...(allDay ? [-540, 900] : [0, DEFAULT_REMINDER, 60, DAY_MINUTES]), current])]

/** The choice a repeat is; `custom` for one the form cannot make (more weekdays, an end, another interval). */
export function repeatChoice(repeat: CalendarRepeat | null | undefined): RepeatChoice {
  if (!repeat) return 'none'
  if (repeat.until || repeat.days.length > 1) return 'custom'
  if (repeat.every === 'week' && repeat.interval === 2) return 'weeks'
  return repeat.interval === 1 && ['day', 'week', 'month', 'year'].includes(repeat.every) ? (repeat.every as RepeatChoice) : 'custom'
}

/** What a choice saves. The server adds the weekday of the start. */
const repeatOf = (choice: RepeatChoice): CalendarRepeat | null =>
  choice === 'none' || choice === 'custom' ? null : { every: choice === 'weeks' ? 'week' : choice, interval: choice === 'weeks' ? 2 : 1, days: [], until: null }

/** What the form edits. Days are `YYYY-MM-DD` and times `HH:MM` in the form's zone; the last day of a whole-day event is
 *  included. */
export interface EventForm {
  title: string
  calendarId: string
  allDay: boolean
  startDay: string
  startTime: string
  endDay: string
  endTime: string
  repeat: RepeatChoice
  reminder: number | null
  location: string
  description: string
  people: string[]
  busy: boolean
}

/** A new event on `day`, at the next full hour of the clock, one hour long. */
export function newEventForm(day: string, calendarId: string, now: number, timeZone: string): EventForm {
  const hour = Math.min(Number(clockOf(now, timeZone).slice(0, 2)) + 1, 22)
  const clock = (value: number) => `${String(value).padStart(2, '0')}:00`
  return { title: '', calendarId, allDay: false, startDay: day, startTime: clock(hour), endDay: day, endTime: clock(hour + 1), repeat: 'none', reminder: DEFAULT_REMINDER, location: '', description: '', people: [], busy: true }
}

/** The zone the form edits the times of an event in: one that repeats keeps its hour in its own zone. */
export const formTimeZone = (event: CalendarEvent | undefined, timeZone: string) => (event?.repeat && !event.all_day ? (knownZone(event.timezone) ?? timeZone) : timeZone)

export function eventForm(event: CalendarEvent, timeZone: string): EventForm {
  const { first, last } = eventDays(event, timeZone)
  const end = Date.parse(event.ends_at)
  return {
    title: event.title,
    calendarId: event.calendar_id,
    allDay: event.all_day,
    startDay: first,
    // the times an all-day event gets when it stops being one
    startTime: event.all_day ? '09:00' : clockOf(Date.parse(event.starts_at), timeZone),
    endDay: event.all_day ? last : localDay(end, timeZone),
    endTime: event.all_day ? '10:00' : clockOf(end, timeZone),
    repeat: repeatChoice(event.repeat),
    reminder: event.reminder_minutes,
    location: event.location,
    description: event.description,
    people: event.people.map((person) => person.user_id),
    busy: event.busy,
  }
}

/** Moves the start; the end moves with it, so the event keeps its length. */
export function moveStart(form: EventForm, startDay: string, startTime: string): EventForm {
  const wall = (day: string, time: string) => Date.parse(`${day}T${time}:00Z`)
  const end = new Date(wall(form.endDay, form.endTime) + wall(startDay, startTime) - wall(form.startDay, form.startTime)).toISOString()
  return { ...form, startDay, startTime, endDay: end.slice(0, 10), endTime: end.slice(11, 16) }
}

/** All day on or off, with the usual busy and reminder of each: a reminder of one makes no sense for the other. */
export const setAllDay = (form: EventForm, allDay: boolean): EventForm => ({ ...form, allDay, busy: !allDay, reminder: allDay ? null : DEFAULT_REMINDER })

/** Why the times cannot be saved; `null` when they can. */
export function timesProblem(form: EventForm, timeZone: string): string | null {
  if (form.allDay) return form.endDay < form.startDay ? 'The last day must not be before the first day.' : null
  const { starts_at, ends_at } = formTimes(form, timeZone)
  return ends_at <= starts_at ? 'The end must be after the start.' : null
}

function formTimes(form: EventForm, timeZone: string): Times {
  return form.allDay
    ? { all_day: true, starts_at: `${form.startDay}T00:00:00.000Z`, ends_at: `${addDays(form.endDay, 1)}T00:00:00.000Z` }
    : { all_day: false, starts_at: instantOf(form.startDay, form.startTime, timeZone), ends_at: instantOf(form.endDay, form.endTime, timeZone) }
}

export function createBody(form: EventForm, timeZone: string): CreateCalendarEventBody {
  return {
    ...formTimes(form, timeZone),
    title: form.title.trim(),
    calendar_id: form.calendarId,
    timezone: timeZone,
    location: form.location.trim(),
    description: form.description.trim(),
    busy: form.busy,
    repeat: repeatOf(form.repeat),
    reminder_minutes: form.reminder,
    people_ids: form.people,
  }
}

export type EventChange = Omit<UpdateCalendarEventBody, 'expected_version' | 'occurrence'>

/** Only what the form changed, so the rest of the event stays as it is on the server: its zone, a repeat the form cannot
 *  make, and what another member changed meanwhile. `null` without a change. */
export function changeBody(saved: EventForm, form: EventForm, timeZone: string): EventChange | null {
  const body: EventChange = {}
  const changed = (...fields: (keyof EventForm)[]) => fields.some((field) => form[field] !== saved[field])
  if (changed('allDay', 'startDay', 'endDay') || (!form.allDay && changed('startTime', 'endTime'))) Object.assign(body, formTimes(form, timeZone))
  // whole days have no hour to keep: the new times are in the zone they were picked in
  if (saved.allDay && !form.allDay) body.timezone = timeZone
  if (changed('title')) body.title = form.title.trim()
  if (changed('calendarId')) body.calendar_id = form.calendarId
  if (changed('location')) body.location = form.location.trim()
  if (changed('description')) body.description = form.description.trim()
  if (changed('busy')) body.busy = form.busy
  if (changed('repeat') && form.repeat !== 'custom') body.repeat = repeatOf(form.repeat)
  if (changed('reminder')) body.reminder_minutes = form.reminder
  if (form.people.length !== saved.people.length || form.people.some((id) => !saved.people.includes(id))) body.people_ids = form.people
  return Object.keys(body).length > 0 ? body : null
}

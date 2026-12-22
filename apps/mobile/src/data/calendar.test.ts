import { expect, test } from 'bun:test'
import type { CalendarEvent, CalendarRange, CalendarTask } from '@orbit/api/generated/types.gen'

import { agendaDays, changeBody, createBody, DEFAULT_FILTER, eventDays, eventForm, findOccurrence, isDay, monthQuery, moveStart, newEventForm, parseFilter, reminderText, repeatChoice, repeatText, rowTimes, timesProblem, whenText } from './calendar'

const event = (id: string, starts_at: string, ends_at: string, fields: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id, starts_at, ends_at, title: id, calendar_id: 'c', all_day: false, busy: true, can_edit: true, created_at: starts_at, created_by: 'me', description: '', location: '', occurrence: null, people: [], reminder_minutes: null, repeat: null, timezone: 'UTC', updated_at: starts_at, version: 1, ...fields,
})
const task = (id: string, due_at: string, assignee_ids: string[]): CalendarTask => ({ id, due_at, assignee_ids, due_start_at: null, number: 1, project_id: 'p', project_key: 'P', status_category: 'started', status_color: '#fff', title: id })
const range = (fields: Partial<CalendarRange>): CalendarRange => ({ events: [], tasks: [], bookings: [], ...fields })
const off = event('off', '2027-01-05T00:00:00Z', '2027-01-07T00:00:00Z', { all_day: true })
/** ICU versions differ in the space before AM and PM. */
const plain = (text: string) => text.replace(/\s/g, ' ')
const ZONES = ['America/Los_Angeles', 'Asia/Tokyo', 'Pacific/Kiritimati']

test('an all-day event keeps its UTC days in every zone, without its end day', () => {
  for (const zone of ZONES) {
    expect(eventDays(off, zone)).toEqual({ first: '2027-01-05', last: '2027-01-06' })
    expect(whenText(off, zone, 'en-US')).toBe('Tue, Jan 5 to Wed, Jan 6')
    expect(eventForm(off, zone)).toMatchObject({ allDay: true, startDay: '2027-01-05', endDay: '2027-01-06' })
  }
  const late = event('late', '2027-01-05T23:00:00Z', '2027-01-06T00:00:00Z')
  expect(eventDays(late, 'UTC')).toEqual({ first: '2027-01-05', last: '2027-01-05' })
  expect(eventDays(late, 'Asia/Tokyo')).toEqual({ first: '2027-01-06', last: '2027-01-06' })
})

test('the agenda groups by day: a longer event on each day, whole days first, then by start, then tasks', () => {
  const days = agendaDays(
    range({
      events: [event('b', '2027-01-06T15:00:00Z', '2027-01-06T16:00:00Z'), event('a', '2027-01-06T09:00:00Z', '2027-01-06T10:00:00Z'), off, event('hidden', '2027-01-06T09:00:00Z', '2027-01-06T10:00:00Z', { calendar_id: 'x' })],
      bookings: [{ id: 'book', title: 'Call', guest_name: 'Ann', location: '', thread_id: null, starts_at: '2027-01-06T12:00:00Z', ends_at: '2027-01-06T12:30:00Z' }],
      tasks: [task('mine', '2027-01-06T08:00:00Z', ['me']), task('hers', '2027-01-06T08:00:00Z', ['ann'])],
    }),
    '2027-01', { hidden: ['x'], tasks: 'mine' }, 'me', 'UTC', ['2027-01-20', '2027-02-01'],
  )
  expect(days.map(({ day, items }) => [day, items.map((item) => `${item.key.replace(/:$/, '')} ${item.part}`)])).toEqual([
    ['2027-01-05', ['off first']],
    ['2027-01-06', ['off last', 'a whole', 'book whole', 'b whole', 'mine whole']],
    ['2027-01-20', []],
  ])
  const tasksOf = (tasks: 'mine' | 'all' | 'none') => agendaDays(range({ tasks: [task('mine', '2027-01-06T08:00:00Z', ['me']), task('hers', '2027-01-06T08:00:00Z', ['ann'])] }), '2027-01', { hidden: [], tasks }, 'me', 'UTC').flatMap(({ items }) => items).length
  expect([tasksOf('mine'), tasksOf('all'), tasksOf('none')]).toEqual([1, 2, 0])
})

test('an event over the end of a month shows its days of that month', () => {
  const over = range({ events: [event('over', '2027-01-30T22:00:00Z', '2027-02-02T08:00:00Z')] })
  const january = agendaDays(over, '2027-01', DEFAULT_FILTER, 'me', 'UTC')
  const february = agendaDays(over, '2027-02', DEFAULT_FILTER, 'me', 'UTC')
  expect(january.map((day) => [day.day, day.items[0]!.part])).toEqual([['2027-01-30', 'first'], ['2027-01-31', 'middle']])
  expect(february.map((day) => [day.day, day.items[0]!.part])).toEqual([['2027-02-01', 'middle'], ['2027-02-02', 'last']])
  expect(rowTimes(january[0]!.items[0]!, 'UTC', 'en-US').map(plain)).toEqual(['10:00 PM'])
  expect(rowTimes(february[0]!.items[0]!, 'UTC', 'en-US')).toEqual(['All day'])
  expect(rowTimes(february[1]!.items[0]!, 'UTC', 'en-US').map(plain)).toEqual(['Until', '8:00 AM'])
  expect(monthQuery('2026-12')).toEqual({ from: '2026-11-30T00:00:00.000Z', to: '2027-01-02T00:00:00.000Z' })
})

test('a link finds the occurrence of its day, else the nearest', () => {
  const weekly = [event('w', '2027-01-04T09:00:00Z', '2027-01-04T10:00:00Z', { occurrence: '2027-01-04' }), event('w', '2027-01-11T09:00:00Z', '2027-01-11T10:00:00Z', { occurrence: '2027-01-11' })]
  expect(findOccurrence(weekly, 'w', '2027-01-11', 'UTC')?.occurrence).toBe('2027-01-11')
  expect(findOccurrence(weekly, 'w', '2027-01-10', 'UTC')?.occurrence).toBe('2027-01-11')
  expect(findOccurrence(weekly, 'other', '2027-01-11', 'UTC')).toBeUndefined()
  // two days long, every day: both rows of the 5th open their own occurrence
  const long = [event('l', '2027-01-04T00:00:00Z', '2027-01-06T00:00:00Z', { all_day: true, occurrence: '2027-01-04' }), event('l', '2027-01-05T00:00:00Z', '2027-01-07T00:00:00Z', { all_day: true, occurrence: '2027-01-05' })]
  expect(findOccurrence(long, 'l', '2027-01-05', 'UTC', '2027-01-05')?.occurrence).toBe('2027-01-05')
  expect([isDay('2027-01-05'), isDay('2027-02-30'), isDay('soon'), isDay(undefined)]).toEqual([true, false, false, false])
})

test('times, repeats and reminders in words', () => {
  expect(plain(whenText(event('e', '2027-01-05T15:00:00Z', '2027-01-05T16:00:00Z'), 'UTC', 'en-US'))).toBe('Tue, Jan 5, 3:00 PM to 4:00 PM')
  expect(plain(whenText(event('e', '2027-01-05T22:00:00Z', '2027-01-06T08:00:00Z'), 'UTC', 'en-US'))).toBe('Tue, Jan 5, 10:00 PM to Wed, Jan 6, 8:00 AM')
  expect(repeatText({ every: 'week', interval: 2, days: [1, 5], until: '2027-03-01' })).toBe('Every 2 weeks on Monday and Friday, until 2027-03-01')
  expect(repeatText({ every: 'month', interval: 1, days: [], until: null })).toBe('Every month')
  expect([null, 0, 10, 60, 2880].map((minutes) => reminderText(minutes, false))).toEqual(['None', 'At the start', '10 minutes before', '1 hour before', '2 days before'])
  expect([-540, 0, 900, 2340].map((minutes) => reminderText(minutes, true))).toEqual(['On the day at 09:00', 'On the day at 00:00', '1 day before at 09:00', '2 days before at 09:00'])
})

test('a new event sends instants of the member zone, or UTC days with the end day not included', () => {
  const form = { ...newEventForm('2027-03-29', 'c', Date.parse('2027-03-29T06:20:00Z'), 'Europe/Madrid'), title: ' Plan ' }
  expect([form.startTime, form.endTime]).toEqual(['09:00', '10:00'])
  expect(createBody(form, 'Europe/Madrid')).toMatchObject({ title: 'Plan', all_day: false, starts_at: '2027-03-29T07:00:00.000Z', ends_at: '2027-03-29T08:00:00.000Z', timezone: 'Europe/Madrid', repeat: null, reminder_minutes: 10 })
  expect(createBody({ ...form, allDay: true, endDay: '2027-03-30', repeat: 'weeks' }, 'Europe/Madrid')).toMatchObject({ all_day: true, starts_at: '2027-03-29T00:00:00.000Z', ends_at: '2027-03-31T00:00:00.000Z', repeat: { every: 'week', interval: 2, days: [], until: null } })
  expect(timesProblem({ ...form, endTime: '09:00' }, 'Europe/Madrid')).toBe('The end must be after the start.')
  expect(moveStart(form, '2027-03-31', '23:30')).toMatchObject({ endDay: '2027-04-01', endTime: '00:30' })
})

test('a change sends only what changed, and keeps a repeat the form cannot make', () => {
  const saved = eventForm(event('e', '2027-01-05T15:00:00Z', '2027-01-05T16:00:00Z', { repeat: { every: 'week', interval: 1, days: [2, 4], until: null }, people: [{ user_id: 'ann', response: 'accepted' }] }), 'UTC')
  expect(saved.repeat).toBe('custom')
  expect(changeBody(saved, { ...saved }, 'UTC')).toBeNull()
  expect(changeBody(saved, { ...saved, title: 'New' }, 'UTC')).toEqual({ title: 'New' })
  expect(changeBody(saved, { ...saved, endTime: '17:00' }, 'UTC')).toEqual({ all_day: false, starts_at: '2027-01-05T15:00:00.000Z', ends_at: '2027-01-05T17:00:00.000Z' })
  expect(changeBody(saved, { ...saved, repeat: 'none', people: [] }, 'UTC')).toEqual({ repeat: null, people_ids: [] })
  expect([{ every: 'week', interval: 2, days: [1], until: null }, { every: 'day', interval: 3, days: [], until: null }, { every: 'year', interval: 1, days: [], until: '2030-01-01' }].map(repeatChoice)).toEqual(['weeks', 'custom', 'custom'])
})

test('a stored filter survives a broken value', () => {
  expect(parseFilter('{"hidden":["a",1],"tasks":"all"}')).toEqual({ hidden: ['a'], tasks: 'all' })
  expect(parseFilter('{"tasks":"some"}')).toEqual(DEFAULT_FILTER)
  expect(parseFilter('not json')).toEqual(DEFAULT_FILTER)
})

import { expect, test } from 'bun:test'
import type { CalendarEvent, CalendarRange } from '@orbit/api/generated/types.gen'
import { calendarItems, clockOf, DEFAULT_FILTER, instantOf, occurrenceOn, placeBars, placeBlocks, reminderText, repeatText, type CalendarItem } from './calendarLib'

const event = (id: string, starts_at: string, ends_at: string, all_day = false) => ({ id, title: id, calendar_id: 'c', starts_at, ends_at, all_day, occurrence: null, people: [] }) as unknown as CalendarEvent
const range = (events: CalendarEvent[]): CalendarRange => ({ events, tasks: [], bookings: [] })
const items = (events: CalendarEvent[], zone: string) => calendarItems(range(events), new Map(), DEFAULT_FILTER, 'me', zone)
const days = (item: CalendarItem | undefined) => [item?.startDay, item?.endDay]

test('an all-day event keeps its days in every zone, a time goes to its local day', () => {
  const off = event('off', '2027-01-05T00:00:00Z', '2027-01-07T00:00:00Z', true)
  for (const zone of ['America/Los_Angeles', 'Asia/Tokyo']) expect(days(items([off], zone)[0])).toEqual(['2027-01-05', '2027-01-06'])
  const late = event('late', '2027-01-05T23:00:00Z', '2027-01-06T00:00:00Z')
  expect(days(items([late], 'Asia/Tokyo')[0])).toEqual(['2027-01-06', '2027-01-06'])
  // an end at midnight does not touch the next day
  expect(days(items([late], 'UTC')[0])).toEqual(['2027-01-05', '2027-01-05'])
})

test('tasks follow the person and the project', () => {
  const task = (id: string, project_id: string, assignee_ids: string[]) => ({ id, project_id, project_key: 'P', number: 1, title: id, status_category: 'started', status_color: '#fff', assignee_ids, due_start_at: null, due_at: '2027-01-05T12:00:00Z' })
  const all = { events: [], bookings: [], tasks: [task('mine', 'p', ['me']), task('hers', 'p', ['ann']), task('other', 'q', ['me'])] }
  const ids = (filter: object) => calendarItems(all, new Map(), { ...DEFAULT_FILTER, ...filter }, 'me', 'UTC').map((item) => item.key)
  expect(ids({})).toEqual(['mine', 'other'])
  expect(ids({ tasks: 'all', project: 'p' })).toEqual(['hers', 'mine'])
  expect(ids({ tasks: 'ann' })).toEqual(['hers'])
  expect(ids({ tasks: 'none' })).toEqual([])
})

test('bars take the first free lane and are cut at the week', () => {
  const week = ['2027-01-04', '2027-01-05', '2027-01-06']
  const placed = placeBars(items([event('long', '2027-01-01T00:00:00Z', '2027-01-06T00:00:00Z', true), event('b', '2027-01-05T09:00:00Z', '2027-01-05T10:00:00Z'), event('c', '2027-01-06T09:00:00Z', '2027-01-06T10:00:00Z')], 'UTC'), week)
  expect(placed.map((bar) => [bar.item.key, bar.column, bar.length, bar.lane])).toEqual([['long:', 0, 2, 0], ['b:', 1, 1, 1], ['c:', 2, 1, 0]])
})

test('blocks that overlap share the width', () => {
  const at = (from: string, to: string) => event(from, `2027-01-05T${from}:00Z`, `2027-01-05T${to}:00Z`)
  const blocks = placeBlocks(items([at('09:00', '11:00'), at('10:00', '12:00'), at('11:00', '12:00'), at('14:00', '15:00')], 'UTC'), '2027-01-05', 'UTC')
  expect(blocks.map((block) => [block.top, block.height, block.column, block.columns])).toEqual([[540, 120, 0, 2], [600, 120, 1, 2], [660, 60, 0, 2], [840, 60, 0, 1]])
})

test('wall time and instants agree across a clock change', () => {
  expect(instantOf('2027-03-27', '09:00', 'Europe/Madrid')).toBe('2027-03-27T08:00:00.000Z')
  expect(instantOf('2027-03-29', '09:00', 'Europe/Madrid')).toBe('2027-03-29T07:00:00.000Z')
  expect(clockOf(Date.parse('2027-03-29T07:00:00Z'), 'Europe/Madrid')).toBe('09:00')
})

test('repeats and reminders in words', () => {
  expect(repeatText({ every: 'week', interval: 2, days: [1, 5], until: '2027-03-01' })).toBe('Every 2 weeks on Monday and Friday, until 2027-03-01')
  expect(repeatText({ every: 'month', interval: 1, days: [], until: null })).toBe('Every month')
  expect([reminderText(-540), reminderText(0), reminderText(60), reminderText(2880)]).toEqual(['On the day at 09:00', 'At the start', '1 hour before', '2 days before'])
})

test('a link opens the occurrence on its day in the zone of the reader', () => {
  const daily = ['2027-01-05', '2027-01-06', '2027-01-07'].map((day) => event(day, `${day}T02:00:00Z`, `${day}T03:00:00Z`))
  // 02:00 UTC is the evening before in Los Angeles
  expect(occurrenceOn(daily, '2027-01-05', 'America/Los_Angeles')?.id).toBe('2027-01-06')
  expect(occurrenceOn(daily, '2027-01-05', 'UTC')?.id).toBe('2027-01-05')
  expect(occurrenceOn(daily, '2027-01-20', 'UTC')?.id).toBe('2027-01-07')
  expect(occurrenceOn([], '2027-01-05', 'UTC')).toBeUndefined()
})

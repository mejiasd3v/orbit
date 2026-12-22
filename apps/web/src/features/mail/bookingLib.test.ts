import { expect, test } from 'bun:test'
import type { BookingPage } from '@orbit/api/generated/types.gen'
import { bookingSnippets, calendarDay, dayDate, hoursProblem, slotsByDay, toggleDay } from './bookingLib'

test('free times go to the day they have in the zone of the guest', () => {
  const slots = ['2027-01-05T04:30:00.000Z', '2027-01-05T05:30:00.000Z']
  expect([...slotsByDay(slots, 'America/New_York')]).toEqual([['2027-01-04', [slots[0]]], ['2027-01-05', [slots[1]]]])
  expect([...slotsByDay(slots, 'Asia/Tokyo').keys()]).toEqual(['2027-01-05'])
  expect(calendarDay(dayDate('2027-01-05'))).toBe('2027-01-05')
})

test('the weekly hours need a day, and an end after the start', () => {
  expect(hoursProblem([])).toBe('Turn on at least one day.')
  expect(hoursProblem([{ day: 2, start: '10:00', end: '10:00' }])).toBe('Tuesday: the end must be after the start.')
  const on = toggleDay([], 1)
  expect(hoursProblem(on)).toBeNull()
  expect(toggleDay([...on, { day: 1, start: '18:00', end: '19:00' }], 1)).toEqual([])
})

test('only active pages are in the snippet menu, and a title is text', () => {
  const page = { id: 'p', title: 'Q&A <b>', url: 'https://orbit.test/book/q-a', active: true } as BookingPage
  const [snippet, ...rest] = bookingSnippets([page, { ...page, id: 'off', active: false }])
  expect(rest).toEqual([])
  expect(snippet.body_html).toBe('<p><a href="https://orbit.test/book/q-a">Book a time: Q&amp;A &lt;b&gt;</a></p>')
})

import { expect, test } from 'bun:test'

import { bookingTime, hoursProblem, numberOptions, toggleDay } from './bookings'

test('the weekly hours need a day, and an end after the start', () => {
  expect(hoursProblem([])).toBe('Turn on at least one day.')
  expect(hoursProblem([{ day: 2, start: '10:00', end: '10:00' }])).toBe('Tuesday: the end must be after the start.')
  const on = toggleDay([], 1)
  expect(hoursProblem(on)).toBeNull()
  expect(toggleDay([...on, { day: 1, start: '18:00', end: '19:00' }], 1)).toEqual([])
})

test('a booking reads in the zone of the host, and a number set elsewhere stays an option', () => {
  expect(bookingTime('2027-01-05T23:00:00Z', '2027-01-05T23:30:00Z', 'Asia/Tokyo', 'en-US').replace(/\s/g, ' ')).toBe('Wednesday, January 6, 8:00 AM to 8:30 AM')
  expect(numberOptions([15, 30], 25, String).map((option) => option.value)).toEqual(['15', '25', '30'])
})

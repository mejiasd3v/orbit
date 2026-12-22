/** The calendar queries and writes, the member's time zone, and the filter this device keeps. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CreateCalendarBody, CreateCalendarEventBody, UpdateCalendarEventBody } from '@orbit/api/generated/types.gen'
import { useSyncExternalStore } from 'react'

import { type CalendarFilter, DEFAULT_FILTER, memberTimeZone, monthQuery, parseFilter } from '../data/calendar'
import * as api from '../data/calendar-api'
import { keys } from '../data/keys'
import type { OrbitClient } from '../data/orbit'
import { useOrbit } from '../orbit-context'
import { storage } from '../storage'

/** The zone the user reads times in: the profile's, else this device's. */
export const useTimeZone = () => memberTimeZone(useOrbit().user.timezone)

export function useCalendars() {
  const { client, workspaceId } = useOrbit()
  return useQuery({ queryKey: keys.calendars(workspaceId), queryFn: () => api.calendars(client, workspaceId) })
}

/** Everything of a month (`YYYY-MM`). */
export function useCalendarMonth(month: string) {
  const { client, workspaceId } = useOrbit()
  const query = monthQuery(month)
  return useQuery({ queryKey: keys.calendarRange(workspaceId, query.from, query.to), queryFn: () => api.calendarRange(client, workspaceId, query) })
}

/** An event as stored (the first occurrence when it repeats); idle without an id. */
export function useCalendarEvent(eventId: string | null) {
  const { client, workspaceId } = useOrbit()
  return useQuery({ queryKey: keys.calendarEvent(workspaceId, eventId ?? ''), queryFn: () => api.calendarEvent(client, workspaceId, eventId!), enabled: eventId !== null })
}

/** The event as stored, read now: a change of all occurrences starts from the times of the first one. */
export function useFetchEvent() {
  const { client, workspaceId } = useOrbit()
  const queryClient = useQueryClient()
  return useMutation({ mutationFn: (eventId: string) => queryClient.fetchQuery({ queryKey: keys.calendarEvent(workspaceId, eventId), queryFn: () => api.calendarEvent(client, workspaceId, eventId), staleTime: 0 }) })
}

function useCalendarWrite<T, R>(write: (client: OrbitClient, workspaceId: string, input: T) => Promise<R>) {
  const { client, workspaceId } = useOrbit()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: T) => write(client, workspaceId, input),
    // not awaited: the sheet or form that wrote closes first, before the event it shows changes or goes
    onSettled: () => void queryClient.invalidateQueries({ queryKey: keys.calendar(workspaceId) }),
  })
}

export const useCreateEvent = () => useCalendarWrite((client, workspaceId, body: CreateCalendarEventBody) => api.createEvent(client, workspaceId, body))

export const useUpdateEvent = () =>
  useCalendarWrite((client, workspaceId, { eventId, body }: { eventId: string; body: UpdateCalendarEventBody }) => api.updateEvent(client, workspaceId, eventId, body))

/** With `onlyThis`, the occurrence shown; else the event with all its occurrences. */
export const useDeleteEvent = () =>
  useCalendarWrite((client, workspaceId, { event, onlyThis }: { event: api.CalendarEvent; onlyThis: boolean }) =>
    api.deleteEvent(client, workspaceId, event.id, event.version, onlyThis ? (event.occurrence ?? undefined) : undefined),
  )

export const useRespond = () =>
  useCalendarWrite((client, workspaceId, { eventId, response }: { eventId: string; response: 'accepted' | 'declined' }) => api.respond(client, workspaceId, eventId, response))

export const useSaveCalendar = () =>
  useCalendarWrite((client, workspaceId, { calendarId, body }: { calendarId: string | null; body: CreateCalendarBody }) => api.saveCalendar(client, workspaceId, calendarId, body))

export const useDeleteCalendar = () => useCalendarWrite((client, workspaceId, calendarId: string) => api.removeCalendar(client, workspaceId, calendarId))

// ---- the filter

const KEY = 'orbit.calendarFilter'
let filter = DEFAULT_FILTER
/** Read once, on the first use; a choice made before the read ends wins. */
let loaded = false
let chosen = false
const listeners = new Set<() => void>()

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  if (!loaded) {
    loaded = true
    void storage.get(KEY).then(
      (raw) => {
        if (chosen) return
        filter = parseFilter(raw)
        listeners.forEach((each) => each())
      },
      () => {},
    )
  }
  return () => void listeners.delete(listener)
}

export function useCalendarFilter(): CalendarFilter {
  return useSyncExternalStore(subscribe, () => filter)
}

export function setCalendarFilter(next: CalendarFilter) {
  chosen = true
  filter = next
  listeners.forEach((each) => each())
  void storage.set(KEY, JSON.stringify(next)).catch(() => {})
}

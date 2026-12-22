/** Every calendar call of the app, as plain functions over the generated SDK. No React. */
import {
  createCalendar,
  createCalendarEvent,
  deleteCalendar,
  deleteCalendarEvent,
  getCalendar,
  getCalendarEvent,
  listCalendars,
  respondToCalendarEvent,
  updateCalendar,
  updateCalendarEvent,
} from '@orbit/api/generated/sdk.gen'
import type { Calendar, CalendarEvent, CalendarRange, CreateCalendarBody, CreateCalendarEventBody, UpdateCalendarEventBody } from '@orbit/api/generated/types.gen'

import type { OrbitClient } from './orbit'

export type { Calendar, CalendarEvent, CalendarRange }

/** The personal calendar, then the shared ones by name. */
export async function calendars(client: OrbitClient, workspaceId: string): Promise<Calendar[]> {
  return (await listCalendars({ client, path: { workspace_id: workspaceId }, throwOnError: true })).data.items
}

/** Everything between two instants, at most 100 days apart. */
export async function calendarRange(client: OrbitClient, workspaceId: string, query: { from: string; to: string }): Promise<CalendarRange> {
  return (await getCalendar({ client, path: { workspace_id: workspaceId }, query, throwOnError: true })).data
}

/** An event as stored: the first occurrence when it repeats. */
export async function calendarEvent(client: OrbitClient, workspaceId: string, eventId: string): Promise<CalendarEvent> {
  return (await getCalendarEvent({ client, path: { workspace_id: workspaceId, event_id: eventId }, throwOnError: true })).data
}

export async function createEvent(client: OrbitClient, workspaceId: string, body: CreateCalendarEventBody): Promise<CalendarEvent> {
  return (await createCalendarEvent({ client, path: { workspace_id: workspaceId }, body, throwOnError: true })).data
}

/** With `occurrence` in the body, only that day, which becomes an event of its own. */
export async function updateEvent(client: OrbitClient, workspaceId: string, eventId: string, body: UpdateCalendarEventBody): Promise<CalendarEvent> {
  return (await updateCalendarEvent({ client, path: { workspace_id: workspaceId, event_id: eventId }, body, throwOnError: true })).data
}

export async function deleteEvent(client: OrbitClient, workspaceId: string, eventId: string, version: number, occurrence?: string): Promise<void> {
  await deleteCalendarEvent({ client, path: { workspace_id: workspaceId, event_id: eventId }, query: { expected_version: version, occurrence }, throwOnError: true })
}

export async function respond(client: OrbitClient, workspaceId: string, eventId: string, response: 'accepted' | 'declined'): Promise<CalendarEvent> {
  return (await respondToCalendarEvent({ client, path: { workspace_id: workspaceId, event_id: eventId }, body: { response }, throwOnError: true })).data
}

/** Makes a shared calendar, or with `calendarId` changes one. */
export async function saveCalendar(client: OrbitClient, workspaceId: string, calendarId: string | null, body: CreateCalendarBody): Promise<Calendar> {
  return calendarId
    ? (await updateCalendar({ client, path: { workspace_id: workspaceId, calendar_id: calendarId }, body, throwOnError: true })).data
    : (await createCalendar({ client, path: { workspace_id: workspaceId }, body, throwOnError: true })).data
}

/** Deletes a shared calendar with its events. */
export async function removeCalendar(client: OrbitClient, workspaceId: string, calendarId: string): Promise<void> {
  await deleteCalendar({ client, path: { workspace_id: workspaceId, calendar_id: calendarId }, throwOnError: true })
}

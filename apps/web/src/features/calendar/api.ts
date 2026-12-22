import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/api/client'
import { queryKeys } from '@/api/queryKeys'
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
import type { CalendarEvent, CreateCalendarBody, CreateCalendarEventBody, UpdateCalendarEventBody } from '@orbit/api/generated/types.gen'
import { useWorkspace } from '@/features/workspaces/workspaceContext'

const useWorkspaceId = () => useWorkspace().workspace.id

export function useCalendars() {
  const workspaceId = useWorkspaceId()
  return useQuery({
    queryKey: queryKeys.calendars(workspaceId),
    queryFn: async () => (await listCalendars({ client: apiClient, path: { workspace_id: workspaceId }, throwOnError: true })).data.items,
  })
}

/** Everything between two instants; the last range stays on screen while the next one loads. */
export function useCalendarRange(range: { from: string; to: string }) {
  const workspaceId = useWorkspaceId()
  return useQuery({
    queryKey: [...queryKeys.calendar(workspaceId), 'range', range.from, range.to],
    queryFn: async () => (await getCalendar({ client: apiClient, path: { workspace_id: workspaceId }, query: range, throwOnError: true })).data,
    placeholderData: keepPreviousData,
  })
}

/** An event as stored (the first occurrence when it repeats); idle without an id. */
export function useCalendarEvent(eventId: string | null) {
  const workspaceId = useWorkspaceId()
  return useQuery({
    queryKey: [...queryKeys.calendar(workspaceId), 'event', eventId],
    queryFn: async () => (await getCalendarEvent({ client: apiClient, path: { workspace_id: workspaceId, event_id: eventId! }, throwOnError: true })).data,
    enabled: eventId !== null,
    retry: false,
  })
}

function useCalendarWrite<T, R>(write: (workspaceId: string, input: T) => Promise<R>) {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceId()
  return useMutation({
    mutationFn: (input: T) => write(workspaceId, input),
    onSettled: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.calendar(workspaceId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.calendars(workspaceId) }),
    ]),
  })
}

/** Makes an event, or with `event` changes it (`onlyThis`: just the occurrence shown). */
export const useSaveEvent = () =>
  useCalendarWrite(async (workspace_id, { event, onlyThis, body }: { event?: CalendarEvent; onlyThis?: boolean; body: CreateCalendarEventBody }) => {
    if (!event) return (await createCalendarEvent({ client: apiClient, path: { workspace_id }, body, throwOnError: true })).data
    const change: UpdateCalendarEventBody = { ...body, expected_version: event.version, occurrence: onlyThis ? event.occurrence : null }
    return (await updateCalendarEvent({ client: apiClient, path: { workspace_id, event_id: event.id }, body: change, throwOnError: true })).data
  })

export const useDeleteEvent = () =>
  useCalendarWrite(async (workspace_id, { event, onlyThis }: { event: CalendarEvent; onlyThis: boolean }) => {
    await deleteCalendarEvent({ client: apiClient, path: { workspace_id, event_id: event.id }, query: { expected_version: event.version, occurrence: onlyThis ? (event.occurrence ?? undefined) : undefined }, throwOnError: true })
  })

export const useRespond = () =>
  useCalendarWrite(async (workspace_id, { eventId, response }: { eventId: string; response: 'accepted' | 'declined' }) =>
    (await respondToCalendarEvent({ client: apiClient, path: { workspace_id, event_id: eventId }, body: { response }, throwOnError: true })).data)

export const useSaveCalendar = () =>
  useCalendarWrite(async (workspace_id, { calendarId, body }: { calendarId?: string; body: CreateCalendarBody }) =>
    calendarId
      ? (await updateCalendar({ client: apiClient, path: { workspace_id, calendar_id: calendarId }, body, throwOnError: true })).data
      : (await createCalendar({ client: apiClient, path: { workspace_id }, body, throwOnError: true })).data)

export const useDeleteCalendar = () =>
  useCalendarWrite(async (workspace_id, calendar_id: string) => {
    await deleteCalendar({ client: apiClient, path: { workspace_id, calendar_id }, throwOnError: true })
  })

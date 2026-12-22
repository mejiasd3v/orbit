/** The member's booking pages and the times guests booked. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { keys, mailKeys } from '../data/keys'
import * as mail from '../data/mail-api'
import { useOrbit } from '../orbit-context'

export function useBookingPages() {
  const { client, workspaceId } = useOrbit()
  return useQuery({ queryKey: mailKeys.bookingPages(workspaceId), queryFn: () => mail.bookingPages(client, workspaceId) })
}

/** The bookings to come, or with `past` the ones that are over or cancelled. */
export function useBookings(past: boolean) {
  const { client, workspaceId } = useOrbit()
  return useQuery({ queryKey: mailKeys.bookings(workspaceId, past), queryFn: () => mail.bookings(client, workspaceId, past) })
}

/** Makes a page, or with `pageId` changes one. */
export function useSaveBookingPage() {
  const { client, workspaceId } = useOrbit()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ pageId, body }: { pageId: string | null; body: mail.BookingPageBody }) => mail.saveBookingPage(client, workspaceId, pageId, body),
    onSettled: () => queryClient.invalidateQueries({ queryKey: mailKeys.bookingPages(workspaceId) }),
  })
}

export function useDeleteBookingPage() {
  const { client, workspaceId } = useOrbit()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (pageId: string) => mail.removeBookingPage(client, workspaceId, pageId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: mailKeys.bookingPages(workspaceId) }),
  })
}

export function useCancelBooking() {
  const { client, workspaceId } = useOrbit()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ bookingId, reason }: { bookingId: string; reason: string }) => mail.cancelBooking(client, workspaceId, bookingId, reason),
    // the calendar shows the bookings too
    onSettled: () => Promise.all([queryClient.invalidateQueries({ queryKey: mailKeys.bookingsAll(workspaceId) }), queryClient.invalidateQueries({ queryKey: keys.calendarRanges(workspaceId) })]),
  })
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/api/client'
import {
  cancelBooking,
  cancelPublicBooking,
  createBookingPage,
  createPublicBooking,
  deleteBookingPage,
  getPublicBooking,
  getPublicBookingPage,
  listBookingPages,
  listBookings,
  updateBookingPage,
} from '@orbit/api/generated/sdk.gen'
import type { BookingPageBody, CreatePublicBookingBody } from '@orbit/api/generated/types.gen'
import { useWorkspace } from '@/features/workspaces/workspaceContext'
import { mailKeys } from './keys'

const useWorkspaceId = () => useWorkspace().workspace.id

// The host's own pages and bookings

export function useBookingPages() {
  const workspaceId = useWorkspaceId()
  return useQuery({
    queryKey: mailKeys.bookingPages(workspaceId),
    queryFn: async () => (await listBookingPages({ client: apiClient, path: { workspace_id: workspaceId }, throwOnError: true })).data,
  })
}

/** The bookings to come, or with `past` the ones that are over or cancelled. */
export function useBookings(past: boolean) {
  const workspaceId = useWorkspaceId()
  return useQuery({
    queryKey: mailKeys.bookings(workspaceId, past),
    queryFn: async () => (await listBookings({ client: apiClient, path: { workspace_id: workspaceId }, query: { past }, throwOnError: true })).data,
  })
}

/** Makes a page, or with `pageId` changes one. */
export function useSaveBookingPage() {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceId()
  return useMutation({
    mutationFn: async ({ pageId, body }: { pageId?: string; body: BookingPageBody }) =>
      pageId
        ? (await updateBookingPage({ client: apiClient, path: { workspace_id: workspaceId, page_id: pageId }, body, throwOnError: true })).data
        : (await createBookingPage({ client: apiClient, path: { workspace_id: workspaceId }, body, throwOnError: true })).data,
    onSettled: () => queryClient.invalidateQueries({ queryKey: mailKeys.bookingPages(workspaceId) }),
  })
}

export function useDeleteBookingPage() {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceId()
  return useMutation({
    mutationFn: async (pageId: string) => {
      await deleteBookingPage({ client: apiClient, path: { workspace_id: workspaceId, page_id: pageId }, throwOnError: true })
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: mailKeys.bookingPages(workspaceId) }),
  })
}

export function useCancelBooking() {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceId()
  return useMutation({
    mutationFn: async ({ bookingId, reason }: { bookingId: string; reason: string }) =>
      (await cancelBooking({ client: apiClient, path: { workspace_id: workspaceId, booking_id: bookingId }, body: { reason }, throwOnError: true })).data,
    onSettled: () => queryClient.invalidateQueries({ queryKey: mailKeys.bookingsAll(workspaceId) }),
  })
}

// The public side: a guest has no session and no workspace

const pageKey = (slug: string) => ['public-booking-page', slug] as const
const bookingKey = (token: string) => ['public-booking', token] as const

export function usePublicBookingPage(slug: string) {
  return useQuery({
    queryKey: pageKey(slug),
    queryFn: async () => (await getPublicBookingPage({ client: apiClient, path: { slug }, throwOnError: true })).data,
    retry: false,
  })
}

export function useCreatePublicBooking(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: CreatePublicBookingBody) => (await createPublicBooking({ client: apiClient, path: { slug }, body, throwOnError: true })).data,
    // the time is taken now, by this guest or by another one
    onSettled: () => queryClient.invalidateQueries({ queryKey: pageKey(slug) }),
  })
}

export function usePublicBooking(token: string) {
  return useQuery({
    queryKey: bookingKey(token),
    queryFn: async () => (await getPublicBooking({ client: apiClient, path: { token }, throwOnError: true })).data,
    retry: false,
  })
}

export function useCancelPublicBooking(token: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (reason: string) => (await cancelPublicBooking({ client: apiClient, path: { token }, body: { reason }, throwOnError: true })).data,
    onSuccess: (booking) => queryClient.setQueryData(bookingKey(token), booking),
  })
}

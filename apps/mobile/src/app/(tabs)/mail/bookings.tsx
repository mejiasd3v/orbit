import * as Clipboard from 'expo-clipboard'
import { router } from 'expo-router'
import { useState } from 'react'
import { ScrollView, Share, View } from 'react-native'

import { BookingPageForm } from '../../../components/mail/BookingPageForm'
import { Dialog } from '../../../components/settings/Dialog'
import { Badge, Note, OptionHint, RowText, Segmented, SettingsCard, Toggle } from '../../../components/settings/Shell'
import { bookingTime } from '../../../data/bookings'
import type { Booking, BookingPage } from '../../../data/mail-api'
import { notReadyText } from '../../../data/mail-compose'
import { mailProblem } from '../../../data/mail-settings'
import { useBookingPages, useBookings, useCancelBooking, useDeleteBookingPage, useSaveBookingPage } from '../../../hooks/bookings'
import { useTimeZone } from '../../../hooks/calendar'
import { confirmAction } from '../../../hooks/chat'
import { useFromAddresses } from '../../../hooks/mail'
import { Button, EmptyState, HeaderTitle, IconButton, Input, PaneHeader, PullRefresh, SafeAreaView, Text } from '../../../ui'

/** The web's Bookings page at phone size: the member's booking pages and the times guests booked. */
export default function BookingsScreen() {
  const pages = useBookingPages()
  const [past, setPast] = useState(false)
  const bookings = useBookings(past)
  const [editing, setEditing] = useState<{ page?: BookingPage } | null>(null)
  const [cancelling, setCancelling] = useState<Booking | null>(null)
  return (
    <SafeAreaView edges={['left', 'right']} className="flex-1 bg-background">
      <PaneHeader className="gap-1 px-2">
        <IconButton icon="back" label="Back to mail" onPress={() => (router.canGoBack() ? router.back() : router.replace('/mail'))} />
        <HeaderTitle>Bookings</HeaderTitle>
      </PaneHeader>
      <ScrollView contentContainerClassName="gap-6 px-4 pt-4 pb-8" refreshControl={<PullRefresh onRefresh={() => Promise.all([pages.refetch(), bookings.refetch()])} />}>
        <SettingsCard
          title="Booking pages"
          description="Share a link, and people without an account pick a free time. They get a calendar invitation from your address."
          actions={<Button label="New page" icon="plus" size="sm" onPress={() => setEditing({})} />}
          flush
        >
          <ListState query={pages} loading="Loading booking pages…" failed="The booking pages could not be loaded." />
          {pages.data?.length === 0 ? <EmptyState icon="calendar" title="No booking pages yet" /> : null}
          {pages.data?.map((page, index) => <PageRow key={page.id} page={page} first={index === 0} onEdit={() => setEditing({ page })} />)}
        </SettingsCard>
        <SettingsCard title="Booked times" flush>
          <View className="p-3">
            <Segmented
              label="Show"
              value={past ? 'past' : 'upcoming'}
              options={[
                { value: 'upcoming', label: 'Upcoming' },
                { value: 'past', label: 'Past and cancelled' },
              ]}
              onChange={(value) => setPast(value === 'past')}
            />
          </View>
          <ListState query={bookings} loading="Loading bookings…" failed="The bookings could not be loaded." />
          {bookings.data?.length === 0 ? <EmptyState icon="calendar" title={past ? 'Nothing here yet' : 'No upcoming bookings'} /> : null}
          {bookings.data?.map((booking) => <BookingRow key={booking.id} booking={booking} onCancel={() => setCancelling(booking)} />)}
        </SettingsCard>
      </ScrollView>
      {editing ? <BookingPageForm page={editing.page} onClose={() => setEditing(null)} /> : null}
      {cancelling ? <CancelBookingForm booking={cancelling} onClose={() => setCancelling(null)} /> : null}
    </SafeAreaView>
  )
}

/** A card's list that loads, or that could not load. */
function ListState({ query, loading, failed }: { query: { data?: unknown; isError: boolean; error: unknown; refetch: () => Promise<unknown> }; loading: string; failed: string }) {
  if (query.data) return null
  return (
    <View className="items-start gap-2 p-4">
      {query.isError ? (
        <>
          <Note error>{mailProblem(query.error, failed)}</Note>
          <Button label="Retry" size="sm" variant="ghost" onPress={() => void query.refetch()} />
        </>
      ) : (
        <Note loading>{loading}</Note>
      )}
    </View>
  )
}

function PageRow({ page, first, onEdit }: { page: BookingPage; first: boolean; onEdit: () => void }) {
  const save = useSaveBookingPage()
  const remove = useDeleteBookingPage()
  const address = useFromAddresses().data?.find((entry) => entry.address_id === page.address_id)
  const [copied, setCopied] = useState(false)
  const removePage = async () => {
    if (await confirmAction(`Delete ${page.title}?`, 'Its link stops working. The times booked already stay.', 'Delete')) remove.mutate(page.id)
  }
  return (
    <View className={`gap-2.5 border-border px-4 py-3 ${first ? '' : 'border-t'}`}>
      <View className="flex-row items-center gap-3">
        <RowText title={page.title} subtitle={`${page.duration_minutes} min · ${page.address}`} />
        <Toggle label={`${page.title}: takes bookings`} value={page.active} disabled={save.isPending} onChange={(active) => save.mutate({ pageId: page.id, body: { active } })} />
      </View>
      {address?.ready === 'not_ready' ? <OptionHint error>{`Guests see no times. ${notReadyText(address.not_ready_reason)}`}</OptionHint> : null}
      <View className="flex-row flex-wrap gap-2">
        <Button label={copied ? 'Copied' : 'Copy link'} icon="copy" size="sm" variant="outline" disabled={!page.active} onPress={() => void Clipboard.setStringAsync(page.url).then(setCopied, () => setCopied(false))} />
        <Button label="Share" icon="send" size="sm" variant="outline" disabled={!page.active} onPress={() => void Share.share({ message: page.url })} />
        <Button label="Change" size="sm" variant="ghost" onPress={onEdit} />
        <Button label="Delete" size="sm" variant="destructive" loading={remove.isPending} onPress={() => void removePage()} />
      </View>
      {save.isError ? <Note error>{mailProblem(save.error, 'The change could not be saved.')}</Note> : null}
      {remove.isError ? <Note error>{mailProblem(remove.error, 'The booking page could not be deleted.')}</Note> : null}
    </View>
  )
}

function BookingRow({ booking, onCancel }: { booking: Booking; onCancel: () => void }) {
  const timeZone = useTimeZone()
  const cancelled = booking.status === 'cancelled'
  const upcoming = !cancelled && new Date(booking.starts_at) > new Date()
  const threadId = booking.thread_id
  return (
    <View className="gap-1 border-t border-border px-4 py-3">
      <Text className="font-noto-medium text-[13px] leading-[18px]">{bookingTime(booking.starts_at, booking.ends_at, timeZone)}</Text>
      {cancelled ? (
        <View className="flex-row">
          <Badge tone="secondary" label={`Cancelled by ${booking.cancelled_by === 'guest' ? 'the guest' : 'you'}`} />
        </View>
      ) : null}
      <Text className="text-[12px] leading-[17px] text-muted-foreground">{`${booking.title} · ${booking.guest_name} <${booking.guest_email}>`}</Text>
      {booking.note ? <Text className="text-[12px] leading-[17px]">{booking.note}</Text> : null}
      {booking.cancel_reason ? <Text className="text-[12px] leading-[17px] text-muted-foreground">{`Reason: ${booking.cancel_reason}`}</Text> : null}
      {threadId || upcoming ? (
        <View className="flex-row gap-2 pt-1">
          {threadId ? <Button label="Open mail" size="sm" variant="outline" onPress={() => router.push(`/mail/${threadId}`)} /> : null}
          {upcoming ? <Button label="Cancel" size="sm" variant="destructive" onPress={onCancel} /> : null}
        </View>
      ) : null}
    </View>
  )
}

function CancelBookingForm({ booking, onClose }: { booking: Booking; onClose: () => void }) {
  const cancel = useCancelBooking()
  const [reason, setReason] = useState('')
  const close = () => {
    if (!cancel.isPending) onClose()
  }
  return (
    <Dialog
      visible
      title="Cancel this booking?"
      description={`${booking.guest_name} gets a mail that takes it out of their calendar.`}
      onClose={close}
      footer={
        <>
          <Button label="Keep it" variant="outline" disabled={cancel.isPending} onPress={close} />
          <Button label="Cancel booking" variant="destructive" loading={cancel.isPending} onPress={() => cancel.mutate({ bookingId: booking.id, reason: reason.trim() }, { onSuccess: onClose })} />
        </>
      }
    >
      <Input label="Reason (optional)" value={reason} onChangeText={setReason} maxLength={500} multiline placeholder="The guest reads this" />
      {cancel.isError ? <Note error>{mailProblem(cancel.error, 'The booking was not cancelled.')}</Note> : null}
    </Dialog>
  )
}

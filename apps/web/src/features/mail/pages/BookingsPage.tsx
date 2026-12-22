import { useId, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Add, ArrowLeft, Calendar } from 'reicon-react'
import type { Booking, BookingPage } from '@orbit/api/generated/types.gen'
import { confirmAction } from '@/components/common/confirmAction'
import { EmptyState } from '@/components/common/EmptyState'
import { Modal } from '@/components/common/Modal'
import { Pane, PaneHeader, PaneTitle } from '@/components/common/Pane'
import { SettingsCard } from '@/components/common/SettingsCard'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DialogClose, DialogFooter } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { writeClipboard } from '@/lib/clipboard'
import { useBookingPages, useBookings, useCancelBooking, useDeleteBookingPage, useSaveBookingPage } from '@/features/mail/api/bookings'
import { useFromAddresses, useMailCounts, useMailMe, useOutbound } from '@/features/mail/api/queries'
import { bookingTime } from '@/features/mail/bookingLib'
import { BookingPageForm } from '@/features/mail/components/BookingPageForm'
import { FolderRail } from '@/features/mail/components/FolderRail'
import { notReadyText } from '@/features/mail/compose/composeLib'
import { useNewEmail } from '@/features/mail/compose/useComposerDock'
import { useMailTimeZone } from '@/features/mail/compose/useMailTimeZone'
import { mailThreadPath, problemText } from '@/features/mail/mailLib'

/** `/mail/bookings`: the member's booking pages and the times guests booked. */
export function BookingsPage() {
  const me = useMailMe()
  const counts = useMailCounts()
  const outbox = useOutbound('outbox')
  const newEmail = useNewEmail()
  const mailboxes = me.data?.mailboxes ?? []
  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background">
      <FolderRail view={null} mailboxes={mailboxes} labels={me.data?.labels ?? []} counts={counts.data} showOutbox={(outbox.data?.length ?? 0) > 0} onCompose={mailboxes.length > 0 ? () => void newEmail() : undefined} />
      <Pane className="border-l max-[899px]:border-l-0">
        <PaneHeader>
          <Button variant="ghost" size="icon-sm" className="hidden text-muted-foreground/70 max-[899px]:inline-flex" aria-label="Back to mail" render={<Link to="/mail" />}><ArrowLeft className="size-4" /></Button>
          <PaneTitle render={<h1 />}>Bookings</PaneTitle>
        </PaneHeader>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mx-auto grid max-w-3xl gap-4">
            <PagesCard />
            <BookingsCard />
          </div>
        </div>
      </Pane>
    </div>
  )
}

function PagesCard() {
  const pages = useBookingPages()
  const [editing, setEditing] = useState<BookingPage | 'new' | null>(null)
  return (
    <>
      <SettingsCard
        title="Booking pages"
        description="Share a link, and people without an account pick a free time. They get a calendar invitation from your address. Type ; in a message to insert a link."
        actions={<Button type="button" size="sm" onClick={() => setEditing('new')}><Add />New page</Button>}
        flush
      >
        {pages.isPending ? <p role="status" className="m-0 p-4 text-sm text-muted-foreground">Loading booking pages…</p> : null}
        {pages.isError ? <p role="alert" className="m-0 p-4 text-sm text-destructive">{problemText(pages.error, 'The booking pages could not be loaded.')}</p> : null}
        {pages.data?.length === 0 ? <EmptyState icon={Calendar} size="sm" title="No booking pages yet" /> : null}
        <ul className="m-0 flex list-none flex-col divide-y p-0">
          {pages.data?.map((page) => <PageRow key={page.id} page={page} onEdit={() => setEditing(page)} />)}
        </ul>
      </SettingsCard>
      {editing ? <BookingPageForm page={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} /> : null}
    </>
  )
}

function PageRow({ page, onEdit }: { page: BookingPage; onEdit: () => void }) {
  const save = useSaveBookingPage()
  const remove = useDeleteBookingPage()
  const address = useFromAddresses().data?.find((entry) => entry.address_id === page.address_id)

  async function removePage() {
    if (!(await confirmAction({ title: `Delete ${page.title}?`, description: 'Its link stops working. The times booked already stay.', confirmLabel: 'Delete', danger: true }))) return
    remove.mutate(page.id, { onError: (error) => toast.error(problemText(error, 'The booking page could not be deleted.')) })
  }
  const copy = () => void writeClipboard(page.url).then(() => toast('Link copied'), () => toast.error('Could not copy to the clipboard.'))

  return (
    <li data-slot="booking-page-row" className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <Switch
        checked={page.active}
        disabled={save.isPending}
        aria-label={`${page.title}: takes bookings`}
        onCheckedChange={(active) => save.mutate({ pageId: page.id, body: { active } }, { onError: (error) => toast.error(problemText(error, 'The change could not be saved.')) })}
      />
      <div className="flex min-w-0 flex-1 basis-52 flex-col gap-0.5">
        <span className="truncate text-[0.8125rem] font-medium text-foreground">{page.title}</span>
        <span className="truncate text-xs text-muted-foreground">{page.duration_minutes} min · {page.address}</span>
        {address?.ready === 'not_ready' ? <span className="text-xs text-destructive">Guests see no times. {notReadyText(address.not_ready_reason)}</span> : null}
      </div>
      <Button type="button" variant="outline" size="sm" disabled={!page.active} onClick={copy}>Copy link</Button>
      <Button type="button" variant="ghost" size="sm" onClick={onEdit}>Change</Button>
      <Button type="button" variant="ghost" size="sm" className="text-destructive" disabled={remove.isPending} onClick={() => void removePage()}>Delete</Button>
    </li>
  )
}

const TOGGLE_ITEM = 'h-7 px-2 text-xs font-normal text-muted-foreground aria-pressed:text-foreground'

function BookingsCard() {
  const [past, setPast] = useState(false)
  const bookings = useBookings(past)
  const [cancelling, setCancelling] = useState<Booking | null>(null)
  return (
    <>
      <SettingsCard
        title="Booked times"
        actions={
          <ToggleGroup aria-label="Show" variant="outline" size="sm" spacing={0} value={[past ? 'past' : 'upcoming']} onValueChange={(value: string[]) => { if (value[0]) setPast(value[0] === 'past') }}>
            <ToggleGroupItem value="upcoming" className={TOGGLE_ITEM}>Upcoming</ToggleGroupItem>
            <ToggleGroupItem value="past" className={TOGGLE_ITEM}>Past and cancelled</ToggleGroupItem>
          </ToggleGroup>
        }
        flush
      >
        {bookings.isPending ? <p role="status" className="m-0 p-4 text-sm text-muted-foreground">Loading bookings…</p> : null}
        {bookings.isError ? <p role="alert" className="m-0 p-4 text-sm text-destructive">{problemText(bookings.error, 'The bookings could not be loaded.')}</p> : null}
        {bookings.data?.length === 0 ? <EmptyState icon={Calendar} size="sm" title={past ? 'Nothing here yet' : 'No upcoming bookings'} /> : null}
        <ul className="m-0 flex list-none flex-col divide-y p-0">
          {bookings.data?.map((booking) => <BookingRow key={booking.id} booking={booking} onCancel={() => setCancelling(booking)} />)}
        </ul>
      </SettingsCard>
      {cancelling ? <CancelBookingForm booking={cancelling} onClose={() => setCancelling(null)} /> : null}
    </>
  )
}

function BookingRow({ booking, onCancel }: { booking: Booking; onCancel: () => void }) {
  const zone = useMailTimeZone()
  const cancelled = booking.status === 'cancelled'
  const upcoming = !cancelled && new Date(booking.starts_at) > new Date()
  return (
    <li data-slot="booking-row" className="flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3">
      <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-[0.8125rem] font-medium text-foreground">
          {bookingTime(booking.starts_at, booking.ends_at, zone)}
          {cancelled ? <Badge variant="secondary">Cancelled by {booking.cancelled_by === 'guest' ? 'the guest' : 'you'}</Badge> : null}
        </span>
        <span className="text-xs break-words text-muted-foreground">{booking.title} · {booking.guest_name} &lt;{booking.guest_email}&gt;</span>
        {booking.note ? <p className="m-0 text-xs break-words whitespace-pre-wrap text-foreground">{booking.note}</p> : null}
        {booking.cancel_reason ? <p className="m-0 text-xs break-words whitespace-pre-wrap text-muted-foreground">Reason: {booking.cancel_reason}</p> : null}
      </div>
      {booking.thread_id ? <Button variant="outline" size="sm" render={<Link to={mailThreadPath({ kind: 'folder', folder: 'inbox' }, booking.thread_id)} />}>Open mail</Button> : null}
      {upcoming ? <Button type="button" variant="ghost" size="sm" className="text-destructive" aria-label={`Cancel the booking of ${booking.guest_name}`} onClick={onCancel}>Cancel</Button> : null}
    </li>
  )
}

function CancelBookingForm({ booking, onClose }: { booking: Booking; onClose: () => void }) {
  const id = useId()
  const cancel = useCancelBooking()
  const [reason, setReason] = useState('')
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!cancel.isPending) cancel.mutate({ bookingId: booking.id, reason }, { onSuccess: () => { toast('Booking cancelled'); onClose() } })
  }
  return (
    <Modal title="Cancel this booking?" description={`${booking.guest_name} gets a mail that takes it out of their calendar.`} onClose={onClose} dismissible={!cancel.isPending} className="sm:max-w-md">
      <form className="grid gap-4" onSubmit={submit}>
        <Field>
          <FieldLabel htmlFor={`${id}-reason`}>Reason (optional)</FieldLabel>
          <Textarea id={`${id}-reason`} maxLength={500} rows={3} placeholder="The guest reads this" value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
        {cancel.error ? <p role="alert" className="text-sm text-destructive">{problemText(cancel.error, 'The booking was not cancelled.')}</p> : null}
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>Keep it</DialogClose>
          <Button type="submit" variant="destructive" disabled={cancel.isPending}>{cancel.isPending ? 'Cancelling…' : 'Cancel booking'}</Button>
        </DialogFooter>
      </form>
    </Modal>
  )
}

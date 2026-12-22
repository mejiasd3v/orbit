import { useId, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import { ApiProblem } from '@orbit/api/problem'
import type { PublicBooking } from '@orbit/api/generated/types.gen'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { AuthCard } from '@/features/auth/components/AuthForm'
import { AuthMessage } from '@/features/auth/components/AuthMessage'
import { useCancelPublicBooking, usePublicBooking } from '@/features/mail/api/bookings'
import { bookingTime } from '@/features/mail/bookingLib'
import { LocationText } from '@/components/common/LocationText'
import { problemText } from '@/features/mail/mailLib'

/** `/booking/:token`: the link of the confirmation, where the guest sees the booking and cancels it. */
export function GuestBookingPage() {
  const token = useParams().token ?? ''
  const booking = usePublicBooking(token)
  if (booking.data) return <GuestBooking token={token} booking={booking.data} />
  if (booking.isPending) return <AuthMessage title="Loading your booking" detail="One moment." />
  const missing = booking.error instanceof ApiProblem && booking.error.status === 404
  return missing
    ? <AuthMessage title="This booking does not exist" detail="Open the link from the email again." />
    : <AuthMessage title="Your booking could not be loaded" detail={problemText(booking.error, 'Check your connection and try again.')} />
}

function GuestBooking({ token, booking }: { token: string; booking: PublicBooking }) {
  const id = useId()
  const cancel = useCancelPublicBooking(token)
  const [reason, setReason] = useState('')
  const cancelled = booking.status === 'cancelled'
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!cancel.isPending) cancel.mutate(reason)
  }
  return (
    <AuthCard>
      <h1 className="mb-1 text-xl font-semibold">{cancelled ? 'This booking is cancelled' : 'Your booking'}</h1>
      <div className="grid gap-1 text-[0.8125rem]">
        <strong className="font-semibold break-words">{booking.title}{booking.host_name ? ` with ${booking.host_name}` : ''}</strong>
        <span className={cancelled ? 'text-muted-foreground line-through' : undefined}>{bookingTime(booking.starts_at, booking.ends_at, booking.timezone)} ({booking.timezone.replaceAll('_', ' ')})</span>
        {cancelled ? null : <LocationText location={booking.location} />}
      </div>
      {booking.can_cancel ? (
        <form className="mt-5 grid gap-4 border-t pt-5" onSubmit={submit}>
          <Field>
            <FieldLabel htmlFor={`${id}-reason`}>Reason (optional)</FieldLabel>
            <Textarea id={`${id}-reason`} maxLength={500} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} />
          </Field>
          {cancel.error ? <p role="alert" className="text-[0.8125rem] text-destructive">{problemText(cancel.error, 'The booking was not cancelled. Check your connection and try again.')}</p> : null}
          <Button type="submit" variant="destructive" disabled={cancel.isPending}>{cancel.isPending ? 'Cancelling…' : 'Cancel booking'}</Button>
          {booking.booking_path ? <p className="text-[0.8125rem] text-muted-foreground">To move it, cancel it first, then pick another time.</p> : null}
        </form>
      ) : null}
      {cancelled && booking.booking_path ? <Button className="mt-5" render={<Link to={booking.booking_path} />}>Pick another time</Button> : null}
    </AuthCard>
  )
}

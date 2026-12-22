import { useId, useState, type FormEvent } from 'react'
import { useParams } from 'react-router'
import { ArrowLeft, Clock } from 'reicon-react'
import { ApiProblem } from '@orbit/api/problem'
import type { PublicBookingPage as PageData } from '@orbit/api/generated/types.gen'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { AuthCard } from '@/features/auth/components/AuthForm'
import { AuthMessage } from '@/features/auth/components/AuthMessage'
import { TimeZonePicker } from '@/features/profile/components/TimeZonePicker'
import { currentTimeZone } from '@/features/profile/profileLib'
import { useCreatePublicBooking, usePublicBookingPage } from '@/features/mail/api/bookings'
import { bookingTime, calendarDay, dayDate, slotsByDay, slotTime } from '@/features/mail/bookingLib'
import { problemText } from '@/features/mail/mailLib'
import { LocationText } from '@/components/common/LocationText'

/** `/book/:slug`: a guest without an account picks a free time. */
export function PublicBookingPage() {
  const slug = useParams().slug ?? ''
  const page = usePublicBookingPage(slug)
  if (page.data) return <Book key={slug} slug={slug} page={page.data} />
  if (page.isPending) return <AuthMessage title="Loading free times" detail="One moment." />
  const missing = page.error instanceof ApiProblem && page.error.status === 404
  return missing
    ? <AuthMessage title="This booking page is not available" detail="It may be turned off or deleted. Ask the person who sent you the link." />
    : <AuthMessage title="The page could not be loaded" detail={problemText(page.error, 'Check your connection and try again.')} />
}

function Book({ slug, page }: { slug: string; page: PageData }) {
  const id = useId()
  const book = useCreatePublicBooking(slug)
  const [zone, setZone] = useState(() => currentTimeZone() ?? page.timezone)
  const [pickedDay, setDay] = useState<string | null>(null)
  const [slot, setSlot] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [note, setNote] = useState('')
  const byDay = slotsByDay(page.slots, zone)
  const allDays = [...byDay.keys()]
  // the first day with a free time, until the guest picks one; a day another zone does not have falls back to it
  const day = pickedDay && byDay.has(pickedDay) ? pickedDay : (allDays[0] ?? null)
  const endOf = (start: string) => new Date(new Date(start).getTime() + page.duration_minutes * 60_000).toISOString()

  if (book.data) {
    return (
      <AuthCard>
        <h1 className="mb-1 text-xl font-semibold">You are booked</h1>
        <p className="text-[0.8125rem] leading-[1.6] text-muted-foreground">An invitation is on its way to {email}. It has a link to cancel.</p>
        <div className="mt-4 grid gap-1 text-[0.8125rem]">
          <strong className="font-semibold">{book.data.title} with {book.data.host_name}</strong>
          <span>{bookingTime(book.data.starts_at, book.data.ends_at, zone)} ({zone.replaceAll('_', ' ')})</span>
          <LocationText location={book.data.location} />
        </div>
      </AuthCard>
    )
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!slot || book.isPending) return
    book.mutate(
      { starts_at: slot, name: name.trim(), email: email.trim(), timezone: zone, note },
      // somebody else was faster: back to the times, which load again
      { onError: (error) => { if (error instanceof ApiProblem && error.code === 'slot_taken') setSlot(null) } },
    )
  }

  return (
    <AuthCard className="w-[min(100%,680px)]">
      <header className="grid gap-1">
        <span className="text-[0.8125rem] text-muted-foreground">{page.host_name}</span>
        <h1 className="text-xl font-semibold break-words">{page.title}</h1>
        <span className="flex items-center gap-1.5 text-[0.8125rem] text-muted-foreground"><Clock className="size-4" />{page.duration_minutes} minutes</span>
        {page.description ? <p className="mt-2 text-[0.8125rem] leading-[1.6] break-words whitespace-pre-wrap">{page.description}</p> : null}
      </header>
      {book.error ? <p role="alert" className="mt-4 text-[0.8125rem] text-destructive">{problemText(book.error, 'The time was not booked. Check your connection and try again.')}</p> : null}
      {slot ? (
        <form className="mt-5 grid gap-4 border-t pt-5" onSubmit={submit}>
          <div className="flex items-center gap-2 text-[0.8125rem] font-medium">
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Choose another time" onClick={() => setSlot(null)}><ArrowLeft className="size-4" /></Button>
            {bookingTime(slot, endOf(slot), zone)}
          </div>
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>Your name</FieldLabel>
            <Input id={`${id}-name`} required maxLength={80} autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-email`}>Your email</FieldLabel>
            <Input id={`${id}-email`} type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-note`}>Note for {page.host_name} (optional)</FieldLabel>
            <Textarea id={`${id}-note`} maxLength={1000} rows={3} value={note} onChange={(event) => setNote(event.target.value)} />
          </Field>
          <Button type="submit" size="lg" disabled={book.isPending}>{book.isPending ? 'Booking…' : 'Book this time'}</Button>
        </form>
      ) : day ? (
        <div className="mt-5 grid gap-6 border-t pt-5 sm:grid-cols-[auto_1fr]">
          <div className="grid content-start gap-4">
            <Calendar
              mode="single"
              className="bg-transparent p-0 [--cell-size:--spacing(9)]"
              weekStartsOn={1}
              selected={dayDate(day)}
              defaultMonth={dayDate(day)}
              startMonth={dayDate(allDays[0])}
              endMonth={dayDate(allDays[allDays.length - 1])}
              disabled={(date) => !byDay.has(calendarDay(date))}
              onSelect={(date) => { if (date) setDay(calendarDay(date)) }}
            />
            <Field>
              <FieldLabel htmlFor={`${id}-zone`}>Time zone</FieldLabel>
              <TimeZonePicker required id={`${id}-zone`} value={zone} onChange={setZone} />
            </Field>
          </div>
          <div className="grid content-start gap-2">
            <h2 className="text-[0.8125rem] font-medium">{new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(dayDate(day))}</h2>
            <div className="grid max-h-80 grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2 overflow-y-auto p-0.5">
              {byDay.get(day)?.map((start) => <Button key={start} type="button" variant="outline" onClick={() => setSlot(start)}>{slotTime(start, zone)}</Button>)}
            </div>
          </div>
        </div>
      ) : (
        <p className="mt-5 border-t pt-5 text-[0.8125rem] text-muted-foreground">There are no free times at the moment. Try again later.</p>
      )}
    </AuthCard>
  )
}

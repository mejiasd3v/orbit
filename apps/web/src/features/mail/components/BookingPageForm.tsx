import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Add, Xmark } from 'reicon-react'
import type { BookingHours, BookingPage } from '@orbit/api/generated/types.gen'
import { InfoTip } from '@/components/common/InfoTip'
import { Modal } from '@/components/common/Modal'
import { Tip } from '@/components/common/Tip'
import { Button } from '@/components/ui/button'
import { DialogClose, DialogFooter } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { TimeZonePicker } from '@/features/profile/components/TimeZonePicker'
import { useSaveBookingPage } from '@/features/mail/api/bookings'
import { useFromAddresses } from '@/features/mail/api/queries'
import { BOOKING_DAYS, hoursProblem, toggleDay } from '@/features/mail/bookingLib'
import { useMailTimeZone } from '@/features/mail/compose/useMailTimeZone'
import { problemText } from '@/features/mail/mailLib'

const OFFICE_HOURS: BookingHours[] = [1, 2, 3, 4, 5].map((day) => ({ day, start: '09:00', end: '17:00' }))

const duration = (minutes: number) => {
  const [unit, size] = minutes >= 1440 && minutes % 1440 === 0 ? ['day', 1440] : minutes >= 60 && minutes % 60 === 0 ? ['hour', 60] : ['minute', 1]
  const amount = minutes / Number(size)
  return `${amount} ${unit}${amount === 1 ? '' : 's'}`
}
const orNone = (minutes: number) => (minutes === 0 ? 'None' : duration(minutes))
const days = (amount: number) => `${amount} day${amount === 1 ? '' : 's'}`

/** A number from a short list. A value set elsewhere (the API, MCP) that is not in the list is offered too. */
function NumberSelect({ label, tip, value, options, text, onChange }: { label: string; tip?: string; value: number; options: number[]; text: (value: number) => string; onChange: (value: number) => void }) {
  const items = [...new Set([...options, value])].sort((a, b) => a - b).map((option) => ({ value: String(option), label: text(option) }))
  return (
    <Field>
      <FieldLabel>{label}{tip ? <InfoTip text={tip} /> : null}</FieldLabel>
      <Select items={items} value={String(value)} onValueChange={(next) => onChange(Number(next))}>
        <SelectTrigger aria-label={label} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
  )
}

/** A new booking page, or with `page` a change of one. */
export function BookingPageForm({ page, onClose }: { page?: BookingPage; onClose: () => void }) {
  const id = useId()
  const save = useSaveBookingPage()
  const addresses = useFromAddresses()
  const myZone = useMailTimeZone()
  const [title, setTitle] = useState(page?.title ?? '')
  const [description, setDescription] = useState(page?.description ?? '')
  const [location, setLocation] = useState(page?.location ?? '')
  const [pickedAddress, setAddress] = useState(page?.address_id)
  const [timezone, setTimezone] = useState(page?.timezone ?? myZone)
  const [hours, setHours] = useState(page?.hours ?? OFFICE_HOURS)
  const [minutes, setMinutes] = useState(page?.duration_minutes ?? 30)
  const [buffer, setBuffer] = useState(page?.buffer_minutes ?? 0)
  const [notice, setNotice] = useState(page?.notice_minutes ?? 240)
  const [horizon, setHorizon] = useState(page?.horizon_days ?? 30)
  const list = addresses.data ?? []
  // a page of a new user starts on an address that can send
  const addressId = pickedAddress ?? (list.find((address) => address.ready === 'ready') ?? list[0])?.address_id
  const problem = hoursProblem(hours)

  function submit(event: FormEvent) {
    event.preventDefault()
    if (save.isPending || problem || !title.trim() || !addressId) return
    const body = {
      title: title.trim(), description, location, address_id: addressId, timezone, hours,
      duration_minutes: minutes, buffer_minutes: buffer, notice_minutes: notice, horizon_days: horizon,
    }
    save.mutate({ pageId: page?.id, body }, { onSuccess: () => { toast(page ? 'Booking page saved' : 'Booking page created'); onClose() } })
  }

  return (
    <Modal title={page ? `Change ${page.title}` : 'New booking page'} onClose={onClose} dismissible={!save.isPending}>
      <form className="grid gap-4" onSubmit={submit}>
        <Field>
          <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
          <Input id={`${id}-title`} required maxLength={120} autoComplete="off" placeholder="Intro call" value={title} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-location`}>Location <InfoTip text="A meeting link, a phone number or a place. Guests see it once they have booked." /></FieldLabel>
          <Input id={`${id}-location`} maxLength={500} autoComplete="off" placeholder="https://meet.example.com/ann" value={location} onChange={(event) => setLocation(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-description`}>Description</FieldLabel>
          <Textarea id={`${id}-description`} maxLength={2000} rows={3} value={description} onChange={(event) => setDescription(event.target.value)} />
        </Field>
        {list.length > 1 ? (
          <Field>
            <FieldLabel>Send from <InfoTip text="Confirmations go from this address, and the answers of guests arrive in its mailbox. Everyone who reads that mailbox can open the guest's link to cancel." /></FieldLabel>
            <Select items={list.map((address) => ({ value: address.address_id, label: address.address }))} value={addressId ?? null} onValueChange={(value) => { if (value) setAddress(value) }}>
              <SelectTrigger aria-label="Send from" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {list.map((address) => <SelectItem key={address.address_id} value={address.address_id}>{address.address}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
        ) : null}
        <div className="grid grid-cols-2 gap-4">
          <NumberSelect label="Duration" value={minutes} options={[15, 30, 45, 60, 90, 120]} text={duration} onChange={setMinutes} />
          <NumberSelect label="Buffer" tip="Free time kept before and after each booking." value={buffer} options={[0, 5, 10, 15, 30, 60]} text={orNone} onChange={setBuffer} />
          <NumberSelect label="Minimum notice" tip="The shortest time between the booking and the meeting." value={notice} options={[0, 60, 240, 720, 1440, 2880]} text={orNone} onChange={setNotice} />
          <NumberSelect label="Open for the next" value={horizon} options={[7, 14, 30, 60]} text={days} onChange={setHorizon} />
        </div>
        <Field>
          <FieldLabel htmlFor={`${id}-zone`}>Time zone</FieldLabel>
          <TimeZonePicker required id={`${id}-zone`} value={timezone} onChange={setTimezone} />
        </Field>
        <fieldset className="m-0 grid gap-1 border-0 p-0">
          <legend className="mb-2 flex items-center gap-1.5 text-sm font-medium">
            Weekly hours <InfoTip text="Orbit hides the times of your other bookings and of the busy events in your Orbit calendar. It does not see calendars outside Orbit." />
          </legend>
          {BOOKING_DAYS.map((name, index) => <DayHours key={name} name={name} day={index + 1} hours={hours} onChange={setHours} />)}
        </fieldset>
        {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
        {addresses.isSuccess && list.length === 0 ? <p role="alert" className="text-sm text-destructive">You have no address to send from yet.</p> : null}
        {save.error ? <p role="alert" className="text-sm text-destructive">{problemText(save.error, 'The booking page was not saved.')}</p> : null}
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
          <Button type="submit" disabled={save.isPending || problem !== null || !title.trim() || !addressId}>{save.isPending ? 'Saving…' : page ? 'Save' : 'Create page'}</Button>
        </DialogFooter>
      </form>
    </Modal>
  )
}

/** One day of the weekly hours: a switch, and its windows (a second one leaves a break). */
function DayHours({ name, day, hours, onChange }: { name: string; day: number; hours: BookingHours[]; onChange: (hours: BookingHours[]) => void }) {
  const windows = hours.flatMap((window, index) => (window.day === day ? [{ window, index }] : []))
  const change = (index: number, part: Partial<BookingHours>) => onChange(hours.map((window, at) => (at === index ? { ...window, ...part } : window)))
  return (
    <div className="flex min-h-9 items-start gap-3">
      <label className="flex h-8 w-32 shrink-0 items-center gap-2 text-[0.8125rem]">
        <Switch checked={windows.length > 0} onCheckedChange={() => onChange(toggleDay(hours, day))} />
        {name}
      </label>
      <div className="grid gap-1">
        {windows.map(({ window, index }, position) => (
          <div key={index} className="flex items-center gap-1.5 text-[0.8125rem] text-muted-foreground">
            <Input type="time" required aria-label={`${name}, start`} className="w-28" value={window.start} onChange={(event) => change(index, { start: event.target.value })} />
            to
            <Input type="time" required aria-label={`${name}, end`} className="w-28" value={window.end} onChange={(event) => change(index, { end: event.target.value })} />
            {position > 0 ? (
              <Tip label="Remove these hours">
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove hours of ${name}`} onClick={() => onChange(hours.filter((_, at) => at !== index))}><Xmark /></Button>
              </Tip>
            ) : windows.length < 4 ? (
              <Tip label="Add hours">
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Add hours to ${name}`} onClick={() => onChange([...hours, { day, start: '18:00', end: '20:00' }])}><Add /></Button>
              </Tip>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  )
}

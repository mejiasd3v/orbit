import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { addDays, localDay } from '@orbit/database/dates'
import type { CalendarEvent, CalendarRepeat } from '@orbit/api/generated/types.gen'
import { InfoTip } from '@/components/common/InfoTip'
import { Modal } from '@/components/common/Modal'
import { UserAvatarStack } from '@/components/common/UserAvatar'
import { Button } from '@/components/ui/button'
import { DialogClose, DialogFooter } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { problemText } from '@/features/mail/mailLib'
import { useTeamMembers } from '@/features/workspaces/api'
import { useWorkspace } from '@/features/workspaces/workspaceContext'
import { useCalendars, useSaveEvent } from '../api'
import { clockOf, instantOf, reminderText, repeatText } from '../calendarLib'

/** Where a new event starts; without `time` it is a whole day. */
export interface NewEvent { day: string; time?: string }

const REPEATS: { value: string; label: string; repeat: Pick<CalendarRepeat, 'every' | 'interval'> | null }[] = [
  { value: 'none', label: 'Does not repeat', repeat: null },
  { value: 'day', label: 'Every day', repeat: { every: 'day', interval: 1 } },
  { value: 'week', label: 'Every week', repeat: { every: 'week', interval: 1 } },
  { value: 'week2', label: 'Every 2 weeks', repeat: { every: 'week', interval: 2 } },
  { value: 'month', label: 'Every month', repeat: { every: 'month', interval: 1 } },
  { value: 'year', label: 'Every year', repeat: { every: 'year', interval: 1 } },
]
const CUSTOM = 'custom'
/** The choice a repeat is; one set elsewhere (several weekdays, every 3 months) stays as it is under its own name. */
const repeatChoice = (repeat: CalendarRepeat | null) =>
  !repeat ? 'none' : ((repeat.days.length > 1 ? undefined : REPEATS.find((choice) => choice.repeat?.every === repeat.every && choice.repeat.interval === repeat.interval))?.value ?? CUSTOM)

const TIMED_REMINDERS = [0, 5, 10, 30, 60, 1440]
const DAY_REMINDERS = [-540, 900, 2340]

function Choice({ label, items, value, onChange }: { label: string; items: { value: string; label: string }[]; value: string; onChange: (value: string) => void }) {
  return (
    <Select items={items} value={value} onValueChange={(next) => { if (next !== null) onChange(next) }}>
      <SelectTrigger aria-label={label} className="w-full"><SelectValue /></SelectTrigger>
      <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>
  )
}

/** A new event, or a change of one (`onlyThis`: just that occurrence, which cannot repeat). */
export function EventForm({ start, event, onlyThis = false, timeZone, onClose }: { start: NewEvent; event?: CalendarEvent; onlyThis?: boolean; timeZone: string; onClose: () => void }) {
  const id = useId()
  const { workspace } = useWorkspace()
  const save = useSaveEvent()
  const calendars = useCalendars().data ?? []
  const members = useTeamMembers(workspace.id).data ?? []
  // an event that repeats keeps its hour in its own zone, so its times are changed in that zone
  const zone = event?.repeat && !event.all_day ? event.timezone : timeZone
  const from = event ? Date.parse(event.starts_at) : Date.parse(instantOf(start.day, start.time ?? '09:00', zone))
  const to = event ? Date.parse(event.ends_at) : from + 3_600_000
  const dayOf = (ms: number) => (event?.all_day ? new Date(ms).toISOString().slice(0, 10) : localDay(ms, zone))
  const [title, setTitle] = useState(event?.title ?? '')
  const [allDay, setAllDay] = useState(event ? event.all_day : start.time === undefined)
  const [startDay, setStartDay] = useState(event ? dayOf(from) : start.day)
  const [endDay, setEndDay] = useState(event ? dayOf(event.all_day ? to - 1 : to) : dayOf(to))
  const [startTime, setStartTime] = useState(event?.all_day ? '09:00' : clockOf(from, zone))
  const [endTime, setEndTime] = useState(event?.all_day ? '10:00' : clockOf(to, zone))
  const [pickedCalendar, setCalendar] = useState(event?.calendar_id)
  const calendarId = pickedCalendar ?? calendars[0]?.id ?? ''
  const [repeats, setRepeats] = useState(repeatChoice(event?.repeat ?? null))
  const [until, setUntil] = useState(event?.repeat?.until ?? '')
  const [reminder, setReminder] = useState<number | null>(event ? (event.reminder_minutes ?? null) : start.time === undefined ? null : 10)
  const [location, setLocation] = useState(event?.location ?? '')
  const [description, setDescription] = useState(event?.description ?? '')
  const [people, setPeople] = useState<string[]>(event?.people.map((person) => person.user_id) ?? [])
  const [busy, setBusy] = useState(event ? event.busy : start.time !== undefined)

  const starts = allDay ? `${startDay}T00:00:00.000Z` : instantOf(startDay || start.day, startTime || '00:00', zone)
  const ends = allDay ? `${endDay ? addDays(endDay, 1) : startDay}T00:00:00.000Z` : instantOf(endDay || start.day, endTime || '00:00', zone)
  const problem = !startDay || !endDay ? 'Choose the days.' : Date.parse(ends) <= Date.parse(starts) ? 'The end must be after the start.' : null

  /** The end moves along with the start, so the event keeps its length. */
  function moveStart(day: string, time: string) {
    if (day && time && startDay && endDay) {
      const moved = Date.parse(`${day}T${time}Z`) - Date.parse(`${startDay}T${startTime}Z`)
      const end = new Date(Date.parse(`${endDay}T${endTime || '00:00'}Z`) + moved).toISOString()
      setEndDay(end.slice(0, 10))
      setEndTime(end.slice(11, 16))
    }
    setStartDay(day)
    setStartTime(time)
  }
  function toggleAllDay(next: boolean) {
    setAllDay(next)
    // the usual meaning of each; both can be changed below
    setBusy(!next)
    setReminder(next ? null : 10)
  }
  function repeat(): CalendarRepeat | null {
    if (repeats === 'none' || onlyThis) return null
    const end = until || null
    if (repeats === CUSTOM && event?.repeat) return { ...event.repeat, until: end }
    const choice = REPEATS.find((entry) => entry.value === repeats)!.repeat!
    // the server adds the weekday of the start
    return { ...choice, days: [], until: end }
  }

  function submit(formEvent: FormEvent) {
    formEvent.preventDefault()
    if (save.isPending || problem || !title.trim()) return
    const body = {
      title: title.trim(), calendar_id: calendarId || null, all_day: allDay, starts_at: starts, ends_at: ends,
      // the reminders of an all-day event follow its own zone, whoever changes it
      timezone: allDay && event?.all_day ? event.timezone : zone, repeat: repeat(),
      reminder_minutes: reminder, location, description, people_ids: people, busy,
    }
    save.mutate({ event, onlyThis, body }, { onSuccess: () => { toast(event ? 'Event saved' : 'Event created'); onClose() } })
  }

  const options = allDay ? DAY_REMINDERS : TIMED_REMINDERS
  const reminders = [...new Set([...options, ...(reminder === null ? [] : [reminder])])].map((minutes) => ({ value: String(minutes), label: reminderText(minutes) }))
  const repeatItems = [...REPEATS, ...(event?.repeat && repeatChoice(event.repeat) === CUSTOM ? [{ value: CUSTOM, label: repeatText({ ...event.repeat, until: null }) }] : [])]
  const picked = members.filter((member) => people.includes(member.id))

  return (
    <Modal title={event ? `Change ${event.title}` : 'New event'} onClose={onClose} dismissible={!save.isPending}>
      <form className="grid gap-4" onSubmit={submit}>
        <Field>
          <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
          <Input id={`${id}-title`} required maxLength={200} autoComplete="off" value={title} onChange={(change) => setTitle(change.target.value)} />
        </Field>
        <label className="flex items-center gap-2 text-sm"><Switch checked={allDay} onCheckedChange={toggleAllDay} />All day</label>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`${id}-start`}>Start</FieldLabel>
            <div className="flex gap-2">
              <Input id={`${id}-start`} type="date" required value={startDay} onChange={(change) => moveStart(change.target.value, startTime)} />
              {allDay ? null : <Input type="time" required aria-label="Start time" className="w-28 shrink-0" value={startTime} onChange={(change) => moveStart(startDay, change.target.value)} />}
            </div>
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-end`}>End</FieldLabel>
            <div className="flex gap-2">
              <Input id={`${id}-end`} type="date" required min={startDay} value={endDay} onChange={(change) => setEndDay(change.target.value)} />
              {allDay ? null : <Input type="time" required aria-label="End time" className="w-28 shrink-0" value={endTime} onChange={(change) => setEndTime(change.target.value)} />}
            </div>
          </Field>
        </div>
        {zone !== timeZone ? <p className="m-0 text-xs text-muted-foreground">Times in {zone.replaceAll('_', ' ')}, the time zone of this event.</p> : null}
        {onlyThis ? null : (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel>Repeat</FieldLabel>
              <Choice label="Repeat" items={repeatItems} value={repeats} onChange={setRepeats} />
            </Field>
            {repeats === 'none' ? null : (
              <Field>
                <FieldLabel htmlFor={`${id}-until`}>Last day (optional)</FieldLabel>
                <Input id={`${id}-until`} type="date" min={startDay} value={until} onChange={(change) => setUntil(change.target.value)} />
              </Field>
            )}
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel>Calendar</FieldLabel>
            <Choice label="Calendar" items={calendars.map((calendar) => ({ value: calendar.id, label: calendar.name }))} value={calendarId} onChange={setCalendar} />
          </Field>
          <Field>
            <FieldLabel>Reminder</FieldLabel>
            <Choice label="Reminder" items={[{ value: 'none', label: 'None' }, ...reminders]} value={reminder === null ? 'none' : String(reminder)} onChange={(value) => setReminder(value === 'none' ? null : Number(value))} />
          </Field>
        </div>
        <Field>
          <FieldLabel>People <InfoTip text="They see the event, get a notice, and can say if they are going." /></FieldLabel>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<Button type="button" variant="outline" className="w-full justify-start font-normal" aria-label={picked.length > 0 ? `People: ${picked.map((member) => member.name).join(', ')}` : 'Add people'} />}>
              {picked.length > 0 ? <><UserAvatarStack users={picked} size={18} max={6} /><span className="truncate">{picked.map((member) => member.name).join(', ')}</span></> : <span className="text-muted-foreground">Add people</span>}
            </DropdownMenuTrigger>
            <DropdownMenuContent className="max-h-64 min-w-60">
              {members.map((member) => (
                <DropdownMenuCheckboxItem key={member.id} checked={people.includes(member.id)} closeOnClick={false} onCheckedChange={(on) => setPeople((current) => (on ? [...current, member.id] : current.filter((entry) => entry !== member.id)))}>
                  {member.name}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-location`}>Location</FieldLabel>
          <Input id={`${id}-location`} maxLength={500} autoComplete="off" placeholder="A place or a meeting link" value={location} onChange={(change) => setLocation(change.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-description`}>Description</FieldLabel>
          <Textarea id={`${id}-description`} rows={3} maxLength={10000} value={description} onChange={(change) => setDescription(change.target.value)} />
        </Field>
        <label className="flex items-center gap-2 text-sm"><Switch checked={busy} onCheckedChange={setBusy} />Busy <InfoTip text="Your booking pages offer no time during a busy event." /></label>
        {problem ? <p role="alert" className="m-0 text-sm text-destructive">{problem}</p> : null}
        {save.error ? <p role="alert" className="m-0 text-sm text-destructive">{problemText(save.error, 'The event was not saved.')}</p> : null}
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
          <Button type="submit" disabled={save.isPending || problem !== null || !title.trim()}>{save.isPending ? 'Saving…' : event ? 'Save' : 'Create event'}</Button>
        </DialogFooter>
      </form>
    </Modal>
  )
}

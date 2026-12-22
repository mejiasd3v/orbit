import type { CalendarEvent } from '@orbit/api/generated/types.gen'
import { ApiProblem } from '@orbit/api/problem'
import { useState } from 'react'
import { View } from 'react-native'

import { changeBody, createBody, type EventForm as Form, eventForm, formTimeZone, moveStart, newEventForm, REPEAT_CHOICES, type RepeatChoice, reminderChoices, reminderText, repeatText, setAllDay, startText, timesProblem } from '../../data/calendar'
import { mailProblem } from '../../data/mail-settings'
import { isVersionConflict } from '../../data/tasks'
import { dayDate, dayValue } from '../../data/time'
import { useCalendars, useCreateEvent, useTimeZone, useUpdateEvent } from '../../hooks/calendar'
import { useMembers, usePeople } from '../../queries'
import { Input, LabelTip } from '../../ui'
import { FormSheet } from '../chat/Sheet'
import { FieldLabel, Note, Select, Toggle } from '../settings/Shell'
import { inputValue, wallClock } from '../settings/mail/VacationForm'
import { VacationTimePicker } from '../settings/mail/VacationTimePicker'
import { DayPicker } from '../tasks/DayPicker'
import { PeopleChoices } from '../tasks/pickers'
import { Sheet } from '../tasks/Sheet'
import { FormRow } from '../tasks/TimeTracking'

/** A new event on `day`, or a change of `event` (`onlyThis`: just that occurrence, which cannot repeat). */
export function EventForm({ day, event, onlyThis = false, onClose }: { day: string; event?: CalendarEvent; onlyThis?: boolean; onClose: () => void }) {
  const memberZone = useTimeZone()
  const timeZone = formTimeZone(event, memberZone)
  const calendars = useCalendars().data ?? []
  const people = usePeople()
  const members = useMembers().data
  const create = useCreateEvent()
  const update = useUpdateEvent()
  const [saved] = useState<Form>(() => (event ? eventForm(event, timeZone) : newEventForm(day, '', Date.now(), timeZone)))
  const [form, setForm] = useState(saved)
  // after a conflict: the version the next save changes
  const [version, setVersion] = useState(event?.version ?? 0)
  const [picking, setPicking] = useState<'start' | 'end' | null>(null)
  const [choosingPeople, setChoosingPeople] = useState(false)
  const set = (change: Partial<Form>) => setForm((current) => ({ ...current, ...change }))
  // a new event goes to the member's own calendar, the first of the list
  const calendarId = form.calendarId || calendars[0]?.id || ''
  const problem = timesProblem(form, timeZone)
  const saving = create.isPending || update.isPending
  const error = create.error ?? update.error
  // guests of the workspace have only chat, and a suspended member cannot answer
  const invitable = new Set((members ?? []).filter((member) => member.role !== 'guest' && !member.suspended_at).map((member) => member.user_id))
  const names = form.people.map((id) => people.find((person) => person.id === id)?.name ?? 'Former member')

  const submit = () => {
    if (saving || problem || !form.title.trim() || !calendarId) return
    if (!event) return create.mutate(createBody({ ...form, calendarId }, timeZone), { onSuccess: onClose })
    const change = changeBody(saved, form, timeZone)
    if (!change) return onClose()
    update.mutate(
      { eventId: event.id, body: { ...change, expected_version: version, occurrence: onlyThis ? event.occurrence : null } },
      {
        onSuccess: onClose,
        onError: (failure) => {
          const current = failure instanceof ApiProblem && isVersionConflict(failure) ? failure.problem.conflict?.current_version : null
          if (typeof current === 'number') setVersion(current)
        },
      },
    )
  }

  const toggle = (what: 'start' | 'end') => setPicking((current) => (current === what ? null : what))
  const edge = (what: 'start' | 'end') => {
    const [edgeDay, time] = what === 'start' ? [form.startDay, form.startTime] : [form.endDay, form.endTime]
    // the day and the time as they are typed, in no zone
    const label = startText(`${edgeDay}T${time}:00Z`, form.allDay, 'UTC')
    const change = (nextDay: string, nextTime: string) => setForm((current) => (what === 'start' ? moveStart(current, nextDay, nextTime) : { ...current, endDay: nextDay, endTime: nextTime }))
    return (
      <View>
        <FormRow label={what === 'start' ? 'Start' : 'End'} value={label} icon="calendar" open={picking === what} onPress={() => toggle(what)} />
        {picking !== what ? null : form.allDay ? (
          <DayPicker
            value={dayDate(edgeDay)}
            onPick={(at) => {
              change(dayValue(at), time)
              setPicking(null)
            }}
            onCancel={() => setPicking(null)}
          />
        ) : (
          <VacationTimePicker
            value={wallClock(`${edgeDay}T${time}`) ?? dayDate(edgeDay)}
            onPick={(at) => {
              const [nextDay, nextTime] = inputValue(at).split('T') as [string, string]
              change(nextDay, nextTime)
            }}
            onClose={() => setPicking(null)}
          />
        )}
      </View>
    )
  }

  const repeats: { value: RepeatChoice; label: string }[] = [...REPEAT_CHOICES, ...(event?.repeat && saved.repeat === 'custom' ? [{ value: 'custom' as const, label: repeatText(event.repeat) }] : [])]
  return (
    <FormSheet
      visible
      title={event ? 'Change event' : 'New event'}
      submitLabel={event ? 'Save' : 'Create'}
      canSubmit={!problem && form.title.trim() !== '' && calendarId !== ''}
      busy={saving}
      onSubmit={submit}
      onClose={() => {
        if (!saving) onClose()
      }}
    >
      <Input label="Title" value={form.title} onChangeText={(title) => set({ title })} maxLength={200} autoComplete="off" autoFocus={!event} returnKeyType="done" />
      <View className="flex-row items-center justify-between">
        <FieldLabel>All day</FieldLabel>
        <Toggle
          label="All day"
          value={form.allDay}
          onChange={(allDay) => {
            setPicking(null)
            setForm((current) => setAllDay(current, allDay))
          }}
        />
      </View>
      <View className="gap-1">
        {edge('start')}
        {edge('end')}
        {problem ? <Note error>{problem}</Note> : null}
        {timeZone !== memberZone ? <Note>{`Times in ${timeZone.replaceAll('_', ' ')}, the time zone of this event.`}</Note> : null}
      </View>
      {onlyThis ? null : (
        <View className="gap-2">
          <FieldLabel>Repeat</FieldLabel>
          <Select label="Repeat" value={form.repeat} options={repeats} onChange={(repeat) => set({ repeat })} />
        </View>
      )}
      <View className="gap-2">
        <FieldLabel>Calendar</FieldLabel>
        <Select label="Calendar" value={calendarId} options={calendars.map((calendar) => ({ value: calendar.id, label: calendar.name }))} onChange={(next) => set({ calendarId: next })} />
      </View>
      <View className="gap-2">
        <FieldLabel>Reminder</FieldLabel>
        <Select
          label="Reminder"
          value={String(form.reminder)}
          options={reminderChoices(form.allDay, form.reminder).map((minutes) => ({ value: String(minutes), label: reminderText(minutes, form.allDay) }))}
          onChange={(value) => set({ reminder: value === 'null' ? null : Number(value) })}
        />
      </View>
      <FormRow label="People" value={names.length > 0 ? names.join(', ') : 'Add people'} icon="people" open={choosingPeople} onPress={() => setChoosingPeople(true)} />
      <Input label="Location" value={form.location} onChangeText={(location) => set({ location })} maxLength={500} autoComplete="off" placeholder="A place or a meeting link" />
      <Input label="Description" value={form.description} onChangeText={(description) => set({ description })} maxLength={10_000} multiline />
      <View className="flex-row items-center justify-between">
        <LabelTip label="Busy" text="Your booking pages offer no time during a busy event." />
        <Toggle label="Busy" value={form.busy} onChange={(busy) => set({ busy })} />
      </View>
      {error ? <Note error>{isVersionConflict(error) ? 'This event changed meanwhile. Save again to put your changes over the new version.' : mailProblem(error, 'The event was not saved.')}</Note> : null}
      <Sheet visible={choosingPeople} title="People" onClose={() => setChoosingPeople(false)}>
        <PeopleChoices people={people.filter((person) => invitable.has(person.id) || form.people.includes(person.id))} value={form.people} onChange={(ids) => set({ people: ids })} placeholder="Search people…" />
      </Sheet>
    </FormSheet>
  )
}

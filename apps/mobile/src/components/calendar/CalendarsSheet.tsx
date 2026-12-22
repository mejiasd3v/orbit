import type { Calendar } from '@orbit/api/generated/types.gen'
import { useState } from 'react'
import { View } from 'react-native'

import type { TaskFilter } from '../../data/calendar'
import { mailProblem } from '../../data/mail-settings'
import { LABEL_PALETTE, toggleId } from '../../data/tasks'
import { setCalendarFilter, useCalendarFilter, useCalendars, useDeleteCalendar, useSaveCalendar } from '../../hooks/calendar'
import { confirmAction } from '../../hooks/chat'
import { useTheme } from '../../theme'
import { Button, Icon, IconButton, Input, ListRow, Text } from '../../ui'
import { Dialog } from '../settings/Dialog'
import { FieldLabel, Note, Segmented } from '../settings/Shell'
import { Dot, Swatches } from '../tasks/pickers'
import { SheetList, SheetNote, SheetRow } from '../tasks/Sheet'

const TASKS: readonly { value: TaskFilter; label: string }[] = [
  { value: 'mine', label: 'My tasks' },
  { value: 'all', label: 'Everyone’s' },
  { value: 'none', label: 'None' },
]

/** What the calendar shows (the web's `CalendarsMenu`), kept on this device: which calendars, and whose tasks. */
export function CalendarChoices({ onEdit }: { /** `null`: a new shared calendar. */ onEdit: (calendar: Calendar | null) => void }) {
  const { colors } = useTheme()
  const filter = useCalendarFilter()
  const calendars = useCalendars()
  return (
    <SheetList>
      {calendars.isPending ? <SheetNote>Loading calendars…</SheetNote> : null}
      {calendars.isError ? <SheetNote tone="destructive">{mailProblem(calendars.error, 'The calendars could not be loaded.')}</SheetNote> : null}
      {calendars.data?.map((calendar) => {
        const shown = !filter.hidden.includes(calendar.id)
        return (
          <ListRow
            key={calendar.id}
            title={calendar.name}
            subtitle={shown ? undefined : 'Hidden'}
            leading={<Dot color={calendar.color} size={10} />}
            trailing={
              <View className="flex-row items-center gap-3">
                {calendar.can_manage ? <IconButton icon="edit" label={`Change ${calendar.name}`} color={colors.mutedForeground} onPress={() => onEdit(calendar)} /> : null}
                <Icon name={shown ? 'checkSquare' : 'square'} size={18} color={shown ? colors.primary : colors.mutedForeground} />
              </View>
            }
            onPress={() => setCalendarFilter({ ...filter, hidden: toggleId(filter.hidden, calendar.id) })}
          />
        )
      })}
      <SheetRow label="New shared calendar" icon="plus" onPress={() => onEdit(null)} />
      <View className="gap-2 px-4 pt-3 pb-2">
        <FieldLabel>Tasks with a due date</FieldLabel>
        <Segmented label="Tasks" value={filter.tasks} options={TASKS} onChange={(tasks) => setCalendarFilter({ ...filter, tasks })} />
      </View>
    </SheetList>
  )
}

/** A new shared calendar, or the name and color of `calendar`; a shared one can be deleted. */
export function CalendarForm({ calendar, onClose }: { calendar: Calendar | null; onClose: () => void }) {
  const save = useSaveCalendar()
  const remove = useDeleteCalendar()
  const [name, setName] = useState(calendar?.name ?? '')
  const [color, setColor] = useState(calendar?.color ?? LABEL_PALETTE[0]!.color)
  const pending = save.isPending || remove.isPending
  const error = save.error ?? remove.error
  const close = () => {
    if (!pending) onClose()
  }
  const submit = () => {
    if (!pending && name.trim()) save.mutate({ calendarId: calendar?.id ?? null, body: { name: name.trim(), color } }, { onSuccess: onClose })
  }
  const removeCalendar = async () => {
    if (calendar && (await confirmAction(`Delete ${calendar.name}?`, 'All its events are deleted for everybody.', 'Delete'))) remove.mutate(calendar.id, { onSuccess: onClose })
  }
  return (
    <Dialog
      visible
      title={calendar ? `Change ${calendar.name}` : 'New shared calendar'}
      onClose={close}
      footer={
        <>
          {calendar && !calendar.personal ? <Button label="Delete" variant="destructive" disabled={pending} onPress={() => void removeCalendar()} /> : null}
          <Button label="Cancel" variant="outline" disabled={pending} onPress={close} />
          <Button label={calendar ? 'Save' : 'Create calendar'} loading={save.isPending} disabled={pending || !name.trim()} onPress={submit} />
        </>
      }
    >
      <Input label="Name" value={name} onChangeText={setName} maxLength={80} autoComplete="off" autoFocus={!calendar} returnKeyType="done" onSubmitEditing={submit} />
      <Swatches label="Calendar color" className="" value={color} onChange={setColor} />
      {calendar?.personal ? null : <Text className="text-[12px] leading-[17px] text-muted-foreground">All members see its events and can change them.</Text>}
      {error ? <Note error>{mailProblem(error, 'The calendar was not saved.')}</Note> : null}
    </Dialog>
  )
}

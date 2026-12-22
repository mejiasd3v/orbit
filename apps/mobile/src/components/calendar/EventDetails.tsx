import type { CalendarEvent } from '@orbit/api/generated/types.gen'
import { useState } from 'react'
import { ScrollView, View } from 'react-native'

import { reminderText, repeatText, whenText } from '../../data/calendar'
import { mailProblem } from '../../data/mail-settings'
import { useCalendars, useDeleteEvent, useRespond, useTimeZone } from '../../hooks/calendar'
import { confirmAction } from '../../hooks/chat'
import { useOrbit } from '../../orbit-context'
import { usePeople } from '../../queries'
import { Avatar, Button, Text } from '../../ui'
import { LocationText } from '../LocationText'
import { Note } from '../settings/Shell'

const ANSWERS: Record<string, string> = { accepted: 'Going', declined: 'Not going', pending: 'No answer yet' }

/**
 * One event in its sheet (the web's `EventDetails`): what, when and who, the reader's answer, and Change and Delete for
 * who may. `onEdit(true)` is just the occurrence shown of an event that repeats.
 */
export function EventDetails({ event, opening, onEdit, onClose }: { event: CalendarEvent; /** The event is read for the form. */ opening: boolean; onEdit: (onlyThis: boolean) => void; onClose: () => void }) {
  const { user } = useOrbit()
  const timeZone = useTimeZone()
  const people = usePeople()
  const calendar = useCalendars().data?.find((entry) => entry.id === event.calendar_id)
  const respond = useRespond()
  const remove = useDeleteEvent()
  // an event that repeats asks which of them, first
  const [asking, setAsking] = useState<'edit' | 'delete' | null>(null)
  const mine = event.people.find((person) => person.user_id === user.id)
  const reminder = event.reminder_minutes === null ? '' : ` · Reminder: ${reminderText(event.reminder_minutes, event.all_day).toLowerCase()}`

  const deleteEvent = (onlyThis: boolean) => remove.mutate({ event, onlyThis }, { onSuccess: onClose })
  const confirmDelete = async () => {
    if (await confirmAction(`Delete ${event.title}?`, 'It goes for everybody who sees it.', 'Delete')) deleteEvent(false)
  }

  return (
    <ScrollView className="shrink" contentContainerClassName="gap-4 px-4 pb-3">
      <Text accessibilityRole="header" className="font-noto-semibold text-[17px] leading-[23px]">
        {event.title}
      </Text>
      <View className="gap-0.5">
        <Text className="text-[14px] leading-[20px]">{whenText(event, timeZone)}</Text>
        {event.repeat ? <Text className="text-[13px] leading-[19px] text-muted-foreground">{repeatText(event.repeat)}</Text> : null}
      </View>
      <LocationText location={event.location} />
      {event.description ? (
        <Text selectable className="text-[14px] leading-[20px]">
          {event.description}
        </Text>
      ) : null}
      {event.people.length > 0 ? (
        <View className="gap-2">
          {event.people.map((person) => {
            const name = people.find((entry) => entry.id === person.user_id)?.name ?? 'Former member'
            return (
              <View key={person.user_id} className="flex-row items-center gap-2">
                <Avatar id={person.user_id} name={name} size={20} />
                <Text numberOfLines={1} className="flex-1 text-[14px]">
                  {name}
                </Text>
                <Text className="text-[12px] text-muted-foreground">{ANSWERS[person.response] ?? person.response}</Text>
              </View>
            )
          })}
        </View>
      ) : null}
      <Text className="text-[12px] leading-[17px] text-muted-foreground">
        {/* one of the people sees an event of a calendar that is not theirs */}
        {`${calendar?.name ?? 'Another member’s calendar'}${reminder}${event.busy ? '' : ' · Shows as free'}`}
      </Text>
      {mine ? (
        <View className="flex-row items-center gap-2">
          <Text className="flex-1 font-noto-medium text-[13px]">Are you going?</Text>
          {(['accepted', 'declined'] as const).map((response) => (
            <Button key={response} label={response === 'accepted' ? 'Yes' : 'No'} variant={mine.response === response ? 'primary' : 'outline'} disabled={respond.isPending} onPress={() => respond.mutate({ eventId: event.id, response })} />
          ))}
        </View>
      ) : null}
      {respond.isError ? <Note error>{mailProblem(respond.error, 'Your answer could not be saved.')}</Note> : null}
      {remove.isError ? <Note error>{mailProblem(remove.error, 'The event could not be deleted.')}</Note> : null}
      {!event.can_edit ? null : asking ? (
        <View className="gap-2">
          <Text className="font-noto-medium text-[13px]">{asking === 'edit' ? 'Change which events?' : 'Delete which events?'}</Text>
          <View className="flex-row flex-wrap gap-2">
            {[true, false].map((onlyThis) => (
              <Button
                key={String(onlyThis)}
                label={onlyThis ? 'This event' : 'All events'}
                variant={asking === 'delete' ? 'destructive' : 'outline'}
                disabled={remove.isPending || opening}
                onPress={() => (asking === 'edit' ? onEdit(onlyThis) : deleteEvent(onlyThis))}
              />
            ))}
            <Button label="Back" variant="ghost" disabled={remove.isPending || opening} onPress={() => setAsking(null)} />
          </View>
        </View>
      ) : (
        <View className="flex-row gap-2">
          <Button label="Change" variant="outline" loading={opening} onPress={() => (event.occurrence ? setAsking('edit') : onEdit(false))} />
          <Button label="Delete" variant="destructive" loading={remove.isPending} onPress={() => (event.occurrence ? setAsking('delete') : void confirmDelete())} />
        </View>
      )}
    </ScrollView>
  )
}

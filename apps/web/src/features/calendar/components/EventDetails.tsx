import { useState } from 'react'
import { toast } from 'sonner'
import type { CalendarEvent } from '@orbit/api/generated/types.gen'
import { Modal } from '@/components/common/Modal'
import { confirmAction } from '@/components/common/confirmAction'
import { UserAvatar } from '@/components/common/UserAvatar'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useCurrentUser } from '@/features/auth/api'
import { LocationText } from '@/components/common/LocationText'
import { problemText } from '@/features/mail/mailLib'
import { useMembers } from '@/features/workspaces/api'
import { useWorkspace } from '@/features/workspaces/workspaceContext'
import { useCalendars, useDeleteEvent, useRespond } from '../api'
import { reminderText, repeatText, whenText } from '../calendarLib'

const ANSWERS: Record<string, string> = { accepted: 'Going', declined: 'Not going', pending: 'No answer yet' }

/** One event: what, when and who, the reader's answer, and Change and Delete for who may. */
export function EventDetails({ event, timeZone, onEdit, onClose }: { event: CalendarEvent; timeZone: string; /** `onlyThis`: just this occurrence of an event that repeats. */ onEdit: (onlyThis: boolean) => void; onClose: () => void }) {
  const { workspace } = useWorkspace()
  const members = useMembers(workspace.id).data ?? []
  const me = useCurrentUser().data?.id
  const calendar = useCalendars().data?.find((entry) => entry.id === event.calendar_id)
  const respond = useRespond()
  const remove = useDeleteEvent()
  // an event that repeats asks which of them, first
  const [asking, setAsking] = useState<'edit' | 'delete' | null>(null)
  const mine = event.people.find((person) => person.user_id === me)

  const deleteEvent = (onlyThis: boolean) =>
    remove.mutate({ event, onlyThis }, {
      onSuccess: () => { toast('Event deleted'); onClose() },
      onError: (error) => toast.error(problemText(error, 'The event could not be deleted.')),
    })
  const act = async (action: 'edit' | 'delete') => {
    if (event.occurrence) setAsking(action)
    else if (action === 'edit') onEdit(false)
    else if (await confirmAction({ title: `Delete ${event.title}?`, description: 'It goes for everybody who sees it.', confirmLabel: 'Delete', danger: true })) deleteEvent(false)
  }

  return (
    <Modal title={event.title} onClose={onClose} className="sm:max-w-md" dismissible={!remove.isPending}>
      <div className="grid gap-3 text-sm">
        <p className="m-0">{whenText(event, timeZone)}{event.repeat ? <span className="block text-muted-foreground">{repeatText(event.repeat)}</span> : null}</p>
        <LocationText location={event.location} />
        {event.description ? <p className="m-0 break-words whitespace-pre-wrap">{event.description}</p> : null}
        {event.people.length > 0 ? (
          <ul className="m-0 grid list-none gap-1.5 p-0">
            {event.people.map((person) => {
              const member = members.find((entry) => entry.id === person.user_id)
              return (
                <li key={person.user_id} className="flex items-center gap-2">
                  <UserAvatar user={member} size={20} />
                  <span className="min-w-0 flex-1 truncate">{member?.name ?? 'Former member'}</span>
                  <span className="text-xs text-muted-foreground">{ANSWERS[person.response] ?? person.response}</span>
                </li>
              )
            })}
          </ul>
        ) : null}
        <p className="m-0 text-xs text-muted-foreground">
          {calendar?.name ?? 'Another member’s calendar'}
          {event.reminder_minutes !== null && event.reminder_minutes !== undefined ? ` · Reminder: ${reminderText(event.reminder_minutes).toLowerCase()}` : ''}
          {event.busy ? '' : ' · Shows as free'}
        </p>
        {mine ? (
          <div className="flex items-center gap-2">
            <span className="flex-1 text-[0.8125rem]">Are you going?</span>
            {(['accepted', 'declined'] as const).map((response) => (
              <Button
                key={response}
                type="button"
                size="sm"
                variant={mine.response === response ? 'default' : 'outline'}
                aria-pressed={mine.response === response}
                disabled={respond.isPending}
                onClick={() => respond.mutate({ eventId: event.id, response }, { onError: (error) => toast.error(problemText(error, 'Your answer could not be saved.')) })}
              >
                {response === 'accepted' ? 'Yes' : 'No'}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      {event.can_edit ? (
        <DialogFooter>
          {asking ? (
            <>
              <span className="flex-1 self-center text-sm">{asking === 'edit' ? 'Change which events?' : 'Delete which events?'}</span>
              {[true, false].map((onlyThis) => (
                <Button key={String(onlyThis)} type="button" variant={asking === 'delete' ? 'destructive' : 'outline'} disabled={remove.isPending} onClick={() => (asking === 'edit' ? onEdit(onlyThis) : deleteEvent(onlyThis))}>
                  {onlyThis ? 'This event' : 'All events'}
                </Button>
              ))}
            </>
          ) : (
            <>
              <Button type="button" variant="ghost" className="text-destructive" disabled={remove.isPending} onClick={() => void act('delete')}>Delete</Button>
              <Button type="button" variant="outline" onClick={() => void act('edit')}>Change</Button>
            </>
          )}
        </DialogFooter>
      ) : null}
    </Modal>
  )
}

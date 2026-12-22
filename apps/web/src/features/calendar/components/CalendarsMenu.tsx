import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Add, Filter } from 'reicon-react'
import type { Calendar } from '@orbit/api/generated/types.gen'
import { ColorDot } from '@/components/common/ColorDot'
import { confirmAction } from '@/components/common/confirmAction'
import { Modal } from '@/components/common/Modal'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DialogClose, DialogFooter } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { problemText } from '@/features/mail/mailLib'
import { useProjects } from '@/features/tasks/api/projects'
import { LABEL_COLORS, LabelColorPicker } from '@/features/tasks/components/TaskLabels'
import { useTeamMembers } from '@/features/workspaces/api'
import { useWorkspace } from '@/features/workspaces/workspaceContext'
import { useCalendars, useDeleteCalendar, useSaveCalendar } from '../api'
import type { CalendarFilter } from '../calendarLib'

/** What the calendar shows: which calendars, and whose tasks. Shared calendars are made and changed here too. */
export function CalendarsMenu({ filter, onChange }: { filter: CalendarFilter; onChange: (filter: CalendarFilter) => void }) {
  const { workspace } = useWorkspace()
  const calendars = useCalendars()
  const projects = useProjects(workspace.id).data ?? []
  const members = useTeamMembers(workspace.id).data ?? []
  const [editing, setEditing] = useState<Calendar | 'new' | null>(null)
  const people = [{ value: 'me', label: 'My tasks' }, { value: 'all', label: 'Everyone’s tasks' }, { value: 'none', label: 'No tasks' }, ...members.map((member) => ({ value: member.id, label: member.name }))]
  const projectItems = [{ value: '', label: 'All projects' }, ...projects.map((project) => ({ value: project.id, label: project.name }))]
  return (
    <>
      <Popover>
        <PopoverTrigger render={<Button type="button" variant="outline" size="sm" aria-label="Calendars and tasks" />}><Filter /><span className="max-sm:hidden">Calendars</span></PopoverTrigger>
        <PopoverContent align="end" className="w-72 gap-3">
          <ul className="m-0 grid max-h-64 list-none gap-0.5 overflow-y-auto p-0">
            {calendars.data?.map((calendar) => (
              <li key={calendar.id} className="flex min-h-8 items-center gap-2">
                <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                  <Checkbox
                    checked={!filter.hidden.includes(calendar.id)}
                    onCheckedChange={(on) => onChange({ ...filter, hidden: on ? filter.hidden.filter((id) => id !== calendar.id) : [...filter.hidden, calendar.id] })}
                  />
                  <ColorDot color={calendar.color} className="size-2" />
                  <span className="truncate">{calendar.name}</span>
                </label>
                {calendar.can_manage ? <Button type="button" variant="ghost" size="xs" aria-label={`Change ${calendar.name}`} onClick={() => setEditing(calendar)}>Change</Button> : null}
              </li>
            ))}
          </ul>
          <Button type="button" variant="outline" size="sm" onClick={() => setEditing('new')}><Add />New shared calendar</Button>
          <div className="grid gap-2 border-t pt-3">
            {([['Tasks', people, filter.tasks, (tasks: string) => onChange({ ...filter, tasks })], ['Project', projectItems, filter.project, (project: string) => onChange({ ...filter, project })]] as const).map(([label, items, value, change]) => (
              <Select key={label} items={items} value={value} disabled={label === 'Project' && filter.tasks === 'none'} onValueChange={(next) => { if (next !== null) change(next) }}>
                <SelectTrigger aria-label={label} className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
              </Select>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      {editing ? <CalendarForm calendar={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} /> : null}
    </>
  )
}

function CalendarForm({ calendar, onClose }: { calendar?: Calendar; onClose: () => void }) {
  const id = useId()
  const save = useSaveCalendar()
  const remove = useDeleteCalendar()
  const [name, setName] = useState(calendar?.name ?? '')
  const [color, setColor] = useState(calendar?.color ?? LABEL_COLORS[0]!)
  const pending = save.isPending || remove.isPending
  const error = save.error ?? remove.error
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!pending && name.trim()) save.mutate({ calendarId: calendar?.id, body: { name: name.trim(), color } }, { onSuccess: onClose })
  }
  async function removeCalendar() {
    if (!calendar || !(await confirmAction({ title: `Delete ${calendar.name}?`, description: 'All its events are deleted for everybody.', confirmLabel: 'Delete', danger: true }))) return
    remove.mutate(calendar.id, { onSuccess: () => { toast('Calendar deleted'); onClose() } })
  }
  return (
    <Modal title={calendar ? `Change ${calendar.name}` : 'New shared calendar'} onClose={onClose} dismissible={!pending} className="sm:max-w-md">
      <form className="grid gap-4" onSubmit={submit}>
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
          <Input id={`${id}-name`} required maxLength={80} autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <LabelColorPicker value={color} onChange={setColor} />
        {calendar?.personal ? null : <p className="m-0 text-xs text-muted-foreground">All members see its events and can change them.</p>}
        {error ? <p role="alert" className="m-0 text-sm text-destructive">{problemText(error, 'The calendar was not saved.')}</p> : null}
        <DialogFooter>
          {calendar && !calendar.personal ? <Button type="button" variant="ghost" className="mr-auto text-destructive" disabled={pending} onClick={() => void removeCalendar()}>Delete</Button> : null}
          <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
          <Button type="submit" disabled={pending || !name.trim()}>{calendar ? 'Save' : 'Create calendar'}</Button>
        </DialogFooter>
      </form>
    </Modal>
  )
}

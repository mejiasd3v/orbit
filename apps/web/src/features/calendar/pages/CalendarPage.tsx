import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { Add, ChevronLeft, ChevronRight } from 'reicon-react'
import { calendarWeeks, monthTitle, weekOf } from '@orbit/database/calendar'
import { addDays, addMonths, localDay } from '@orbit/database/dates'
import type { CalendarEvent } from '@orbit/api/generated/types.gen'
import { Pane, PaneHeader, PaneTitle } from '@/components/common/Pane'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useCurrentUser } from '@/features/auth/api'
import { useIsPhone } from '@/features/chat/pages/useChatViewport'
import { useWeekStart } from '@/features/docs/database/weekStart'
import { useMailTimeZone } from '@/features/mail/compose/useMailTimeZone'
import { mailThreadPath, problemText } from '@/features/mail/mailLib'
import { useWorkspace } from '@/features/workspaces/workspaceContext'
import { taskPath } from '@/lib/taskLinks'
import { useCalendarEvent, useCalendarRange, useCalendars } from '../api'
import { calendarItems, DEFAULT_FILTER, occurrenceOn, queryRange, type CalendarFilter, type CalendarItem, type CalendarView } from '../calendarLib'
import { CalendarsMenu } from '../components/CalendarsMenu'
import { EventDetails } from '../components/EventDetails'
import { EventForm, type NewEvent } from '../components/EventForm'
import { MonthGrid } from '../components/MonthGrid'
import { TimeGrid } from '../components/TimeGrid'

const VIEWS: CalendarView[] = ['day', 'week', 'month']
const isView = (value: string | null): value is CalendarView => VIEWS.includes(value as CalendarView)

/** A choice kept in this browser. */
function useStored<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key)
      return stored ? (JSON.parse(stored) as T) : initial
    } catch {
      return initial
    }
  })
  return [value, (next) => {
    setValue(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      // private mode: the choice lasts until the page closes
    }
  }]
}

/** The time, every minute, so a calendar left open moves to the next day. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

/** `/calendar?view=&date=&event=`: the member's and the shared calendars, tasks with a deadline, and bookings. */
export function CalendarPage() {
  const { workspace } = useWorkspace()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const me = useCurrentUser().data?.id ?? ''
  const timeZone = useMailTimeZone()
  const weekStart = useWeekStart()
  const phone = useIsPhone()
  const [storedView, setStoredView] = useStored<CalendarView | null>('orbit:calendar-view', null)
  const [stored, setFilter] = useStored<Partial<CalendarFilter>>(`orbit:calendar-filter:${workspace.id}`, DEFAULT_FILTER)
  const filter = { ...DEFAULT_FILTER, ...stored }
  const now = useMinute()
  const today = localDay(now, timeZone)
  const asked = params.get('date') ?? ''
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(asked) && !Number.isNaN(Date.parse(asked)) ? asked : today
  const askedView = params.get('view')
  const view = isView(askedView) ? askedView : (storedView ?? (phone ? 'day' : 'week'))
  const days = view === 'day' ? [anchor] : view === 'week' ? weekOf(anchor, weekStart) : calendarWeeks(anchor, weekStart).flat()
  const range = useCalendarRange(queryRange(days[0]!, days[days.length - 1]!))
  const calendars = useCalendars()
  const items = range.data ? calendarItems(range.data, new Map(calendars.data?.map((calendar) => [calendar.id, calendar.color])), filter, me, timeZone) : []

  // the open event: from the URL (a notice, a link), or a click
  const openId = params.get('event')
  const occurrence = params.get('occurrence')
  const shown = range.data?.events.filter((event) => event.id === openId) ?? []
  const stable = useCalendarEvent(openId)
  // the event as stored only once the range shows that it is not in it: of one that repeats it is the first occurrence
  const open = shown.find((event) => event.occurrence === occurrence) ?? occurrenceOn(shown, anchor, timeZone) ?? (range.data && !range.isPlaceholderData ? stable.data : undefined)
  const [form, setForm] = useState<{ start: NewEvent; event?: CalendarEvent; onlyThis?: boolean } | null>(null)

  const go = (change: Record<string, string | null>, replace = false) =>
    setParams((current) => {
      const next = new URLSearchParams(current)
      for (const [key, value] of Object.entries(change)) {
        if (value === null) next.delete(key)
        else next.set(key, value)
      }
      return next
    }, { replace })
  const step = (direction: 1 | -1) => go({ date: view === 'month' ? addMonths(anchor, direction) : addDays(anchor, direction * (view === 'week' ? 7 : 1)), event: null, occurrence: null }, true)
  const setView = (next: CalendarView, date = anchor) => {
    setStoredView(next)
    go({ view: next, date })
  }
  const openItem = (item: CalendarItem) => {
    if (item.kind === 'event') go({ event: item.event.id, occurrence: item.event.occurrence ?? null, date: anchor })
    else if (item.kind === 'task') navigate(`${taskPath({ id: item.task.id })}?${new URLSearchParams({ redirect: `/calendar?${params}` })}`)
    else navigate(item.booking.thread_id ? mailThreadPath({ kind: 'folder', folder: 'inbox' }, item.booking.thread_id) : '/mail/bookings')
  }
  const closeEvent = () => go({ event: null, occurrence: null }, true)
  const title = view === 'day' ? new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(Date.parse(anchor)) : monthTitle(view === 'week' ? days[3]! : anchor)

  return (
    <Pane>
      <PaneHeader className="flex-wrap">
        <Button type="button" variant="outline" size="sm" onClick={() => go({ date: today }, true)}>Today</Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Previous ${view}`} onClick={() => step(-1)}><ChevronLeft className="size-4" /></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Next ${view}`} onClick={() => step(1)}><ChevronRight className="size-4" /></Button>
        <PaneTitle render={<h1 />}>{title}</PaneTitle>
        {range.isFetching ? <Spinner className="size-3.5 text-muted-foreground" /> : null}
        <span className="flex-1" />
        <ToggleGroup aria-label="View" variant="outline" size="sm" spacing={0} value={[view]} onValueChange={(value: string[]) => { const next = value[0] ?? null; if (isView(next)) setView(next) }}>
          {VIEWS.map((entry) => <ToggleGroupItem key={entry} value={entry} className="h-7 px-2 text-xs font-normal text-muted-foreground capitalize aria-pressed:text-foreground">{entry}</ToggleGroupItem>)}
        </ToggleGroup>
        <CalendarsMenu filter={filter} onChange={setFilter} />
        <Button type="button" size="sm" aria-label="New event" onClick={() => setForm({ start: { day: anchor, time: '09:00' } })}><Add /><span className="max-sm:hidden">New event</span></Button>
      </PaneHeader>
      {range.isError ? (
        <p role="alert" className="m-0 flex items-center gap-3 border-b p-3 text-sm text-destructive">
          {problemText(range.error, 'The calendar could not be loaded.')}
          <Button type="button" variant="outline" size="sm" onClick={() => void range.refetch()}>Try again</Button>
        </p>
      ) : null}
      {view === 'month' ? (
        <MonthGrid anchor={anchor} today={today} weekStart={weekStart} items={items} timeZone={timeZone} onOpen={openItem} onDay={(day) => setView('day', day)} onCreate={(day) => setForm({ start: { day } })} />
      ) : (
        <TimeGrid key={view} days={days} today={today} now={now} items={items} timeZone={timeZone} onOpen={openItem} onDay={(day) => setView('day', day)} onCreate={(day, time) => setForm({ start: { day, time } })} />
      )}
      {open && !form ? (
        <EventDetails
          key={`${open.id}:${open.occurrence ?? ''}`}
          event={open}
          timeZone={timeZone}
          onClose={closeEvent}
          // all of an event that repeats is changed from its first occurrence
          onEdit={(onlyThis) => { const event = onlyThis || !open.repeat ? open : stable.data; if (event) setForm({ start: { day: anchor }, event, onlyThis }) }}
        />
      ) : null}
      {form ? <EventForm {...form} timeZone={timeZone} onClose={() => { setForm(null); if (form.event) closeEvent() }} /> : null}
    </Pane>
  )
}

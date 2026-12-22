import { localDay } from '@orbit/database/dates'
import type { Calendar, CalendarEvent } from '@orbit/api/generated/types.gen'
import { ApiProblem } from '@orbit/api/problem'
import { router, useLocalSearchParams } from 'expo-router'
import { type ComponentRef, type ReactElement, useEffect, useRef, useState } from 'react'
import { Alert, Pressable, type RefreshControlProps, ScrollView, View } from 'react-native'

import { CalendarChoices, CalendarForm } from '../../components/calendar/CalendarsSheet'
import { EventDetails } from '../../components/calendar/EventDetails'
import { EventForm } from '../../components/calendar/EventForm'
import { Note } from '../../components/settings/Shell'
import { Sheet, SheetNote, useSheet } from '../../components/tasks/Sheet'
import { type AgendaDay, agendaDays, type AgendaItem, dayTitle, findOccurrence, isDay, isTaskDone, monthTitle, rowTimes, stepMonth } from '../../data/calendar'
import { useCalendarEvent, useCalendarFilter, useCalendarMonth, useCalendars, useFetchEvent, useTimeZone } from '../../hooks/calendar'
import { useOrbit } from '../../orbit-context'
import { errorMessage } from '../../session-context'
import { useTheme } from '../../theme'
import { Button, EmptyState, ErrorView, HeaderTitle, Icon, IconButton, LoadingView, PaneHeader, PullRefresh, SafeAreaView, Text } from '../../ui'

/** The day the list scrolls to; a new object scrolls again. */
interface Focus {
  day: string
}

/**
 * The web's calendar at phone size: the days of a month with their events, bookings and due tasks. `event` and `date`
 * open one event on its day (a notice, a link).
 */
export default function CalendarScreen() {
  const params = useLocalSearchParams<{ event?: string; date?: string }>()
  const { user } = useOrbit()
  const timeZone = useTimeZone()
  const filter = useCalendarFilter()
  const today = localDay(Date.now(), timeZone)
  const [month, setMonth] = useState(() => today.slice(0, 7))
  const [focus, setFocus] = useState<Focus | null>(() => ({ day: today }))
  const range = useCalendarMonth(month)
  const calendars = useCalendars()
  const sheets = useSheet<'event' | 'filter'>()
  const [open, setOpen] = useState<{ id: string; day: string; occurrence?: string | null } | null>(null)
  const [form, setForm] = useState<{ event?: CalendarEvent; onlyThis?: boolean } | null>(null)
  const [editing, setEditing] = useState<{ calendar: Calendar | null } | null>(null)
  const fetchEvent = useFetchEvent()

  // the occurrence of the month on screen; else the event as stored (its day moved, or a link without a day)
  const found = open && range.data ? findOccurrence(range.data.events, open.id, open.day, timeZone, open.occurrence) : undefined
  const stored = useCalendarEvent(open && range.data && !found ? open.id : null)
  const shown = found ?? stored.data

  const goTo = (day: string) => {
    setMonth(day.slice(0, 7))
    setFocus({ day })
  }
  const step = (months: number) => {
    setMonth(stepMonth(month, months))
    setFocus(null)
  }
  const openEvent = (id: string, day: string, occurrence?: string | null) => {
    setOpen({ id, day, occurrence })
    sheets.open('event')
  }

  // the sheet keeps what it shows while it slides out; without an open event nothing reads a deleted one again
  const closeSheet = () => {
    sheets.close()
    setOpen(null)
  }

  // a link opens once: its params go, so the same notice opens it again
  const linked = useRef(openEvent)
  linked.current = openEvent
  useEffect(() => {
    if (!params.event && !params.date) return
    const day = isDay(params.date) ? params.date : null
    if (day) {
      setMonth(day.slice(0, 7))
      setFocus({ day })
    }
    if (params.event) linked.current(params.event, day ?? localDay(Date.now(), timeZone))
    router.setParams({ event: undefined, date: undefined })
  }, [params.event, params.date, timeZone])

  const edit = (event: CalendarEvent, onlyThis: boolean) => {
    const show = (next: CalendarEvent) => sheets.closeThen(() => {
      setOpen(null)
      setForm({ event: next, onlyThis })
    })
    // all of an event that repeats is changed from its first occurrence
    if (onlyThis || !event.repeat) show(event)
    else fetchEvent.mutate(event.id, { onSuccess: show, onError: (error) => Alert.alert('The event could not be loaded.', errorMessage(error)) })
  }

  const calendarById = new Map(calendars.data?.map((calendar) => [calendar.id, calendar]))
  const days = range.data ? agendaDays(range.data, month, filter, user.id, timeZone, focus ? [today, focus.day] : [today]) : []
  const empty = days.every((day) => day.items.length === 0)
  const refresh = <PullRefresh onRefresh={() => Promise.all([range.refetch(), calendars.refetch()])} />

  return (
    <SafeAreaView edges={['left', 'right']} className="flex-1 bg-background">
      <PaneHeader className="gap-1 px-3">
        <HeaderTitle>{monthTitle(month)}</HeaderTitle>
        <View className="flex-1" />
        <IconButton icon="chevronLeft" label="Previous month" onPress={() => step(-1)} />
        <Button label="Today" variant="ghost" size="sm" onPress={() => goTo(today)} />
        <IconButton icon="chevronRight" label="Next month" onPress={() => step(1)} />
        <IconButton icon="filter" label="Calendars and tasks" onPress={() => sheets.open('filter')} />
        <IconButton icon="plus" label="New event" variant="primary" onPress={() => setForm({})} />
      </PaneHeader>
      {!range.data ? (
        range.isError ? <ErrorView error={range.error} onRetry={() => void range.refetch()} /> : <LoadingView />
      ) : empty ? (
        <ScrollView contentContainerClassName="grow" refreshControl={refresh}>
          <EmptyState icon="calendar" title={`Nothing in ${monthTitle(month)}`} description="Events, bookings and tasks with a due date appear here." action={<Button label="New event" variant="outline" onPress={() => setForm({})} />} />
        </ScrollView>
      ) : (
        <Agenda key={month} days={days} today={today} focus={focus} refresh={refresh} render={(item, day) => <AgendaRow key={item.key} item={item} calendar={item.kind === 'event' ? calendarById.get(item.event.calendar_id) : undefined} me={user.id} timeZone={timeZone} onOpen={() => item.kind === 'event' && openEvent(item.event.id, day, item.event.occurrence)} />} />
      )}
      <Sheet visible={sheets.visible} title={sheets.sheet === 'filter' ? 'Calendars and tasks' : 'Event'} onClose={closeSheet} onDismiss={sheets.onDismiss}>
        {sheets.sheet === 'filter' ? (
          <CalendarChoices onEdit={(calendar) => sheets.closeThen(() => setEditing({ calendar }))} />
        ) : shown ? (
          <EventDetails key={`${shown.id}:${shown.occurrence ?? ''}`} event={shown} opening={fetchEvent.isPending} onEdit={(onlyThis) => edit(shown, onlyThis)} onClose={closeSheet} />
        ) : range.isError || stored.isError ? (
          <SheetNote tone="destructive">{stored.error instanceof ApiProblem && stored.error.status === 404 ? 'This event is no longer available.' : 'The event could not be loaded.'}</SheetNote>
        ) : (
          <View className="px-4 py-3">
            <Note loading>Loading the event…</Note>
          </View>
        )}
      </Sheet>
      {form ? <EventForm day={month === today.slice(0, 7) ? today : `${month}-01`} event={form.event} onlyThis={form.onlyThis} onClose={() => setForm(null)} /> : null}
      {editing ? <CalendarForm calendar={editing.calendar} onClose={() => setEditing(null)} /> : null}
    </SafeAreaView>
  )
}

/** The days of a month. The focused day stays at the top while the list lays out, until the reader scrolls. */
function Agenda({ days, today, focus, refresh, render }: { days: AgendaDay[]; today: string; focus: Focus | null; refresh: ReactElement<RefreshControlProps>; render: (item: AgendaItem, day: string) => ReactElement }) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const tops = useRef(new Map<string, number>())
  const target = useRef<string | null>(null)
  const settle = () => {
    const y = target.current === null ? undefined : tops.current.get(target.current)
    if (y !== undefined) scroll.current?.scrollTo({ y, animated: false })
  }
  useEffect(() => {
    target.current = focus?.day ?? null
    settle()
  }, [focus])
  return (
    <ScrollView ref={scroll} contentContainerClassName="pb-8" refreshControl={refresh} onContentSizeChange={settle} onScrollBeginDrag={() => (target.current = null)}>
      {days.map(({ day, items }) => (
        <View
          key={day}
          onLayout={(event) => {
            tops.current.set(day, event.nativeEvent.layout.y)
            if (target.current === day) settle()
          }}
        >
          <View className="border-b border-border bg-muted/40 px-3 py-1.5">
            <Text accessibilityRole="header" className={`font-noto-medium text-[12px] ${day === today ? 'text-primary' : 'text-muted-foreground'}`}>
              {day === today ? `Today, ${dayTitle(day)}` : dayTitle(day)}
            </Text>
          </View>
          {items.length > 0 ? items.map((item) => render(item, day)) : <Text className="px-3 py-3 text-[13px] text-muted-foreground">Nothing planned</Text>}
        </View>
      ))}
    </ScrollView>
  )
}

/** One item of a day: its times, its color, its title and where it is from. */
function AgendaRow({ item, calendar, me, timeZone, onOpen }: { item: AgendaItem; calendar: Calendar | undefined; me: string; timeZone: string; onOpen: () => void }) {
  const { colors } = useTheme()
  const times = rowTimes(item, timeZone)
  const view =
    item.kind === 'event'
      ? {
          title: item.event.title,
          detail: [calendar?.name ?? 'Another member’s calendar', item.event.location].filter(Boolean).join(' · '),
          color: calendar?.color ?? colors.mutedForeground,
          // the reader declined it
          off: item.event.people.some((person) => person.user_id === me && person.response === 'declined'),
          open: onOpen,
        }
      : item.kind === 'booking'
        ? { title: item.booking.title, detail: `Booking · ${item.booking.guest_name}`, color: colors.primary, off: false, open: () => router.push(item.booking.thread_id ? `/mail/${item.booking.thread_id}` : '/mail/bookings') }
        : { title: item.task.title, detail: `Task · ${item.task.project_key}-${item.task.number}`, color: item.task.status_color, off: isTaskDone(item.task), open: () => router.push(`/tasks/${item.task.id}`) }
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${view.title}, ${times.join(' ')}, ${view.detail}`} onPress={view.open} className="min-h-12 flex-row items-center gap-3 border-b border-border px-3 py-2 active:bg-muted">
      <View className="w-[64px]">
        {times.map((line, index) => (
          <Text key={index} numberOfLines={1} className={`text-[12px] leading-[16px] ${index === 0 ? 'text-foreground' : 'text-muted-foreground'}`}>
            {line}
          </Text>
        ))}
      </View>
      <View className="w-1 self-stretch rounded-full" style={{ backgroundColor: view.color }} />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text numberOfLines={1} className={`font-noto-medium text-[14px] leading-[19px] ${view.off ? 'text-muted-foreground line-through' : ''}`}>
          {view.title}
        </Text>
        <Text numberOfLines={1} className="text-[12px] leading-[16px] text-muted-foreground">
          {view.detail}
        </Text>
      </View>
      {item.kind === 'event' && item.event.repeat ? <Icon name="repeat" size={14} color={colors.mutedForeground} /> : item.kind === 'task' ? <Icon name="tasks" size={14} color={colors.mutedForeground} /> : null}
    </Pressable>
  )
}

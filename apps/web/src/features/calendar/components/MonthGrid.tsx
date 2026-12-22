import { cn } from 'cn'
import { calendarWeeks, weekdayName, type Weekday } from '@orbit/database/calendar'
import { placeBars, type CalendarItem } from '../calendarLib'
import { ItemChip } from './ItemChip'

/** Rows of items a week shows before "+N more". */
const LANES = 3

/** Six weeks. A click on a day makes an event there; its number and "+N more" open the day. */
export function MonthGrid({ anchor, today, weekStart, items, timeZone, onOpen, onDay, onCreate }: { anchor: string; today: string; weekStart: Weekday; items: CalendarItem[]; timeZone: string; onOpen: (item: CalendarItem) => void; onDay: (day: string) => void; onCreate: (day: string) => void }) {
  const weeks = calendarWeeks(anchor, weekStart)
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="grid shrink-0 grid-cols-7 border-b">
        {weeks[0]!.map((day) => <div key={day} className="px-2 py-1 text-xs text-muted-foreground">{weekdayName(day)}</div>)}
      </div>
      {weeks.map((week) => {
        const bars = placeBars(items, week)
        return (
          <div key={week[0]} className="relative grid min-h-28 flex-1 grid-cols-7 border-b last:border-b-0">
            {week.map((day, column) => {
              const more = bars.filter((bar) => bar.lane >= LANES && bar.column <= column && bar.column + bar.length > column).length
              return (
                <div
                  key={day}
                  data-day={day}
                  className={cn('flex min-w-0 flex-col items-start border-l p-1 first:border-l-0', day.slice(0, 7) !== anchor.slice(0, 7) && 'bg-muted/30 text-muted-foreground')}
                  onClick={() => onCreate(day)}
                >
                  <button
                    type="button"
                    className={cn('flex size-6 items-center justify-center rounded-full text-xs tabular-nums hover:bg-muted', day === today && 'bg-primary font-semibold text-primary-foreground hover:bg-primary')}
                    aria-label={`Open ${day}`}
                    onClick={(event) => { event.stopPropagation(); onDay(day) }}
                  >
                    {Number(day.slice(8))}
                  </button>
                  {more > 0 ? (
                    <button type="button" className="mt-auto rounded px-1 text-[0.6875rem] text-muted-foreground hover:bg-muted" onClick={(event) => { event.stopPropagation(); onDay(day) }}>+{more} more</button>
                  ) : null}
                </div>
              )
            })}
            {bars.filter((bar) => bar.lane < LANES).map((bar) => (
              <ItemChip
                key={bar.item.key}
                item={bar.item}
                timeZone={timeZone}
                className="absolute h-5"
                style={{ top: 30 + bar.lane * 22, left: `calc(${(bar.column / 7) * 100}% + 3px)`, width: `calc(${(bar.length / 7) * 100}% - 6px)` }}
                onOpen={onOpen}
              />
            ))}
          </div>
        )
      })}
    </div>
  )
}

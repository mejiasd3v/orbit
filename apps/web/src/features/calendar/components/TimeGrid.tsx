import { useEffect, useRef } from 'react'
import { cn } from 'cn'
import { weekdayName } from '@orbit/database/calendar'
import { DAY_MINUTES, isLong, minutesOf, placeBars, placeBlocks, type CalendarItem } from '../calendarLib'
import { ItemChip } from './ItemChip'

const HOUR = 48
const HOURS = Array.from({ length: 24 }, (_, hour) => hour)
const px = (minutes: number) => (minutes / 60) * HOUR
const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

/** One day or a week by the hour, with the whole days above. A click on an hour makes an event there. */
export function TimeGrid({ days, today, now, items, timeZone, onOpen, onDay, onCreate }: { days: string[]; today: string; /** For the line across today. */ now: number; items: CalendarItem[]; timeZone: string; onOpen: (item: CalendarItem) => void; onDay: (day: string) => void; onCreate: (day: string, time?: string) => void }) {
  const scroller = useRef<HTMLDivElement>(null)
  // the working day is in view first
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 7.5 * HOUR
  }, [])
  const bars = placeBars(items.filter(isLong), days)
  const lanes = Math.max(0, ...bars.map((bar) => bar.lane + 1))
  const columns = { gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }
  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-auto">
      <div className={cn(days.length > 1 && 'min-w-[700px]')}>
        <div className="sticky top-0 z-10 flex border-b bg-background">
          <div className="w-12 shrink-0" />
          <div className="relative grid flex-1" style={columns}>
            {days.map((day) => (
              <div key={day} className="border-l" onClick={() => onCreate(day)}>
                <button type="button" className={cn('flex h-9 w-full items-center gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground', day === today && 'font-semibold text-primary')} aria-label={`Open ${day}`} onClick={(event) => { event.stopPropagation(); onDay(day) }}>
                  {weekdayName(day)} <span className="text-sm tabular-nums">{Number(day.slice(8))}</span>
                </button>
                <div style={{ height: lanes * 22 + 4 }} />
              </div>
            ))}
            {bars.map((bar) => (
              <ItemChip key={bar.item.key} item={bar.item} timeZone={timeZone} className="absolute h-5" style={{ top: 36 + bar.lane * 22, left: `calc(${(bar.column / days.length) * 100}% + 3px)`, width: `calc(${(bar.length / days.length) * 100}% - 6px)` }} onOpen={onOpen} />
            ))}
          </div>
        </div>
        <div className="flex">
          <div className="relative w-12 shrink-0" style={{ height: px(DAY_MINUTES) }}>
            {HOURS.slice(1).map((hour) => <span key={hour} className="absolute right-2 -translate-y-1/2 text-[0.6875rem] text-muted-foreground tabular-nums" style={{ top: hour * HOUR }}>{clock(hour * 60)}</span>)}
          </div>
          <div className="grid flex-1" style={columns}>
            {days.map((day) => (
              <div
                key={day}
                data-day={day}
                className="relative border-l"
                // a line for each hour
                style={{ height: px(DAY_MINUTES), backgroundImage: `linear-gradient(var(--border) 1px, transparent 1px)`, backgroundSize: `100% ${HOUR}px` }}
                onClick={(event) => {
                  const minutes = ((event.clientY - event.currentTarget.getBoundingClientRect().top) / HOUR) * 60
                  onCreate(day, clock(Math.min(Math.max(Math.floor(minutes / 30) * 30, 0), DAY_MINUTES - 30)))
                }}
              >
                {placeBlocks(items, day, timeZone).map((block) => (
                  <ItemChip
                    key={block.item.key}
                    item={block.item}
                    timeZone={timeZone}
                    block={block.height >= 40}
                    className="absolute"
                    style={{ top: px(block.top) + 1, height: px(block.height) - 2, left: `calc(${(block.column / block.columns) * 100}% + 2px)`, width: `calc(${100 / block.columns}% - 5px)` }}
                    onOpen={onOpen}
                  />
                ))}
                {day === today ? <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 h-0.5 bg-primary" style={{ top: px(minutesOf(now, timeZone)) }} /> : null}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

import { cn } from 'cn'
import { useCurrentUser } from '@/features/auth/api'
import { clockOf, isDeclined, isDone, type CalendarItem } from '../calendarLib'

/** One item as a coloured bar or block; the caller places and sizes it. */
export function ItemChip({ item, timeZone, block, className, style, onOpen }: { item: CalendarItem; timeZone: string; /** In the hours of a day: the time goes under the title. */ block?: boolean; className?: string; style?: React.CSSProperties; onOpen: (item: CalendarItem) => void }) {
  const me = useCurrentUser().data?.id ?? ''
  const time = item.time ? clockOf(item.time.start, timeZone) : null
  const off = isDone(item) || isDeclined(item, me)
  return (
    <button
      type="button"
      data-slot="calendar-item"
      className={cn(
        'flex min-w-0 gap-1 overflow-hidden rounded-[5px] border-l-3 px-1.5 text-left text-xs leading-5 text-foreground outline-none hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring/50 dark:hover:brightness-125',
        block ? 'flex-col gap-0 py-0.5 leading-4' : 'items-center',
        off && 'text-muted-foreground line-through',
        className,
      )}
      // the colour is data
      style={{ borderColor: item.color, backgroundColor: `color-mix(in oklab, ${item.color} 20%, var(--background))`, ...style }}
      aria-label={`${time ? `${time} ` : ''}${item.title}`}
      onClick={(event) => {
        event.stopPropagation()
        onOpen(item)
      }}
    >
      {time && !block ? <span className="shrink-0 text-muted-foreground tabular-nums">{time}</span> : null}
      <span className={block ? 'font-medium break-words' : 'truncate'}>{item.title}</span>
      {time && block ? <span className="shrink-0 text-muted-foreground tabular-nums">{time}</span> : null}
    </button>
  )
}

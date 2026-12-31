import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight, Wrench } from 'lucide-react'
import { unitBoardQuery } from '../../lib/unit-api'
import type { UnitRow, UnitStay } from '../../lib/types'
import { addDays, cn, fmtRange, parseISO, toISO, todayISO } from '../../lib/utils'
import { Button, Card, ErrorNote, Skeleton } from '../ui'
import { BookingDetailSheet } from './BookingDetailSheet'

const DAYS = 14

/** Bookings, the team's own blocks and other sites' bookings look different, and say what they are in words too. */
function look(s: UnitStay): { cls: string; text: string } {
  if (s.kind === 'blocked') return { cls: 'border border-dashed border-border-strong bg-surface-3 text-muted', text: 'Blocked' }
  if (s.kind === 'outside') return { cls: 'border border-accent bg-accent-soft text-text', text: s.label }
  if (s.status === 'pending') return { cls: 'border border-warning bg-warning-soft text-text', text: `${s.label} · to confirm` }
  return { cls: 'bg-primary text-white', text: s.label }
}

/** Every unit against the next two weeks: who is in it, what is blocked and what other sites have sold. */
export function UnitBoard() {
  const [from, setFrom] = useState(todayISO())
  const [open, setOpen] = useState<string | null>(null)
  const { data, error, isPending } = useQuery({ ...unitBoardQuery(from, DAYS), placeholderData: keepPreviousData })
  const days = Array.from({ length: DAYS }, (_, i) => toISO(addDays(parseISO(from), i)))
  const move = (by: number) => setFrom(toISO(addDays(parseISO(from), by)))
  const several = new Set(data?.map((u) => u.hotelId)).size > 1

  return (
    <Card className="overflow-hidden p-0">
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5 sm:px-6">
        <div>
          <h2 className="text-lg font-semibold text-strong">Unit calendar</h2>
          <p className="text-sm text-muted">{fmtRange(days[0]!, days.at(-1)!)}</p>
        </div>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" aria-label="A week earlier" onClick={() => move(-7)}><ChevronLeft className="size-4" /></Button>
          <Button size="sm" variant="outline" disabled={from === todayISO()} onClick={() => setFrom(todayISO())}>Today</Button>
          <Button size="sm" variant="ghost" aria-label="A week later" onClick={() => move(7)}><ChevronRight className="size-4" /></Button>
        </div>
      </header>
      {error ? <div className="p-5"><ErrorNote>Couldn't load the calendar: {error.message}</ErrorNote></div>
        : isPending ? <div className="p-5"><Skeleton className="h-40 rounded-2xl" /></div>
        : data.length === 0 ? <p className="m-5 rounded-2xl bg-surface-2 p-6 text-center text-sm text-muted">No units yet. <Link to="/dashboard/hotels" className="font-semibold text-primary hover:underline">Open your property</Link> and add the first one.</p>
        : (
          <div className="mt-4 overflow-x-auto pb-1" role="region" aria-label="Unit calendar" tabIndex={0}>
            <div className="min-w-[680px] [--unit:7.5rem] sm:min-w-[760px] sm:[--unit:11rem]">
              <div className="grid border-b border-border pb-2" style={{ gridTemplateColumns: `var(--unit) repeat(${DAYS}, minmax(0, 1fr))` }}>
                <span />
                {days.map((d) => (
                  <span key={d} className={cn('text-center text-xs', d === todayISO() ? 'font-bold text-primary' : 'text-subtle')}>
                    <span className="block">{parseISO(d).toLocaleDateString('en-GB', { weekday: 'short' }).slice(0, 2)}</span>
                    <span className="block">{parseISO(d).getDate()}</span>
                  </span>
                ))}
              </div>
              {data.map((u) => <Row key={u.roomId} unit={u} days={days} showHotel={several} onOpen={setOpen} />)}
            </div>
          </div>
        )}
      <ul className="flex flex-wrap gap-x-5 gap-y-1 border-t border-border px-5 py-3 text-xs text-muted sm:px-6">
        {([['bg-primary', 'Booked'], ['border border-warning bg-warning-soft', 'To confirm'], ['border border-accent bg-accent-soft', 'Booked on another site'], ['border border-dashed border-border-strong bg-surface-3', 'Blocked by you']] as const).map(([cls, label]) => (
          <li key={label} className="flex items-center gap-1.5"><span className={cn('h-3 w-5 rounded', cls)} /> {label}</li>
        ))}
      </ul>
      <BookingDetailSheet bookingId={open} onClose={() => setOpen(null)} />
    </Card>
  )
}

function Row({ unit: u, days, showHotel, onOpen }: { unit: UnitRow; days: string[]; showHotel: boolean; onOpen: (id: string) => void }) {
  const end = toISO(addDays(parseISO(days.at(-1)!), 1))
  // A clash (two sites selling the same night) must stay visible: overlapping stays go on their own line.
  const lines: UnitStay[][] = []
  for (const s of u.stays) {
    const line = lines.find((l) => l.at(-1)!.endsOn <= s.startsOn)
    if (line) line.push(s); else lines.push([s])
  }
  return (
    <div className="grid border-b border-border last:border-b-0" style={{ gridTemplateColumns: `var(--unit) repeat(${DAYS}, minmax(0, 1fr))` }}>
      <Link to="/dashboard/rooms/$roomId" params={{ roomId: u.roomId }} className="sticky left-0 z-10 row-span-full min-w-0 bg-surface py-2.5 pl-4 pr-2 hover:text-primary sm:px-6">
        <span className="flex items-center gap-1.5 truncate text-sm font-semibold text-strong">{u.name}{u.status === 'maintenance' && <Wrench className="size-3.5 shrink-0 text-warning" aria-label="Under maintenance" />}</span>
        <span className="block truncate text-xs text-subtle">{showHotel ? u.hotelName : u.typeName}</span>
      </Link>
      {days.map((d, i) => <span key={d} aria-hidden className={cn('border-l border-border', d === todayISO() && 'bg-primary-tint')} style={{ gridColumn: i + 2, gridRow: `1 / span ${Math.max(1, lines.length)}` }} />)}
      {lines.flatMap((line, row) => line.map((s) => {
        const a = Math.max(0, days.indexOf(s.startsOn < days[0]! ? days[0]! : s.startsOn))
        const b = s.endsOn >= end ? DAYS : days.indexOf(s.endsOn)
        if (b <= a) return null
        const { cls, text } = look(s)
        const about = `${text}, ${fmtRange(s.startsOn, s.endsOn)}${s.reference ? `, ${s.reference}` : ''}`
        const bar = cn('z-[1] mx-0.5 my-2 flex h-8 min-w-0 items-center self-center rounded-lg px-2 text-xs font-semibold', cls,
          s.startsOn < days[0]! && 'rounded-l-none', s.endsOn > end && 'rounded-r-none')
        const place = { gridColumn: `${a + 2} / ${b + 2}`, gridRow: row + 1 }
        const id = s.bookingId
        return id
          ? <button key={`${id}-${row}`} type="button" title={about} aria-label={about} style={place} onClick={() => onOpen(id)} className={cn(bar, 'hover:brightness-110')}><span className="truncate">{text}</span></button>
          : <span key={`${s.kind}-${s.startsOn}-${row}`} title={about} style={place} className={bar}><span className="truncate">{text}</span></span>
      }))}
    </div>
  )
}

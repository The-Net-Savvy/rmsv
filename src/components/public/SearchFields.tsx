import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, MapPin, Minus, Plus, Users } from 'lucide-react'
import { Calendar } from '../Calendar'
import { Popover } from './Popover'
import { locationsQuery } from '../../lib/public-queries'
import { guestsLabel, nightsLabel } from '../../lib/search'
import { cn, fmtDate, nightsBetween, parseISO } from '../../lib/utils'

const field = 'flex h-14 w-full items-center gap-3 rounded-2xl border border-border bg-surface px-4 text-left text-sm transition hover:border-border-strong focus-within:border-primary focus-within:ring-4 focus-within:ring-focus'

/* ------------------------------------------------------------------ location */

/** Free text with suggestions of cities and countries that have hotels. */
export function LocationAutocomplete({ value, onChange, className }: { value: string; onChange: (v: string) => void; className?: string }) {
  const [open, setOpen] = useState(false)
  const [debounced, setDebounced] = useState(value)
  useEffect(() => { const t = setTimeout(() => setDebounced(value), 200); return () => clearTimeout(t) }, [value])
  const { data: places = [], isError } = useQuery({ ...locationsQuery(debounced), enabled: open })

  return (
    <div className={cn('relative', className)}>
      <label className={field}>
        <MapPin className="size-5 shrink-0 text-primary" />
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] font-semibold uppercase tracking-wider text-subtle">Where</span>
          <input
            value={value}
            onChange={(e) => { onChange(e.target.value); setOpen(true) }}
            onFocus={() => setOpen(true)}
            placeholder="City, country or property"
            role="combobox"
            aria-expanded={open && places.length > 0}
            aria-autocomplete="list"
            className="w-full bg-transparent text-sm font-medium text-text outline-none placeholder:font-normal placeholder:text-subtle"
          />
        </span>
      </label>
      <Popover open={open && (places.length > 0 || isError)} onClose={() => setOpen(false)} className="w-full min-w-64 p-2">
        {isError ? (
          <p className="px-3 py-2 text-sm text-danger">Suggestions are unavailable right now. You can still search by name.</p>
        ) : (
          <ul role="listbox">
            {places.map((p) => (
              <li key={`${p.city}-${p.country}`}>
                <button type="button" role="option" aria-selected={value === p.city}
                  onClick={() => { onChange(p.city); setOpen(false) }}
                  className="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left hover:bg-hover">
                  <span className="grid size-9 place-items-center rounded-xl bg-primary-soft text-primary"><MapPin className="size-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-text">{p.city}</span>
                    <span className="block text-xs text-subtle">{p.country}</span>
                  </span>
                  <span className="text-xs text-muted">{p.hotels} propert{p.hotels === 1 ? 'y' : 'ies'}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Popover>
    </div>
  )
}

/* ------------------------------------------------------------------ dates */

/** Check-in and check-out in one calendar: first click sets check-in, second sets check-out. */
export function DateRangeField({ checkIn, checkOut, onChange, isDisabled, className, align }: {
  checkIn?: string
  checkOut?: string
  onChange: (range: { checkIn: string | undefined; checkOut: string | undefined }) => void
  /** Nights that can't be chosen (e.g. fully booked). */
  isDisabled?: (iso: string) => boolean
  className?: string
  align?: 'left' | 'right'
}) {
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(() => (checkIn ? parseISO(checkIn) : new Date()))
  const choosingOut = !!checkIn && !checkOut

  function pick(iso: string) {
    if (!checkIn || checkOut || iso <= checkIn) return onChange({ checkIn: iso, checkOut: undefined })
    onChange({ checkIn, checkOut: iso })
    setOpen(false)
  }

  // While picking check-out, the first unavailable night after check-in is the last possible check-out.
  const disabled = (iso: string) => {
    if (!isDisabled) return false
    if (choosingOut && iso > checkIn) {
      for (let d = checkIn; d < iso; d = nextDay(d)) if (isDisabled(d)) return true
      return false
    }
    return isDisabled(iso)
  }

  const label = checkIn && checkOut
    ? `${fmtDate(checkIn)} – ${fmtDate(checkOut)} · ${nightsLabel(nightsBetween(checkIn, checkOut))}`
    : checkIn ? `${fmtDate(checkIn)} – pick check-out` : 'Add dates'

  return (
    <div className={cn('relative', className)}>
      <button type="button" className={field} onClick={() => setOpen((o) => !o)} aria-haspopup="dialog" aria-expanded={open}>
        <CalendarDays className="size-5 shrink-0 text-primary" />
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] font-semibold uppercase tracking-wider text-subtle">When</span>
          <span className={cn('block truncate font-medium', checkIn ? 'text-text' : 'text-subtle')}>{label}</span>
        </span>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} align={align} className="w-[min(22rem,calc(100vw-2rem))] p-3">
        <p className="mb-2 px-1 text-sm font-medium text-muted">{choosingOut ? 'Now pick your check-out date' : 'Pick your check-in date'}</p>
        <Calendar month={month} onMonthChange={setMonth} start={checkIn} end={checkOut} onSelect={pick} isDisabled={disabled} compact />
        {(checkIn || checkOut) && (
          <button type="button" onClick={() => onChange({ checkIn: undefined, checkOut: undefined })}
            className="mt-2 px-1 text-sm font-semibold text-primary">Clear dates</button>
        )}
      </Popover>
    </div>
  )
}

function nextDay(iso: string) {
  const d = parseISO(iso)
  d.setDate(d.getDate() + 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/* ------------------------------------------------------------------ guests */

export interface Party { rooms: number; adults: number; children: number; childAges: number[] }

/**
 * Rooms, adults and children. `maxRooms` caps the rooms counter (a room page passes how many are free); `onDone` runs when the
 * picker closes (Done, or a click outside), so a page can recalculate right away.
 */
export function GuestPicker({ party, onChange, onDone, maxRooms = 9, roomsHint, className, align }: {
  party: Party; onChange: (p: Party) => void; onDone?: (p: Party) => void; maxRooms?: number; roomsHint?: string; className?: string; align?: 'left' | 'right'
}) {
  const [open, setOpen] = useState(false)
  const close = () => { if (open) { setOpen(false); onDone?.(party) } }
  const roomCap = Math.max(1, Math.min(9, maxRooms))
  const missingAge = party.childAges.length !== party.children

  function setChildren(n: number) {
    const ages = party.childAges.slice(0, n)
    while (ages.length < n) ages.push(-1)
    onChange({ ...party, children: n, childAges: ages })
  }

  return (
    <div className={cn('relative', className)}>
      <button type="button" className={field} onClick={() => setOpen((o) => !o)} aria-haspopup="dialog" aria-expanded={open}>
        <Users className="size-5 shrink-0 text-primary" />
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] font-semibold uppercase tracking-wider text-subtle">Who</span>
          <span className="block truncate font-medium text-text">{guestsLabel(party)}</span>
        </span>
      </button>
      <Popover open={open} onClose={close} align={align} className="w-[min(20rem,calc(100vw-2rem))]">
        <div className="space-y-4">
          <Counter label="Rooms" hint={roomsHint} value={party.rooms} min={1} max={Math.max(roomCap, party.rooms)} onChange={(rooms) => onChange({ ...party, rooms, adults: Math.max(party.adults, rooms) })} />
          <Counter label="Adults" hint="18 and over" value={party.adults} min={party.rooms} max={36} onChange={(adults) => onChange({ ...party, adults })} />
          <Counter label="Children" hint="Under 18" value={party.children} min={0} max={12} onChange={setChildren} />
          {party.children > 0 && (
            <div className="space-y-2 border-t border-border pt-3">
              <p className="text-xs font-medium text-muted">Age of each child at check-in (sets child fees and bed rules)</p>
              <div className="grid grid-cols-3 gap-2">
                {party.childAges.map((age, i) => (
                  <select key={i} aria-label={`Age of child ${i + 1}`} value={age}
                    onChange={(e) => onChange({ ...party, childAges: party.childAges.map((a, j) => (j === i ? Number(e.target.value) : a)) })}
                    className={cn('h-10 rounded-xl border bg-surface px-2 text-sm text-text outline-none focus:border-primary', age < 0 ? 'border-warning' : 'border-border')}>
                    <option value={-1}>Age?</option>
                    {Array.from({ length: 18 }, (_, a) => <option key={a} value={a}>{a === 0 ? 'Under 1' : `${a} yr${a === 1 ? '' : 's'}`}</option>)}
                  </select>
                ))}
              </div>
            </div>
          )}
          <button type="button" onClick={close}
            className="h-10 w-full rounded-2xl bg-primary text-sm font-semibold text-white hover:bg-primary-hover">Done</button>
          {missingAge && <p className="text-xs text-warning">Add each child's age before searching.</p>}
        </div>
      </Popover>
    </div>
  )
}

function Counter({ label, hint, value, min, max, onChange }: { label: string; hint?: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  const btn = 'grid size-9 place-items-center rounded-full border border-border-strong text-muted transition hover:border-primary hover:text-primary disabled:opacity-40 disabled:hover:border-border-strong disabled:hover:text-muted'
  return (
    <div className="flex items-center justify-between gap-3">
      <div>
        <p className="text-sm font-medium text-text">{label}</p>
        {hint && <p className="text-xs text-subtle">{hint}</p>}
      </div>
      <div className="flex items-center gap-3">
        <button type="button" className={btn} aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(value - 1)}><Minus className="size-4" /></button>
        <span className="w-5 text-center font-semibold text-text" aria-live="polite">{value}</span>
        <button type="button" className={btn} aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(value + 1)}><Plus className="size-4" /></button>
      </div>
    </div>
  )
}

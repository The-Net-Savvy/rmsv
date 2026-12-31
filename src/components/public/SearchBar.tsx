import { useState, type FormEvent } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Search } from 'lucide-react'
import { DateRangeField, GuestPicker, LocationAutocomplete, type Party } from './SearchFields'
import { DEFAULT_PARTY, staySearch, stayProblem, type HotelsSearch } from '../../lib/search'
import { cn } from '../../lib/utils'

/** Where / when / who. Submits to /hotels with everything in the URL. */
export function SearchBar({ initial = {}, className, compact }: { initial?: HotelsSearch; className?: string; compact?: boolean }) {
  const navigate = useNavigate()
  const [q, setQ] = useState(initial.q ?? '')
  const [dates, setDates] = useState({ checkIn: initial.checkIn, checkOut: initial.checkOut })
  const ages = initial.ages ? initial.ages.split(',').map(Number) : []
  const [party, setParty] = useState<Party>({
    rooms: initial.rooms ?? DEFAULT_PARTY.rooms,
    adults: initial.adults ?? DEFAULT_PARTY.adults,
    children: initial.children ?? ages.length,
    childAges: ages,
  })
  const [problem, setProblem] = useState<string | null>(null)

  function submit(e: FormEvent) {
    e.preventDefault()
    const childAges = party.childAges.filter((a) => a >= 0)
    const stay = { ...dates, rooms: party.rooms, adults: party.adults, children: party.children, childAges }
    const issue = stayProblem(stay)
    if (issue) return setProblem(issue)
    setProblem(null)
    const party_ = staySearch({ ...stay, checkIn: undefined, checkOut: undefined })
    navigate({
      to: '/hotels',
      search: {
        ...(initial.sort ? { sort: initial.sort } : {}),
        q: q.trim() || undefined,
        ...(dates.checkIn && dates.checkOut ? { checkIn: dates.checkIn, checkOut: dates.checkOut } : {}),
        ...party_,
      },
    })
  }

  return (
    <form onSubmit={submit} className={cn('rounded-[28px] bg-surface p-2 shadow-soft', className)} role="search" aria-label="Find a place to stay">
      <div className={cn('grid gap-2', compact ? 'md:grid-cols-[1.3fr_1.2fr_1fr_auto]' : 'lg:grid-cols-[1.3fr_1.2fr_1fr_auto]')}>
        <LocationAutocomplete value={q} onChange={setQ} />
        <DateRangeField checkIn={dates.checkIn} checkOut={dates.checkOut} onChange={(d) => { setProblem(null); setDates(d) }} />
        <GuestPicker party={party} onChange={(p) => { setProblem(null); setParty(p) }} align="right" />
        <button type="submit" className="inline-flex h-14 items-center justify-center gap-2 rounded-2xl bg-primary px-6 font-semibold text-white shadow-[0_10px_24px_-12px_var(--color-primary)] transition hover:bg-primary-hover">
          <Search className="size-5" /> <span>Search</span>
        </button>
      </div>
      {problem && <p role="alert" className="px-3 pb-1 pt-2 text-sm font-medium text-danger">{problem}</p>}
    </form>
  )
}

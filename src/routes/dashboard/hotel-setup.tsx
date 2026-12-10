import { useState, type FormEvent } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, getRouteApi } from '@tanstack/react-router'
import { ArrowLeft, ArrowRight, BedDouble, Check, CircleDollarSign, ClipboardCheck, DoorOpen, Hotel, ScrollText, Send } from 'lucide-react'
import { Button, Card, ErrorNote, Input } from '../../components/ui'
import { Breadcrumb } from '../../components/shared'
import { SetupBadge } from '../../components/admin/SetupPrompt'
import { ViewOnlyNote } from '../../components/admin/ViewOnlyNote'
import { oneUnitPerType } from '../../lib/admin-api'
import { useUpdateRoomType } from '../../lib/admin-queries'
import { hotelQuery, useSetSetupStep, useSubmitForReview } from '../../lib/content-queries'
import { useStaffPermissions } from '../../lib/permissions'
import { toast } from '../../lib/toast'
import type { ContentHotelDetail, ContentRoomType, SetupProblem, SetupStep } from '../../lib/types'
import { cn, money } from '../../lib/utils'
import { DetailsCard, PoliciesCard, RoomTypesCard } from './hotel-detail'

const routeApi = getRouteApi('/dashboard/hotels/$hotelId/setup')

const STEPS: { step: SetupStep; label: string; icon: typeof Hotel; intro: string }[] = [
  { step: 1, label: 'Property details', icon: Hotel, intro: 'Tell guests about the property: a short description and the street address.' },
  { step: 2, label: 'Room types', icon: BedDouble, intro: 'The kinds of room guests can book, such as Deluxe King or Family Suite, with how many people each sleeps.' },
  { step: 3, label: 'Rooms', icon: DoorOpen, intro: 'The actual rooms of each type, by room number. Guests can book as many rooms of a type as you add here.' },
  { step: 4, label: 'Prices', icon: CircleDollarSign, intro: 'The nightly rate of each room type, child fees, tax, and how guests pay.' },
  { step: 5, label: 'Policies', icon: ScrollText, intro: 'Check-in and check-out times, cancellation refunds and the policy guests read before booking.' },
  { step: 6, label: 'Review', icon: ClipboardCheck, intro: 'Check everything is in place, then send the property to Roomsville for review.' },
]

/**
 * The setup wizard for a new property (Stage 18.5): the hotel page's own editors, one step at a time. The step
 * the team got to is saved, and the last step submits the property for review. Postgres decides what is still
 * missing (app.setup_problems) and refuses a submission until nothing is.
 */
export function HotelSetupPage() {
  const { hotelId } = routeApi.useParams()
  const { data: hotel } = useSuspenseQuery(hotelQuery(hotelId))
  const canEdit = useStaffPermissions().canEditHotel(hotel.id)
  const setup = hotel.setup
  const [step, setStepState] = useState<SetupStep>(() => setup?.step ?? 1)
  const saveStep = useSetSetupStep()

  if (!setup) {
    return (
      <div className="space-y-6">
        <Breadcrumb items={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Hotels', to: '/dashboard/hotels' }, { label: hotel.name }]} className="-mt-1 px-1" />
        <Card className="p-6 text-sm text-muted">
          {hotel.name} was set up before the setup wizard existed, so there is nothing to finish here.{' '}
          <Link to="/dashboard/hotels/$hotelId" params={{ hotelId: hotel.id }} className="font-semibold text-primary hover:underline">Open the hotel</Link>
        </Card>
      </div>
    )
  }

  const problems = setup.problems ?? []
  const problemsAt = (s: SetupStep) => problems.filter((p) => p.step === s)
  const hasTypes = hotel.roomTypes.some((t) => t.isActive !== false)
  function go(next: SetupStep) {
    setStepState(next)
    window.scrollTo({ top: 0, behavior: 'smooth' })
    // Remember where the team got to (owners and managers only; front desk just looks).
    if (canEdit && next !== setup!.step) saveStep.mutate({ hotelId: hotel.id, step: next }, { onError: (err) => toast.fromError(err) })
  }
  const meta = STEPS[step - 1]!

  return (
    <div className="space-y-6">
      <Breadcrumb items={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Hotels', to: '/dashboard/hotels' },
        { label: hotel.name, to: `/dashboard/hotels/${hotel.id}` }, { label: 'Setup' }]} className="-mt-1 px-1" />
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight text-strong sm:text-3xl">Set up {hotel.name}</h1>
        <SetupBadge status={setup.status} submittedAt={setup.submittedAt} />
      </header>

      <nav aria-label="Setup steps">
        <ol className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {STEPS.map((s) => {
            // Rooms and prices are per room type: with none yet, there is nothing done there either.
            const done = s.step < 6 && problemsAt(s.step).length === 0 && (s.step < 3 || s.step > 4 || hasTypes)
            const current = s.step === step
            return (
              <li key={s.step}>
                <button type="button" onClick={() => go(s.step)} aria-current={current ? 'step' : undefined}
                  className={cn('flex w-full items-center gap-2 rounded-2xl border px-3 py-2.5 text-left text-xs font-semibold transition-colors',
                    current ? 'border-primary bg-primary-soft text-strong' : 'border-border bg-surface text-muted hover:bg-hover')}>
                  <span className={cn('grid size-6 shrink-0 place-items-center rounded-full text-[11px]',
                    done ? 'bg-success text-bg' : current ? 'bg-primary text-bg' : 'bg-surface-3 text-muted')}>
                    {done ? <Check className="size-3.5" aria-label="done" /> : s.step}
                  </span>
                  <span className="min-w-0 truncate">{s.label}</span>
                </button>
              </li>
            )
          })}
        </ol>
      </nav>

      <Card className="p-5">
        <p className="flex items-center gap-2 text-sm font-semibold text-strong"><meta.icon className="size-4 text-primary" /> Step {step} of 6 · {meta.label}</p>
        <p className="mt-1 text-sm text-muted">{meta.intro}</p>
        {step < 6 && problemsAt(step).length > 0 && (
          <ul className="mt-3 space-y-1 text-sm text-warning">
            {problemsAt(step).map((p) => <li key={p.message}>• {p.message}</li>)}
          </ul>
        )}
      </Card>

      {!canEdit && <ViewOnlyNote>You can follow the setup but not change it: that's for the property's owners and managers.</ViewOnlyNote>}
      <fieldset disabled={!canEdit} className="min-w-0 space-y-6">
        {step === 1 && <DetailsCard hotel={hotel} canToggle={false} wizard />}
        {step === 2 && <RoomTypesCard hotel={hotel} mode="types" />}
        {step === 3 && (oneUnitPerType
          ? <Card className="p-6 text-sm text-muted">Demo mode keeps one room per room type, so the room types you added are the rooms. Carry on to prices.</Card>
          : <RoomTypesCard hotel={hotel} mode="rooms" />)}
        {step === 4 && <>
          <PricesCard hotel={hotel} />
          <PoliciesCard hotelId={hotel.id} currency={hotel.currency} settings={hotel.settings} sections={['fees', 'payments']} title="Child fees, tax and payment" />
        </>}
        {step === 5 && <PoliciesCard hotelId={hotel.id} currency={hotel.currency} settings={hotel.settings} sections={['rules', 'refunds', 'policy']} title="Check-in, check-out and cancellation" />}
        {step === 6 && <ReviewStep hotel={hotel} problems={problems} canEdit={canEdit} onGo={go} />}
      </fieldset>

      <div className="flex items-center justify-between gap-3">
        {step > 1 ? <Button variant="ghost" onClick={() => go((step - 1) as SetupStep)}><ArrowLeft className="size-4" /> Back</Button> : <span />}
        {step < 6 && <Button onClick={() => go((step + 1) as SetupStep)}>{step === 5 ? 'Review' : 'Next'} <ArrowRight className="size-4" /></Button>}
      </div>
      <p className="text-center text-xs text-subtle">Save each form before moving on. Your progress is kept: you can leave and come back.</p>
    </div>
  )
}

/** Nightly rates for every room type, in one place. */
function PricesCard({ hotel }: { hotel: ContentHotelDetail }) {
  return (
    <Card className="p-6">
      <h2 className="mb-4 flex items-center gap-2 text-base font-semibold text-strong"><CircleDollarSign className="size-4 text-primary" /> Nightly rates ({hotel.currency})</h2>
      {hotel.roomTypes.length === 0
        ? <p className="rounded-2xl bg-surface-2 px-4 py-6 text-center text-sm text-muted">Add a room type first (step 2).</p>
        : <ul className="divide-y divide-border rounded-2xl border border-border">{hotel.roomTypes.map((t) => <PriceRow key={t.id} type={t} currency={hotel.currency} />)}</ul>}
      <p className="mt-3 text-xs text-subtle">Per room, per night, before child fees and tax. Guests see the total before they book.</p>
    </Card>
  )
}

function PriceRow({ type, currency }: { type: ContentRoomType; currency: string }) {
  const update = useUpdateRoomType()
  const [price, setPrice] = useState(String(type.basePrice))
  const changed = Number(price) !== Number(type.basePrice)
  function save(e: FormEvent) {
    e.preventDefault()
    const n = Number(price)
    if (!(n > 0) || Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return toast.error('Enter a price above 0 with at most 2 decimals.')
    update.mutate({ id: type.id, patch: { basePrice: n } }, { onSuccess: () => toast.success(`${type.name}: ${money(n, currency)} a night`), onError: (err) => toast.fromError(err) })
  }
  return (
    <li>
      <form onSubmit={save} className="flex flex-wrap items-center gap-3 px-4 py-3">
        <span className="min-w-0 flex-1 font-medium text-text">{type.name}{type.isActive === false && <span className="ml-2 text-xs text-subtle">(switched off)</span>}</span>
        <label className="sr-only" htmlFor={`price-${type.id}`}>Nightly rate for {type.name}</label>
        <Input id={`price-${type.id}`} type="number" min={0.01} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} className="w-36" />
        <Button type="submit" size="sm" variant={changed ? 'primary' : 'outline'} disabled={!changed} loading={update.isPending}>Save</Button>
      </form>
    </li>
  )
}

function ReviewStep({ hotel, problems, canEdit, onGo }: { hotel: ContentHotelDetail; problems: SetupProblem[]; canEdit: boolean; onGo: (s: SetupStep) => void }) {
  const submit = useSubmitForReview()
  const setup = hotel.setup!
  const units = hotel.roomTypes.reduce((n, t) => n + (t.roomCount ?? 0), 0)
  return (
    <Card className="space-y-5 p-6">
      <dl className="grid gap-3 text-sm sm:grid-cols-3">
        <div className="rounded-2xl bg-surface-2 p-4"><dt className="text-xs text-subtle">Room types</dt><dd className="text-xl font-bold text-strong">{hotel.roomTypes.length}</dd></div>
        <div className="rounded-2xl bg-surface-2 p-4"><dt className="text-xs text-subtle">Rooms</dt><dd className="text-xl font-bold text-strong">{units}</dd></div>
        <div className="rounded-2xl bg-surface-2 p-4"><dt className="text-xs text-subtle">Check-in · check-out</dt><dd className="text-xl font-bold text-strong">{hotel.settings?.checkInTime ?? '—'} · {hotel.settings?.checkOutTime ?? '—'}</dd></div>
      </dl>

      {setup.status === 'active' ? (
        <p className="rounded-2xl bg-success-soft p-4 text-sm text-strong">{hotel.name} is live: guests can find and book it.</p>
      ) : problems.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm font-semibold text-strong">Still to do before you can submit</p>
          <ul className="divide-y divide-border rounded-2xl border border-border">
            {problems.map((p) => (
              <li key={p.message} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0 flex-1 text-text">{p.message}</span>
                <Button size="sm" variant="outline" onClick={() => onGo(p.step)}>Step {p.step}</Button>
              </li>
            ))}
          </ul>
        </div>
      ) : setup.submittedAt ? (
        <p className="rounded-2xl bg-primary-soft p-4 text-sm text-strong">
          Submitted on {new Date(setup.submittedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}. Roomsville is reviewing {hotel.name};
          guests can book it once it's approved. You can keep improving it in the meantime.
        </p>
      ) : (
        <p className="rounded-2xl bg-success-soft p-4 text-sm text-strong">Everything's in place. Submit {hotel.name} and Roomsville will review it before guests can book.</p>
      )}

      {submit.error && <ErrorNote>{submit.error.message}</ErrorNote>}
      {setup.status === 'pending' && !setup.submittedAt && (
        <div className="flex justify-end">
          <Button disabled={!canEdit || problems.length > 0} loading={submit.isPending}
            onClick={() => submit.mutate(hotel.id, { onSuccess: () => toast.success(`${hotel.name} is submitted for review`) })}>
            <Send className="size-4" /> Submit for review
          </Button>
        </div>
      )}
    </Card>
  )
}

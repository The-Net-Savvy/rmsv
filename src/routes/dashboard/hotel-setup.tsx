import { useState, type FormEvent } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, getRouteApi } from '@tanstack/react-router'
import { ArrowLeft, ArrowRight, BedDouble, Check, CircleDollarSign, ClipboardCheck, DoorOpen, Hotel, ScrollText, Send, Sparkles } from 'lucide-react'
import { Button, Card, ConfirmModal, ErrorNote, Input } from '../../components/ui'
import { Breadcrumb } from '../../components/shared'
import { SampleBadge, SetupBadge } from '../../components/admin/SetupPrompt'
import { ViewOnlyNote } from '../../components/admin/ViewOnlyNote'
import { oneUnitPerType } from '../../lib/admin-api'
import { useUpdateRoomType } from '../../lib/admin-queries'
import { hotelQuery, useResolveSamples, useSetSetupStep, useSubmitForReview } from '../../lib/content-queries'
import { useStaffPermissions } from '../../lib/permissions'
import { toast } from '../../lib/toast'
import { wordsFor } from '../../lib/property-types'
import type { ContentHotelDetail, ContentRoomType, SampleCounts, SetupProblem, SetupStep } from '../../lib/types'
import { cn, money } from '../../lib/utils'
import { DetailsCard, PoliciesCard, RoomTypesCard, ServicesCard } from './hotel-detail'

const routeApi = getRouteApi('/dashboard/hotels/$hotelId/setup')

const STEPS: { step: SetupStep; label: string; icon: typeof Hotel; intro: string }[] = [
  { step: 1, label: 'Property details', icon: Hotel, intro: 'Tell guests about the property: a short description and the street address.' },
  { step: 2, label: 'Room types', icon: BedDouble, intro: 'The kinds of room guests can book, such as Deluxe King or Family Suite, with how many people each sleeps.' },
  { step: 3, label: 'Rooms', icon: DoorOpen, intro: 'The actual rooms of each type, by room number. Guests can book as many rooms of a type as you add here.' },
  { step: 4, label: 'Prices', icon: CircleDollarSign, intro: 'The nightly rate of each room type, child fees, tax, and how guests pay.' },
  { step: 5, label: 'Policies', icon: ScrollText, intro: 'Check-in and check-out times, cancellation refunds and the policy guests read before booking.' },
  { step: 6, label: 'Review', icon: ClipboardCheck, intro: 'Check everything is in place, then send the property to Roomsville for review.' },
]

/** A shortlet's steps speak of units; adding a unit in step 2 already makes it, so step 3 is for more of the same. */
const UNIT_STEPS: Partial<Record<SetupStep, { label: string; intro: string }>> = {
  2: { label: 'Units', intro: 'Each apartment or house you let: its name, bedrooms, bathrooms and how many people it sleeps.' },
  3: { label: 'More units', intro: 'Do you have several identical units? Add the others here, each with its own name. If not, carry on.' },
  4: { label: 'Prices', intro: 'The nightly rate of each unit, child fees, tax, and how guests pay.' },
}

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
        <Breadcrumb items={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Properties', to: '/dashboard/hotels' }, { label: hotel.name }]} className="-mt-1 px-1" />
        <Card className="p-6 text-sm text-muted">
          {hotel.name} was set up before the setup wizard existed, so there is nothing to finish here.{' '}
          <Link to="/dashboard/hotels/$hotelId" params={{ hotelId: hotel.id }} className="font-semibold text-primary hover:underline">Open the property</Link>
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
  const shortlet = hotel.propertyType === 'shortlet'
  const steps = STEPS.map((s) => (shortlet ? { ...s, ...UNIT_STEPS[s.step] } : s))
  const meta = steps[step - 1]!

  return (
    <div className="space-y-6">
      <Breadcrumb items={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Properties', to: '/dashboard/hotels' },
        { label: hotel.name, to: `/dashboard/hotels/${hotel.id}` }, { label: 'Setup' }]} className="-mt-1 px-1" />
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight text-strong sm:text-3xl">Set up {hotel.name}</h1>
        <SetupBadge status={setup.status} submittedAt={setup.submittedAt} />
      </header>

      <nav aria-label="Setup steps">
        <ol className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {steps.map((s) => {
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

      {setup.samples && <SampleDataPanel hotel={hotel} samples={setup.samples} canEdit={canEdit} />}

      {!canEdit && <ViewOnlyNote>You can follow the setup but not change it: that's for the property's owners and managers.</ViewOnlyNote>}
      <fieldset disabled={!canEdit} className="min-w-0 space-y-6">
        {step === 1 && <DetailsCard hotel={hotel} canToggle={false} wizard />}
        {step === 2 && <RoomTypesCard hotel={hotel} mode="types" />}
        {step === 3 && (oneUnitPerType
          ? <Card className="p-6 text-sm text-muted">{shortlet ? 'In demo mode each unit is added on the step before. Carry on to prices.' : 'Demo mode keeps one room per room type, so the room types you added are the rooms. Carry on to prices.'}</Card>
          : <RoomTypesCard hotel={hotel} mode="rooms" />)}
        {step === 4 && <>
          <PricesCard hotel={hotel} />
          <ServicesCard hotel={hotel} />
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

/**
 * Stage 18.12: a new property starts with sample rooms, prices, extras and a cancellation policy so the steps aren't
 * empty. Each one stays marked until the team edits it; this panel keeps the rest as they are or removes them.
 */
function SampleDataPanel({ hotel, samples, canEdit }: { hotel: ContentHotelDetail; samples: SampleCounts; canEdit: boolean }) {
  const resolve = useResolveSamples()
  const [confirm, setConfirm] = useState(false)
  const w = wordsFor(hotel.propertyType)
  const left = [
    samples.roomTypes && `${samples.roomTypes} ${samples.roomTypes === 1 ? w.type : w.types}`,
    samples.rooms && samples.rooms !== samples.roomTypes && `${samples.rooms} ${samples.rooms === 1 ? w.room : w.rooms}`,
    samples.services && `${samples.services} extra${samples.services === 1 ? '' : 's'}`,
    samples.policy && 'the cancellation policy',
  ].filter(Boolean) as string[]
  if (left.length === 0) return null
  const run = (action: 'keep' | 'remove') => resolve.mutate({ hotelId: hotel.id, action }, {
    onSuccess: () => {
      setConfirm(false)
      toast.success(action === 'keep' ? 'The samples are now yours' : 'Sample data removed',
        { description: action === 'keep' ? 'You can still change any of them.' : `Add your own ${w.rooms} and extras in the steps.` })
    },
    onError: (err) => toast.fromError(err, 'Could not change the sample data'),
  })
  return (
    <div className="flex flex-col gap-4 rounded-[28px] border border-accent/30 bg-accent-soft p-5 sm:flex-row sm:items-center">
      <Sparkles className="size-5 shrink-0 text-accent" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold text-strong">We've added sample data to get you started</p>
        <p className="mt-0.5 text-text">
          Still a sample: {left.join(', ')}. Edit each one to match {hotel.name} (marked <SampleBadge />), or keep or remove the rest
          here. Guests never see samples: the property can't be submitted until they're checked.
        </p>
      </div>
      {canEdit && (
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button size="sm" variant="outline" loading={resolve.isPending && resolve.variables?.action === 'keep'} disabled={resolve.isPending}
            onClick={() => run('keep')}>Keep as they are</Button>
          <Button size="sm" variant="ghost" disabled={resolve.isPending} onClick={() => setConfirm(true)}>Remove samples</Button>
        </div>
      )}
      <ConfirmModal open={confirm} title="Remove the sample data?" confirmLabel="Remove samples" loading={resolve.isPending}
        message={`This deletes ${left.join(', ')} that you haven't edited. Anything you've changed stays.`}
        onConfirm={() => run('remove')} onClose={() => setConfirm(false)} />
    </div>
  )
}

/** Nightly rates for every room type, in one place. */
function PricesCard({ hotel }: { hotel: ContentHotelDetail }) {
  return (
    <Card className="p-6">
      <h2 className="mb-4 flex items-center gap-2 text-base font-semibold text-strong"><CircleDollarSign className="size-4 text-primary" /> Nightly rates ({hotel.currency})</h2>
      {hotel.roomTypes.length === 0
        ? <p className="rounded-2xl bg-surface-2 px-4 py-6 text-center text-sm text-muted">Add {hotel.propertyType === 'shortlet' ? 'a unit' : 'a room type'} first (step 2).</p>
        : <ul className="divide-y divide-border rounded-2xl border border-border">{hotel.roomTypes.map((t) => <PriceRow key={t.id} type={t} currency={hotel.currency} />)}</ul>}
      <p className="mt-3 text-xs text-subtle">Per {hotel.propertyType === 'shortlet' ? 'unit' : 'room'}, per night, before child fees and tax. Guests see the total before they book.</p>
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
        <span className="min-w-0 flex-1 font-medium text-text">{type.name}{type.isSample && <SampleBadge className="ml-2" />}{type.isActive === false && <span className="ml-2 text-xs text-subtle">(switched off)</span>}</span>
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
        <div className="rounded-2xl bg-surface-2 p-4"><dt className="text-xs text-subtle">{wordsFor(hotel.propertyType).Types}</dt><dd className="text-xl font-bold text-strong">{hotel.roomTypes.length}</dd></div>
        <div className="rounded-2xl bg-surface-2 p-4"><dt className="text-xs text-subtle">{wordsFor(hotel.propertyType).Rooms}</dt><dd className="text-xl font-bold text-strong">{units}</dd></div>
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

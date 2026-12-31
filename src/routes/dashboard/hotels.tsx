import { useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight, BedDouble, Clock, MapPin, Plus, Star } from 'lucide-react'
import { AddPropertyModal, useOwnedOrganizations } from '../../components/admin/AddPropertyModal'
import { Button, Card, Field, Img, Input, Switch } from '../../components/ui'
import { BannerButton, PageBanner, BannerStats } from '../../components/PageBanner'
import { ToneBadge } from '../../components/shared'
import { hotelsQuery, useUpdateHotel } from '../../lib/content-queries'
import { useStaffAuth } from '../../lib/auth'
import { useStaffPermissions } from '../../lib/permissions'
import { typeLabel, wordsFor } from '../../lib/property-types'
import { holdApi } from '../../lib/hold'
import { holdMinutesQuery } from '../../lib/public-queries'
import { IMG } from '../../lib/seed'
import { toast } from '../../lib/toast'
import type { ContentHotel } from '../../lib/types'
import { fmtTime, money } from '../../lib/utils'

export function HotelsPage() {
  const { data: hotels } = useSuspenseQuery(hotelsQuery())
  const { user } = useStaffAuth()
  const isMain = user?.role === 'main_admin'
  const canAdd = useOwnedOrganizations().length > 0
  const [adding, setAdding] = useState(false)

  return (
    <div className="space-y-6">
      <PageBanner
        image={IMG.exterior}
        chip={`${hotels.filter((h) => h.isFeatured).length} featured on the home page`}
        eyebrow="Properties"
        action={canAdd && <BannerButton onClick={() => setAdding(true)}><Plus className="size-4" /> Add a property</BannerButton>}
        title="Your properties,"
        accent="in one place."
        subtitle="Details, location, check-in rules, services and photos for each property. Inactive ones are hidden from guests and can't be booked."
        aside={<BannerStats items={[
          { label: 'Properties', value: hotels.length },
          { label: 'Active', value: hotels.filter((h) => h.isActive).length },
          { label: useStaffPermissions().words.Rooms, value: hotels.reduce((n, h) => n + h.unitCount, 0) },
        ]} />}
      />

      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {hotels.map((h) => <HotelCard key={h.id} hotel={h} canToggle={isMain} />)}
      </div>
      {!isMain && (
        <p className="px-1 text-sm text-subtle">Only the main admin can activate, deactivate or feature properties.</p>
      )}
      <HoldSetting canEdit={isMain} />
      {adding && <AddPropertyModal open onClose={() => setAdding(false)} />}
    </div>
  )
}

function HotelCard({ hotel: h, canToggle }: { hotel: ContentHotel; canToggle: boolean }) {
  const update = useUpdateHotel()

  function toggle(patch: { isActive?: boolean; isFeatured?: boolean }, done: string) {
    update.mutate({ id: h.id, patch }, {
      onSuccess: () => toast.success(done),
      onError: (err) => toast.fromError(err, `Could not update ${h.name}`),
    })
  }

  return (
    <Card className="flex flex-col overflow-hidden p-0">
      <Link to="/dashboard/hotels/$hotelId" params={{ hotelId: h.id }} className="group relative block">
        <Img src={(h.coverImage ?? IMG.hotel2).replace('w=1200', 'w=700')} alt={h.name} className="aspect-[16/9] w-full transition duration-500 group-hover:scale-[1.03]" />
        <div className="absolute left-3 top-3 flex gap-1.5">
          {!h.isActive && <ToneBadge tone="danger">Inactive</ToneBadge>}
          {(h.propertyType ?? 'hotel') !== 'hotel' && <ToneBadge tone="info" dot={false}>{typeLabel(h.propertyType)}</ToneBadge>}
          {h.isFeatured && <ToneBadge tone="accent">Featured</ToneBadge>}
        </div>
      </Link>
      <div className="flex flex-1 flex-col gap-4 p-5">
        <div>
          <div className="flex items-start justify-between gap-3">
            <Link to="/dashboard/hotels/$hotelId" params={{ hotelId: h.id }} className="text-lg font-semibold text-strong hover:text-primary">{h.name}</Link>
            {h.starRating && (
              <span className="flex shrink-0 items-center gap-1 text-sm text-muted"><Star className="size-4 fill-warning text-warning" /> {h.starRating}</span>
            )}
          </div>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-muted"><MapPin className="size-3.5" /> {h.formattedAddress ?? `${h.city}, ${h.country}`}</p>
        </div>
        <dl className="grid grid-cols-3 gap-2 text-sm">
          <Fact icon={BedDouble} label={wordsFor(h.propertyType).Rooms} value={h.unitCount} />
          <Fact icon={Clock} label="Check-in" value={h.settings ? fmtTime(h.settings.checkInTime) : '—'} />
          <Fact label="From" value={h.minPrice != null ? money(Number(h.minPrice), h.currency) : '—'} />
        </dl>
        {canToggle && (
          <div className="mt-auto space-y-3 border-t border-border pt-4">
            <Switch label="Active" hint="Visible to guests and open for booking" checked={h.isActive} disabled={update.isPending}
              onChange={(on) => toggle({ isActive: on }, on ? `${h.name} is live again` : `${h.name} is hidden from guests`)} />
            <Switch label="Featured" hint={h.isActive ? 'Shown on the home page' : 'Activate the property first'} checked={h.isFeatured}
              disabled={update.isPending || !h.isActive}
              onChange={(on) => toggle({ isFeatured: on }, on ? `${h.name} is featured` : `${h.name} is no longer featured`)} />
          </div>
        )}
        <Link to="/dashboard/hotels/$hotelId" params={{ hotelId: h.id }}
          className={`inline-flex items-center gap-1.5 text-sm font-semibold text-primary ${canToggle ? '' : 'mt-auto'}`}>
          Manage property <ArrowRight className="size-4" />
        </Link>
      </div>
    </Card>
  )
}

function Fact({ icon: Icon, label, value }: { icon?: typeof Star; label: string; value: ReactNode }) {
  return (
    <div className="rounded-2xl bg-surface-2 px-3 py-2.5">
      <dt className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-wide text-subtle">{Icon && <Icon className="size-3" />} {label}</dt>
      <dd className="mt-0.5 truncate font-semibold text-text">{value}</dd>
    </div>
  )
}

/** How long Reserve holds rooms before they open up again (server setting, main admin only). */
function HoldSetting({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient()
  const { data: minutes } = useQuery(holdMinutesQuery())
  const [draft, setDraft] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: (m: number) => holdApi.setHoldMinutes(m),
    onSuccess: (m) => {
      qc.setQueryData(holdMinutesQuery().queryKey, m)
      setDraft(null)
      toast.success(`Rooms are now held for ${m} minutes while guests book`)
    },
    onError: (err) => toast.fromError(err, 'Could not change the hold time'),
  })
  const value = draft ?? (minutes !== undefined ? String(minutes) : '')
  const n = Number(value)
  const invalid = !(Number.isInteger(n) && n >= 1 && n <= 60)

  function submit(e: FormEvent) {
    e.preventDefault()
    if (!invalid) save.mutate(n)
  }

  return (
    <Card className="p-5">
      <form onSubmit={submit} className="flex flex-wrap items-end gap-4">
        <div className="min-w-[16rem] flex-1">
          <h2 className="flex items-center gap-2 font-semibold text-strong"><Clock className="size-4 text-primary" /> Booking holds</h2>
          <p className="mt-1 text-sm text-muted">When a guest presses Reserve, their rooms are held this long. Expired holds open up for others at once.</p>
        </div>
        <Field label="Minutes (1–60)" hint={invalid && value !== '' ? 'Use a whole number from 1 to 60' : undefined}>
          <Input type="number" min={1} max={60} step={1} value={value} disabled={!canEdit} aria-invalid={invalid}
            onChange={(e) => setDraft(e.target.value)} className="w-28" />
        </Field>
        {canEdit
          ? <Button type="submit" disabled={invalid || draft === null || n === minutes} loading={save.isPending}>Save</Button>
          : <p className="pb-3 text-sm text-subtle">Only the main admin can change this.</p>}
      </form>
    </Card>
  )
}

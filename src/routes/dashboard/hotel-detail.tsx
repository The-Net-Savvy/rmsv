import { useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { ArrowLeft, ArrowRight, BedDouble, Clock, DoorOpen, ExternalLink, Hotel, ImagePlus, Pencil, Plus, ScrollText, Sparkles, Star, Store, Trash2, Upload } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { oneUnitPerType } from '../../lib/admin-api'
import { useAddUnit, useCreateRoomType, useUpdateRoomType, useUpdateUnit } from '../../lib/admin-queries'
import { roomsQuery } from '../../lib/queries'
import { BED_PRESETS, SOCIAL_FIELDS, type RoomTypeInput } from '../../lib/types'
import { Button, Card, ConfirmModal, ErrorNote, Field, Img, Input, Modal, Select, Switch, Textarea } from '../../components/ui'
import { PlacesAddressInput, placesEnabled } from '../../components/PlacesAddressInput'
import { Breadcrumb, ToneBadge } from '../../components/shared'
import { checkLogo, checkPhoto } from '../../lib/content-api'
import {
  hotelQuery, lookupsQuery, useCreateService, useDeletePhoto, useDeleteService, useMovePhoto, useUpdateHotel, useUpdateService,
  useRemoveLogo, useUpdateSettings, useUploadLogo, useUploadPhoto,
} from '../../lib/content-queries'
import { useStaffAuth } from '../../lib/auth'
import { useStaffPermissions } from '../../lib/permissions'
import { ViewOnlyNote } from '../../components/admin/ViewOnlyNote'
import { SampleBadge, SetupBadge, SetupPrompt } from '../../components/admin/SetupPrompt'
import { WidgetCard } from '../../components/admin/WidgetCard'
import { WebsiteCard } from '../../components/admin/WebsiteCard'
import { DomainCard } from '../../components/admin/DomainCard'
import { UpgradeCard } from '../../components/admin/UpgradeCard'
import { layoutLabel, PROPERTY_TYPES, typeLabel, wordsFor } from '../../lib/property-types'
import { hrefOn } from '../../lib/tenant'
import { toast } from '../../lib/toast'
import {
  SERVICE_PRICING_LABEL, type ContentHotelDetail, type ContentRoomType, type HotelPatch, type HotelService, type PropertyType, type HotelSettings,
  type RoomPhoto, type ServiceInput, type ServicePricing,
} from '../../lib/types'
import { CURRENCIES, PAY_LATER, PAYSTACK_CURRENCIES, cn, money } from '../../lib/utils'

const routeApi = getRouteApi('/dashboard/hotels/$hotelId')

export function HotelDetailPage() {
  const { hotelId } = routeApi.useParams()
  const { data: hotel } = useSuspenseQuery(hotelQuery(hotelId))
  const { user } = useStaffAuth()
  // Stage 18.3: front desk sees the hotel but changes nothing on it (Postgres refuses it too).
  const can = useStaffPermissions()
  const canEdit = can.canEditHotel(hotel.id)
  // Website managers see the website and its booking widget only.
  const websiteOnly = can.websiteOnlyAt(hotel.id)
  const website = can.has('website', hotel)

  return (
    <div className="space-y-6">
      <Breadcrumb items={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Properties', to: '/dashboard/hotels' }, { label: hotel.name }]} className="-mt-1 px-1" />
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight text-strong sm:text-3xl">{hotel.name}</h1>
        {hotel.isActive ? <ToneBadge tone="success">Active</ToneBadge>
          : hotel.setup ? <SetupBadge status={hotel.setup.status} submittedAt={hotel.setup.submittedAt} />
          : <ToneBadge tone="danger">Inactive · hidden from guests</ToneBadge>}
        <ToneBadge tone="neutral" dot={false}>{typeLabel(hotel.propertyType)}</ToneBadge>
        {hotel.isFeatured && <ToneBadge tone="accent">Featured</ToneBadge>}
      </header>
      {websiteOnly ? (
        <>
          <ViewOnlyNote>As website manager you edit this property's website: its words, photos and colours. Bookings, rooms and prices are for the rest of the team.</ViewOnlyNote>
          <WebsiteCard hotel={hotel} canEdit />
          <WidgetCard hotel={hotel} />
        </>
      ) : (<>
      <SetupPrompt hotelId={hotel.id} />

      {!canEdit && <ViewOnlyNote>You can see this property but not change it: details, rooms, prices, services and photos are for owners and managers.</ViewOnlyNote>}
      <fieldset disabled={!canEdit} className="min-w-0 space-y-6">
        <div className="grid gap-6 xl:grid-cols-2">
          <DetailsCard hotel={hotel} canToggle={user?.role === 'main_admin'} />
          <PoliciesCard hotelId={hotel.id} currency={hotel.currency} settings={hotel.settings} />
        </div>
        <RoomTypesCard hotel={hotel} />
        <ServicesCard hotel={hotel} />
        <PhotosCard roomTypes={hotel.roomTypes} currency={hotel.currency} shortlet={hotel.propertyType === 'shortlet'} />
      </fieldset>
      {website ? <>
        <WebsiteCard hotel={hotel} canEdit={can.canEditSite(hotel.id)} />
        {canEdit && (can.has('custom_domain', hotel) ? <DomainCard hotel={hotel} />
          : hotel.propertyType === 'shortlet' && <UpgradeCard title="Your own domain" text="Let guests book at a name you own, like lekkistays.com." plan="Scale" />)}
        <WidgetCard hotel={hotel} />
      </> : <>
        <MarketplaceNote hotel={hotel} />
        <UpgradeCard title="Your own booking site" text="A website at your own address, in your colours, and a booking widget for a site you already have." />
      </>}
      </>)}
    </div>
  )
}

/** Basic has no website: its page on the marketplace is where guests find it. */
function MarketplaceNote({ hotel }: { hotel: ContentHotelDetail }) {
  const href = hrefOn('marketing', `/hotels/${hotel.slug}`)
  return (
    <Card className="flex flex-wrap items-center gap-4 p-5">
      <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-success-soft text-success"><Store className="size-5" /></span>
      <div className="min-w-0 flex-1">
        <h2 className="font-semibold text-strong">Your page on the Roomsville marketplace</h2>
        <p className="mt-0.5 text-sm text-muted">{hotel.isActive ? 'Share this link: guests see your unit and book it there.' : 'It opens once Roomsville approves the property.'}</p>
      </div>
      {hotel.isActive && <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline">Open your page <ExternalLink className="size-4" /></a>}
    </Card>
  )
}

function SectionTitle({ icon: Icon, title, children }: { icon: typeof Hotel; title: string; children?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <h2 className="flex items-center gap-2 text-lg font-semibold text-strong"><Icon className="size-5 text-primary" /> {title}</h2>
      {children}
    </div>
  )
}

/* ------------------------------------------------------------------ details, location, flags */

export function DetailsCard({ hotel, canToggle, wizard }: { hotel: ContentHotelDetail; canToggle: boolean; wizard?: boolean }) {
  const update = useUpdateHotel()
  const [form, setForm] = useState({
    propertyType: hotel.propertyType ?? 'hotel' as PropertyType,
    name: hotel.name, description: hotel.description, address: hotel.address, city: hotel.city, country: hotel.country,
    starRating: hotel.starRating ? String(hotel.starRating) : '', coverImage: hotel.coverImage ?? '', logoUrl: hotel.logoUploaded ? '' : hotel.logoUrl ?? '',
    latitude: hotel.latitude != null ? String(hotel.latitude) : '', longitude: hotel.longitude != null ? String(hotel.longitude) : '',
    placeId: hotel.placeId, formattedAddress: hotel.formattedAddress,
    phone: hotel.phone ?? '', ...Object.fromEntries(SOCIAL_FIELDS.map(([k]) => [k, hotel[k] ?? ''])) as Record<(typeof SOCIAL_FIELDS)[number][0], string>,
  })
  const [problem, setProblem] = useState<string | null>(null)
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }))
  // The type decides the plans, so it is fixed once the property has gone live (the super admin can still change it).
  const canChangeType = canToggle || hotel.setup?.status === 'pending'

  function save(e: FormEvent) {
    e.preventDefault()
    setProblem(null)
    const lat = form.latitude.trim() ? Number(form.latitude) : null
    const lng = form.longitude.trim() ? Number(form.longitude) : null
    if ((lat === null) !== (lng === null)) return setProblem('Enter both latitude and longitude, or neither.')
    if (lat !== null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) return setProblem('Latitude must be a number from -90 to 90.')
    if (lng !== null && (!Number.isFinite(lng) || lng < -180 || lng > 180)) return setProblem('Longitude must be a number from -180 to 180.')
    if (form.coverImage.trim() && !/^https:\/\/\S+$/.test(form.coverImage.trim())) return setProblem('The cover image must be an https:// link.')
    if (form.logoUrl.trim() && !/^https:\/\/\S+$/.test(form.logoUrl.trim())) return setProblem('The logo must be an https:// link.')
    const badSocial = SOCIAL_FIELDS.find(([k]) => form[k].trim() && !/^https:\/\/\S+$/.test(form[k].trim()))
    if (badSocial) return setProblem(`The ${badSocial[1]} link must start with https://`)
    const patch: HotelPatch = {
      ...(form.propertyType !== (hotel.propertyType ?? 'hotel') ? { propertyType: form.propertyType } : {}),
      name: form.name, description: form.description, address: form.address, city: form.city, country: form.country,
      starRating: form.starRating ? Number(form.starRating) : null, coverImage: form.coverImage.trim() || null,
      // An uploaded logo stays unless a link replaces it (LogoField uploads and removes files itself).
      ...(hotel.logoUploaded && !form.logoUrl.trim() ? {} : { logoUrl: form.logoUrl.trim() || null }), latitude: lat, longitude: lng, placeId: form.placeId, formattedAddress: form.formattedAddress,
      phone: form.phone.trim() || null, ...Object.fromEntries(SOCIAL_FIELDS.map(([k]) => [k, form[k].trim() || null])),
    }
    update.mutate({ id: hotel.id, patch }, { onSuccess: () => toast.success('Details saved') })
  }

  function flag(patch: HotelPatch, done: string, after?: () => void) {
    update.mutate({ id: hotel.id, patch }, { onSuccess: () => { toast.success(done); after?.() }, onError: (err) => toast.fromError(err) })
  }
  const [currency, setCurrency] = useState(hotel.currency)
  const [confirmCurrency, setConfirmCurrency] = useState(false)
  const currencyOptions = CURRENCIES.some((c) => c.code === hotel.currency) ? CURRENCIES : [{ code: hotel.currency, name: hotel.currency }, ...CURRENCIES]

  return (
    <Card className="p-6">
      <SectionTitle icon={Hotel} title="Details and location" />
      <form onSubmit={save} className="space-y-4">
        <Field label="Property type" hint={canChangeType ? 'Shortlets have units and their own plans; the others have rooms.' : 'Fixed now that the property is live. Ask us if it is wrong.'}>
          <Select value={form.propertyType} disabled={!canChangeType} onChange={(e) => set('propertyType')(e.target.value)}>
            {PROPERTY_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </Select>
        </Field>
        <Field label="Name" hint="Property names are unique across Roomsville.">
          <Input required maxLength={120} value={form.name} onChange={(e) => set('name')(e.target.value)} />
        </Field>
        <Field label="Description">
          <Textarea maxLength={4000} value={form.description} onChange={(e) => set('description')(e.target.value)} />
        </Field>
        <Field label="Address" hint={placesEnabled ? 'Pick a suggestion to fill in the map position.' : 'Google Places is off (no VITE_GOOGLE_PLACES_KEY), so type the address and map position yourself.'}>
          <PlacesAddressInput
            value={form.address}
            onChange={(v) => setForm((f) => ({ ...f, address: v, placeId: null }))}
            onPick={(p) => setForm((f) => ({
              ...f, address: p.address ?? f.address, city: p.city ?? f.city, country: p.country ?? f.country,
              latitude: p.latitude.toFixed(6), longitude: p.longitude.toFixed(6), placeId: p.placeId, formattedAddress: p.formattedAddress,
            }))}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="City"><Input required maxLength={80} value={form.city} onChange={(e) => set('city')(e.target.value)} /></Field>
          <Field label="Country"><Input required maxLength={80} value={form.country} onChange={(e) => set('country')(e.target.value)} /></Field>
          <Field label="Latitude"><Input inputMode="decimal" placeholder="35.898900" value={form.latitude} onChange={(e) => set('latitude')(e.target.value)} /></Field>
          <Field label="Longitude"><Input inputMode="decimal" placeholder="14.514600" value={form.longitude} onChange={(e) => set('longitude')(e.target.value)} /></Field>
          {form.propertyType !== 'shortlet' && <Field label="Stars">
            <Select value={form.starRating} onChange={(e) => set('starRating')(e.target.value)}>
              <option value="">Not rated</option>
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} star{n > 1 ? 's' : ''}</option>)}
            </Select>
          </Field>}
          <Field label="Cover image URL"><Input type="url" placeholder="https://…" value={form.coverImage} onChange={(e) => set('coverImage')(e.target.value)} /></Field>
          <LogoField hotel={hotel} link={form.logoUrl} onLink={set('logoUrl')} />
          <Field label="Phone" hint="Guests call it from your site, e.g. to confirm a booking.">
            <Input type="tel" maxLength={40} placeholder="+234 800 000 0000" value={form.phone} onChange={(e) => set('phone')(e.target.value)} />
          </Field>
        </div>
        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-strong">Social media <span className="font-normal text-muted">(shown in your site's footer)</span></legend>
          <div className="grid gap-4 sm:grid-cols-2">
            {SOCIAL_FIELDS.map(([k, label]) => (
              <Field key={k} label={label}><Input type="url" maxLength={300} placeholder="https://…" value={form[k]} onChange={(e) => set(k)(e.target.value)} /></Field>
            ))}
          </div>
        </fieldset>
        {form.formattedAddress && (
          <p className="text-xs text-subtle">
            Google address: {form.formattedAddress}{form.placeId ? ' · linked to a Google place' : ''}
          </p>
        )}
        {(problem || update.error) && <ErrorNote>{problem ?? update.error?.message}</ErrorNote>}
        <div className="flex justify-end"><Button type="submit" loading={update.isPending}>Save details</Button></div>
      </form>

      {!wizard && <div className="mt-6 space-y-4 border-t border-border pt-5">
        <Switch label="Active" hint="Inactive properties are hidden from guests and can't be booked. Deactivating also removes it from Featured."
          checked={hotel.isActive} disabled={!canToggle || update.isPending}
          onChange={(on) => flag({ isActive: on }, on ? `${hotel.name} is live again` : `${hotel.name} is hidden from guests`)} />
        <Switch label="Featured" hint={hotel.isActive ? 'Shown on the home page.' : 'Activate the property before featuring it.'}
          checked={hotel.isFeatured} disabled={!canToggle || !hotel.isActive || update.isPending}
          onChange={(on) => flag({ isFeatured: on }, on ? `${hotel.name} is featured` : `${hotel.name} is no longer featured`)} />
        <Switch label="On the marketplace" hint="Listed on Roomsville with the other properties while it is live. Its own address works either way."
          checked={hotel.onMarketplace !== false} disabled={!canToggle || update.isPending}
          onChange={(on) => flag({ onMarketplace: on }, on ? `${hotel.name} is on the marketplace` : `${hotel.name} is off the marketplace`)} />
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1"><Field label="Currency" hint="Every price at this property (rates, child fees, extras) is in it.">
            <Select value={currency} disabled={!canToggle || update.isPending} onChange={(e) => setCurrency(e.target.value)}>
              {currencyOptions.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
            </Select>
          </Field></div>
          {currency !== hotel.currency && (
            <Button type="button" variant="ghost" onClick={() => setConfirmCurrency(true)} disabled={!canToggle}>Change to {currency}</Button>
          )}
        </div>
        {!(PAYSTACK_CURRENCIES as readonly string[]).includes(currency) && (
          <p className="text-xs text-warning">Paystack can't charge {currency}: guests will only be able to pay at the property.</p>
        )}
        {!canToggle && <p className="text-xs text-subtle">Only the main admin can change these.</p>}
      </div>}
      <ConfirmModal open={confirmCurrency} title={`Price ${hotel.name} in ${currency}?`} confirmLabel={`Change to ${currency}`} loading={update.isPending}
        onClose={() => { setConfirmCurrency(false); setCurrency(hotel.currency) }}
        onConfirm={() => flag({ currency }, `${hotel.name} now prices in ${currency}`, () => setConfirmCurrency(false))}
        message={<>Amounts are <strong>not converted</strong>: a rate of {money(1000, hotel.currency)} becomes {money(1000, currency)}. Update room rates, child fees and extras right after. This is refused while the property has live holds or confirmed bookings.</>} />
    </Card>
  )
}

/* ------------------------------------------------------------------ hotel config */

/** Parts of the policies form; the wizard shows fees and payments under Prices, the rest under Policies. */
export type PolicySection = 'rules' | 'fees' | 'payments' | 'refunds' | 'policy'
const ALL_SECTIONS: PolicySection[] = ['rules', 'fees', 'payments', 'refunds', 'policy']

export function PoliciesCard({ hotelId, currency, settings, sections = ALL_SECTIONS, title = 'Check-in rules and policies' }: {
  hotelId: string; currency: string; settings: HotelSettings | null; sections?: PolicySection[]; title?: string
}) {
  const show = (x: PolicySection) => sections.includes(x)
  const update = useUpdateSettings()
  const { data: lookups } = useSuspenseQuery(lookupsQuery())
  const presets = lookups.find((l) => l.code === 'cancellation_policies')?.items.filter((i) => i.isActive) ?? []
  const [s, setS] = useState<HotelSettings>(() => settings ?? {
    checkInTime: '15:00', checkOutTime: '11:00', infantMaxAge: 2, childMaxAge: 12, minCheckInAge: 18,
    cancellationPolicy: '', houseRules: '', petsAllowed: false, smokingAllowed: false,
    infantFee: 0, childFee: 0, teenFee: 0, taxRate: 0, taxLabel: 'Taxes and fees', acceptPayAtHotel: true, acceptOnlinePayment: true,
    freeCancellationHours: 24, lateCancellationRefundPercent: 0, extra: {},
  })
  const paystackCurrency = (PAYSTACK_CURRENCIES as readonly string[]).includes(currency)
  const [problem, setProblem] = useState<string | null>(null)
  const num = (k: 'infantMaxAge' | 'childMaxAge' | 'minCheckInAge' | 'infantFee' | 'childFee' | 'teenFee' | 'taxRate' | 'freeCancellationHours' | 'lateCancellationRefundPercent') => (e: ChangeEvent<HTMLInputElement>) =>
    setS((x) => ({ ...x, [k]: e.target.value === '' ? NaN : Number(e.target.value) }))

  function save(e: FormEvent) {
    e.preventDefault()
    setProblem(null)
    if ([s.infantMaxAge, s.childMaxAge, s.minCheckInAge].some((n) => !Number.isInteger(n))) return setProblem('Fill in every age as a whole number.')
    if (s.infantMaxAge >= s.childMaxAge) return setProblem('Infants must be younger than children: lower the infant age limit or raise the child one.')
    const twoDp = (n: number) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6
    if ([s.infantFee, s.childFee, s.teenFee].some((n) => !(n >= 0 && n <= 10_000_000) || !twoDp(n))) return setProblem(`Child fees must be amounts in ${currency} from 0 to 10,000,000 with at most 2 decimals (use 0 for free).`)
    if (!s.acceptPayAtHotel && !s.acceptOnlinePayment) return setProblem('Keep at least one way to pay: at the property or online.')
    if (!s.acceptPayAtHotel && !paystackCurrency) return setProblem(`Paystack can't charge ${currency}, so pay at the property has to stay on.`)
    if (!(s.taxRate >= 0 && s.taxRate <= 50) || !twoDp(s.taxRate)) return setProblem('Tax must be a percentage from 0 to 50 with at most 2 decimals.')
    if (!Number.isInteger(s.freeCancellationHours) || s.freeCancellationHours < 0 || s.freeCancellationHours > 720) return setProblem('Free cancellation must be a whole number of hours from 0 to 720 (30 days).')
    if (!Number.isInteger(s.lateCancellationRefundPercent) || s.lateCancellationRefundPercent < 0 || s.lateCancellationRefundPercent > 100) return setProblem('The late refund must be a whole percentage from 0 to 100.')
    if (!s.taxLabel.trim()) return setProblem('Name the tax the way guests will see it, e.g. VAT.')
    const { updatedAt: _u, ...patch } = s
    update.mutate({ hotelId, patch }, { onSuccess: () => toast.success('Check-in rules, prices and policies saved') })
  }

  return (
    <Card className="p-6">
      <SectionTitle icon={ScrollText} title={title} />
      <form onSubmit={save} className="space-y-4">
        {show('rules') && <>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Check-in from"><Input type="time" required value={s.checkInTime} onChange={(e) => setS({ ...s, checkInTime: e.target.value })} /></Field>
          <Field label="Check-out by"><Input type="time" required value={s.checkOutTime} onChange={(e) => setS({ ...s, checkOutTime: e.target.value })} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Infants up to age" hint="0–5"><Input type="number" min={0} max={5} value={Number.isNaN(s.infantMaxAge) ? '' : s.infantMaxAge} onChange={num('infantMaxAge')} /></Field>
          <Field label="Children up to age" hint="1–17"><Input type="number" min={1} max={17} value={Number.isNaN(s.childMaxAge) ? '' : s.childMaxAge} onChange={num('childMaxAge')} /></Field>
          <Field label="Minimum age to check in" hint="16–25"><Input type="number" min={16} max={25} value={Number.isNaN(s.minCheckInAge) ? '' : s.minCheckInAge} onChange={num('minCheckInAge')} /></Field>
        </div>
        </>}
        {show('fees') && <fieldset className="space-y-3 rounded-2xl border border-border p-4">
          <legend className="px-1 text-sm font-semibold text-strong">Child fees and tax</legend>
          <p className="text-xs text-muted">In {currency}, per child, per night, on top of the room rate. Set 0 for free. Tax is added to rooms, child fees and extras.</p>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={`Infants (0–${Number.isNaN(s.infantMaxAge) ? '?' : s.infantMaxAge})`}><Input type="number" min={0} max={10_000_000} step="0.01" value={Number.isNaN(s.infantFee) ? '' : s.infantFee} onChange={num('infantFee')} /></Field>
            <Field label={`Children (to ${Number.isNaN(s.childMaxAge) ? '?' : s.childMaxAge})`}><Input type="number" min={0} max={10_000_000} step="0.01" value={Number.isNaN(s.childFee) ? '' : s.childFee} onChange={num('childFee')} /></Field>
            <Field label={`Teens (${Number.isNaN(s.childMaxAge) ? '?' : s.childMaxAge + 1}–17)`}><Input type="number" min={0} max={10_000_000} step="0.01" value={Number.isNaN(s.teenFee) ? '' : s.teenFee} onChange={num('teenFee')} /></Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-[160px_minmax(0,1fr)]">
            <Field label="Tax %" hint="0–50"><Input type="number" min={0} max={50} step="0.01" value={Number.isNaN(s.taxRate) ? '' : s.taxRate} onChange={num('taxRate')} /></Field>
            <Field label="Tax name shown to guests"><Input maxLength={60} value={s.taxLabel} onChange={(e) => setS({ ...s, taxLabel: e.target.value })} /></Field>
          </div>
        </fieldset>}
        {show('payments') && <fieldset className="space-y-3 rounded-2xl border border-border p-4">
          <legend className="px-1 text-sm font-semibold text-strong">How guests pay</legend>
          <Switch label="Pay at the property" hint={`Guests reserve now and pay you when they arrive. You call them, then confirm or release the booking under Bookings: within 24 hours, or 2 hours if they arrive that day, or the room goes back on sale. Up to ${PAY_LATER.rooms} rooms and ${PAY_LATER.nights} nights.`}
            checked={s.acceptPayAtHotel} onChange={(v) => setS({ ...s, acceptPayAtHotel: v })} />
          <Switch label="Pay online now (Paystack)"
            hint={paystackCurrency ? 'Card payment when booking; the booking is confirmed once Paystack says it is paid.' : `Paystack can't charge ${currency}, so guests can't pay online here even when this is on.`}
            checked={s.acceptOnlinePayment} onChange={(v) => setS({ ...s, acceptOnlinePayment: v })} />
        </fieldset>}
        {show('refunds') && <fieldset className="space-y-3 rounded-2xl border border-border p-4">
          <legend className="px-1 text-sm font-semibold text-strong">Cancellation refunds</legend>
          <p className="text-xs text-muted">For bookings paid online. Guests cancel from their confirmation until check-in time (counted in UTC); bookings cancelled at the desk are refunded in full. Pay-at-the-property bookings are never charged.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Free cancellation until" hint="hours before check-in, 0–720">
              <Input type="number" min={0} max={720} step={1} value={Number.isNaN(s.freeCancellationHours) ? '' : s.freeCancellationHours} onChange={num('freeCancellationHours')} />
            </Field>
            <Field label="Refund after that" hint="% of the total, 0–100">
              <Input type="number" min={0} max={100} step={1} value={Number.isNaN(s.lateCancellationRefundPercent) ? '' : s.lateCancellationRefundPercent} onChange={num('lateCancellationRefundPercent')} />
            </Field>
          </div>
        </fieldset>}
        {show('policy') && <>
        <Field label="Cancellation policy">
          {presets.length > 0 && (
            <Select wrapperClassName="mb-2" value="" onChange={(e) => e.target.value && setS({ ...s, cancellationPolicy: e.target.value })}>
              <option value="">Use a standard policy…</option>
              {presets.map((p) => <option key={p.id} value={p.label.endsWith('.') ? p.label : `${p.label}.`}>{p.label}</option>)}
            </Select>
          )}
          <Textarea maxLength={2000} rows={2} value={s.cancellationPolicy} onChange={(e) => setS({ ...s, cancellationPolicy: e.target.value })} />
        </Field>
        <Field label="House rules"><Textarea maxLength={4000} rows={2} value={s.houseRules} onChange={(e) => setS({ ...s, houseRules: e.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Switch label="Pets allowed" checked={s.petsAllowed} onChange={(v) => setS({ ...s, petsAllowed: v })} />
          <Switch label="Smoking allowed" checked={s.smokingAllowed} onChange={(v) => setS({ ...s, smokingAllowed: v })} />
        </div>
        </>}
        {(problem || update.error) && <ErrorNote>{problem ?? update.error?.message}</ErrorNote>}
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-1.5 text-xs text-subtle"><Clock className="size-3.5" /> Guests see these times when they book.</p>
          <Button type="submit" loading={update.isPending}>Save policies</Button>
        </div>
      </form>
    </Card>
  )
}

/* ------------------------------------------------------------------ services */

export function ServicesCard({ hotel }: { hotel: ContentHotelDetail }) {
  const [editing, setEditing] = useState<HotelService | 'new' | null>(null)
  const [deleting, setDeleting] = useState<HotelService | null>(null)
  const update = useUpdateService()
  const remove = useDeleteService()

  return (
    <Card className="p-6">
      <SectionTitle icon={Sparkles} title="Services and extras">
        <Button size="sm" onClick={() => setEditing('new')}><Plus className="size-4" /> Add service</Button>
      </SectionTitle>
      {hotel.services.length === 0 ? (
        <p className="rounded-2xl bg-surface-2 px-4 py-6 text-center text-sm text-muted">No services yet. Add airport transfers, breakfast, extra cleaning and the like.</p>
      ) : (
        <ul className="divide-y divide-border">
          {hotel.services.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className={cn('font-medium', s.isActive ? 'text-text' : 'text-subtle line-through')}>{s.name} {s.isSample && <SampleBadge className="ml-1" />}</p>
                {s.description && <p className="truncate text-sm text-muted">{s.description}</p>}
              </div>
              <span className="text-sm font-semibold text-text">{money(Number(s.price), hotel.currency)} <span className="font-normal text-subtle">{SERVICE_PRICING_LABEL[s.pricing]}</span></span>
              <Switch label={`Offer ${s.name}`} hideLabel checked={s.isActive} disabled={update.isPending}
                onChange={(on) => update.mutate({ id: s.id, patch: { isActive: on } }, {
                  onSuccess: () => toast.success(on ? `${s.name} is offered again` : `${s.name} is no longer offered`),
                  onError: (err) => toast.fromError(err),
                })} />
              <Button size="sm" variant="ghost" aria-label={`Edit ${s.name}`} onClick={() => setEditing(s)}><Pencil className="size-4" /></Button>
              <Button size="sm" variant="ghost" aria-label={`Delete ${s.name}`} disabled={remove.isPending}
                onClick={() => setDeleting(s)}>
                <Trash2 className="size-4 text-danger" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmModal open={!!deleting} title={`Delete ${deleting?.name ?? 'service'}?`} loading={remove.isPending}
        message="Guests won't be able to add it any more. If it is on existing bookings, switch it off instead."
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id, {
          onSuccess: () => { toast.success(`${deleting.name} deleted`); setDeleting(null) },
          onError: (err) => { toast.fromError(err); setDeleting(null) },
        })} />
      {editing && <ServiceModal hotelId={hotel.id} currency={hotel.currency} service={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  )
}

function ServiceModal({ hotelId, currency, service, onClose }: { hotelId: string; currency: string; service: HotelService | null; onClose: () => void }) {
  const create = useCreateService()
  const update = useUpdateService()
  const m = service ? update : create
  const [f, setF] = useState({
    name: service?.name ?? '', description: service?.description ?? '', price: service ? String(service.price) : '',
    pricing: service?.pricing ?? ('per_booking' as ServicePricing), isActive: service?.isActive ?? true,
  })

  function save(e: FormEvent) {
    e.preventDefault()
    const input: ServiceInput = { ...f, name: f.name.trim(), price: Number(f.price) }
    const done = () => { toast.success(service ? 'Service saved' : `${input.name} added`); onClose() }
    if (service) update.mutate({ id: service.id, patch: input }, { onSuccess: done })
    else create.mutate({ hotelId, input }, { onSuccess: done })
  }

  return (
    <Modal open onClose={onClose} title={service ? `Edit ${service.name}` : 'Add a service'}>
      <form onSubmit={save} className="space-y-4">
        <Field label="Name"><Input required maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Description"><Textarea rows={2} maxLength={500} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={`Price (${currency})`}><Input required type="number" min={0} max={10_000_000} step="0.01" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
          <Field label="Charged">
            <Select value={f.pricing} onChange={(e) => setF({ ...f, pricing: e.target.value as ServicePricing })}>
              {Object.entries(SERVICE_PRICING_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          </Field>
        </div>
        <Switch label="Offered to guests" checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} />
        {m.error && <ErrorNote>{m.error.message}</ErrorNote>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={m.isPending}>{service ? 'Save' : 'Add service'}</Button>
        </div>
      </form>
    </Modal>
  )
}

/* ------------------------------------------------------------------ room type photos */

function PhotosCard({ roomTypes, currency, shortlet }: { roomTypes: ContentRoomType[]; currency: string; shortlet: boolean }) {
  return (
    <Card className="p-6">
      <SectionTitle icon={ImagePlus} title={shortlet ? 'Unit photos' : 'Room photos'} />
      <p className="-mt-3 mb-5 text-sm text-muted">The first photo is the cover guests see first. JPEG, PNG, WebP or AVIF, up to 5 MB each.</p>
      {roomTypes.length === 0 ? (
        <p className="rounded-2xl bg-surface-2 px-4 py-6 text-center text-sm text-muted">Nothing to photograph yet: add {shortlet ? 'a unit' : 'a room type'} first.</p>
      ) : (
        <div className="space-y-6">{roomTypes.map((t) => <RoomTypePhotos key={t.id} type={t} currency={currency} shortlet={shortlet} />)}</div>
      )}
    </Card>
  )
}

/** The hotel's logo on its booking site: an uploaded file (Upload / Replace / Remove) or an https link. */
function LogoField({ hotel, link, onLink }: { hotel: ContentHotelDetail; link: string; onLink: (v: string) => void }) {
  const upload = useUploadLogo()
  const remove = useRemoveLogo()
  const input = useRef<HTMLInputElement>(null)
  const uploaded = hotel.logoUploaded && hotel.logoUrl
  const preview = uploaded ? hotel.logoUrl : /^https:\/\/\S+$/.test(link.trim()) ? link.trim() : null

  function onFile(file: File | undefined) {
    if (input.current) input.current.value = ''
    if (!file) return
    const problem = checkLogo(file)
    if (problem) return toast.error(problem)
    upload.mutate({ hotelId: hotel.id, file }, {
      onSuccess: () => { onLink(''); toast.success('Logo uploaded') },
      onError: (err) => toast.fromError(err, 'Could not upload the logo'),
    })
  }

  return (
    <Field label="Logo" hint={uploaded
      ? 'Shown on this property\'s booking site. Pasting a link instead replaces this file.'
      : 'Upload a PNG, JPEG, WebP or AVIF (at most 2 MB), or paste an https link. Leave empty to show the name instead.'}>
      <div className="flex items-center gap-2">
        {preview && (
          <img src={preview} alt={`${hotel.name} logo`} className="h-10 w-auto max-w-28 shrink-0 rounded-lg border border-border bg-surface-2 object-contain p-1" />
        )}
        <Input type="url" placeholder={uploaded ? 'Uploaded file' : 'https://…/logo.png'} value={link} onChange={(e) => onLink(e.target.value)} aria-label="Logo link" />
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/avif" hidden onChange={(e) => onFile(e.target.files?.[0])} />
        <Button type="button" size="sm" variant="outline" loading={upload.isPending} onClick={() => input.current?.click()}>
          <Upload className="size-4" /> {uploaded ? 'Replace' : 'Upload'}
        </Button>
        {uploaded && (
          <Button type="button" size="sm" variant="ghost" aria-label="Remove logo" loading={remove.isPending}
            onClick={() => remove.mutate(hotel.id, { onSuccess: () => toast.success('Logo removed'), onError: (err) => toast.fromError(err) })}>
            <Trash2 className="size-4" />
          </Button>
        )}
      </div>
    </Field>
  )
}

function RoomTypePhotos({ type, currency, shortlet }: { type: ContentRoomType; currency: string; shortlet: boolean }) {
  const upload = useUploadPhoto()
  const move = useMovePhoto()
  const remove = useDeletePhoto()
  const input = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(0)
  const [deleting, setDeleting] = useState<RoomPhoto | null>(null)
  const busy = uploading > 0 || move.isPending || remove.isPending

  async function onFiles(files: FileList | null) {
    if (!files?.length) return
    const list = [...files]
    if (input.current) input.current.value = ''
    for (const file of list) {
      const problem = checkPhoto(file)
      if (problem) { toast.error(problem); continue }
      setUploading((n) => n + 1)
      try {
        await upload.mutateAsync({ roomTypeId: type.id, file })
        toast.success(`Added ${file.name} to ${type.name}`)
      } catch (err) {
        toast.fromError(err, `Could not upload ${file.name}`)
      } finally {
        setUploading((n) => n - 1)
      }
    }
  }

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-text">
          {type.name} <span className="font-normal text-subtle">· {type.roomCount} {shortlet ? 'unit' : 'room'}{type.roomCount === 1 ? '' : 's'} · {money(Number(type.basePrice), currency)}/night</span>
        </h3>
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/avif" multiple hidden onChange={(e) => onFiles(e.target.files)} />
        <Button size="sm" variant="outline" loading={uploading > 0} onClick={() => input.current?.click()}><Upload className="size-4" /> Upload photos</Button>
      </div>
      {type.photos.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border-strong px-4 py-6 text-center text-sm text-muted">No photos yet. Guests will see the property's cover instead.</p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {type.photos.map((p, i) => (
            <li key={p.id} className="group relative overflow-hidden rounded-2xl">
              <Img src={p.url.replace('w=1200', 'w=400')} alt={p.alt || type.name} className="aspect-[4/3] w-full" />
              {i === 0 && <span className="absolute left-2 top-2 rounded-lg bg-black/70 px-2 py-0.5 text-[11px] font-semibold text-white">Cover</span>}
              <div className="absolute inset-x-2 bottom-2 flex justify-end gap-1.5 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                {i > 0 && (
                  <PhotoButton label="Move earlier" disabled={busy} onClick={() => move.mutate({ id: p.id, sortOrder: i - 1 }, { onError: (err) => toast.fromError(err) })}>
                    <ArrowLeft className="size-3.5" />
                  </PhotoButton>
                )}
                {i > 0 && (
                  <PhotoButton label="Make cover" disabled={busy} onClick={() => move.mutate({ id: p.id, sortOrder: 0 }, {
                    onSuccess: () => toast.success(`New cover for ${type.name}`), onError: (err) => toast.fromError(err),
                  })}>
                    <Star className="size-3.5" />
                  </PhotoButton>
                )}
                {i < type.photos.length - 1 && (
                  <PhotoButton label="Move later" disabled={busy} onClick={() => move.mutate({ id: p.id, sortOrder: i + 1 }, { onError: (err) => toast.fromError(err) })}>
                    <ArrowRight className="size-3.5" />
                  </PhotoButton>
                )}
                <PhotoButton label="Delete photo" disabled={busy} onClick={() => setDeleting(p)}>
                  <Trash2 className="size-3.5" />
                </PhotoButton>
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmModal open={!!deleting} title="Delete this photo?" loading={remove.isPending}
        message={`It is removed from ${type.name}${deleting?.stored ? ', and the uploaded file is deleted from storage' : ''}.`}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id, {
          onSuccess: () => { toast.success('Photo deleted'); setDeleting(null) },
          onError: (err) => { toast.fromError(err); setDeleting(null) },
        })} />
    </section>
  )
}

function PhotoButton({ label, children, ...props }: { label: string; children: ReactNode; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} {...props}
      className="grid size-8 place-items-center rounded-xl bg-black/70 text-white backdrop-blur transition hover:bg-black/85 disabled:opacity-50">
      {children}
    </button>
  )
}

/** Room types (what guests book) and their units (the physical rooms the desk assigns). */
/** 'all' on the hotel page; the wizard shows 'types' (add and edit types) and 'rooms' (add units to them). */
export function RoomTypesCard({ hotel, mode = 'all' }: { hotel: ContentHotelDetail; mode?: 'all' | 'types' | 'rooms' }) {
  const { data: rooms } = useSuspenseQuery(roomsQuery())
  const [editing, setEditing] = useState<ContentRoomType | 'new' | null>(null)
  const [addingUnit, setAddingUnit] = useState<ContentRoomType | null>(null)
  const w = wordsFor(hotel.propertyType)
  const shortlet = hotel.propertyType === 'shortlet'
  const unitsOf = (t: ContentRoomType) => rooms.filter((r) => (r.roomTypeId ?? r.id) === t.id)
  return (
    <Card className="p-6">
      <SectionTitle icon={BedDouble} title={shortlet ? 'Units' : mode === 'types' ? 'Room types' : mode === 'rooms' ? 'Rooms' : 'Room types and rooms'}>
        {mode !== 'rooms' && <Button size="sm" onClick={() => setEditing('new')}><Plus className="size-4" /> Add {shortlet ? 'a unit' : 'room type'}</Button>}
      </SectionTitle>
      {oneUnitPerType && (
        <p className="-mt-3 mb-4 text-xs text-subtle">Demo mode keeps one {w.room} per {w.type}: a new one is added as a copy.</p>
      )}
      {hotel.roomTypes.length === 0 ? (
        <p className="rounded-2xl bg-surface-2 px-4 py-6 text-center text-sm text-muted">{shortlet ? 'No units yet. Add your first apartment or house.' : 'No room types yet. Add one, then add its rooms.'}</p>
      ) : (
        <ul className="divide-y divide-border rounded-2xl border border-border">
          {hotel.roomTypes.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium text-text">
                  {t.name} {t.isSample && <SampleBadge className="ml-1" />} {t.isActive === false && <ToneBadge tone="neutral" className="ml-1">Switched off</ToneBadge>}
                </p>
                <p className="text-xs text-subtle">
                  {money(Number(t.basePrice), hotel.currency)}/night · up to {t.maxAdults ?? '?'} adult{t.maxAdults === 1 ? '' : 's'}{t.maxChildren ? ` + ${t.maxChildren} ${t.maxChildren === 1 ? 'child' : 'children'}` : ''}{t.beds ? ` · ${t.beds}` : ''}{layoutLabel(t) && ` · ${layoutLabel(t)}`}
                </p>
                <p className="mt-1 flex flex-wrap gap-1.5 text-xs">
                  {unitsOf(t).map((r) => (
                    <Link key={r.id} to="/dashboard/rooms/$roomId" params={{ roomId: r.id }}
                      className={cn('rounded-lg px-2 py-0.5 font-medium', r.isActive === false ? 'bg-surface-3 text-subtle line-through' : 'bg-primary-soft text-primary hover:underline')}>
                      {r.roomNumber ?? r.name}{r.isSample && !t.isSample ? ' (sample)' : ''}
                    </Link>
                  ))}
                  {unitsOf(t).length === 0 && <span className="text-subtle">No {w.rooms} yet</span>}
                </p>
              </div>
              {mode !== 'types' && <Button size="sm" variant={mode === 'rooms' ? 'primary' : 'outline'} onClick={() => setAddingUnit(t)}><DoorOpen className="size-4" /> {shortlet ? 'Add one like it' : 'Add room'}</Button>}
              {mode !== 'rooms' && <Button size="sm" variant="ghost" onClick={() => setEditing(t)} aria-label={`Edit ${t.name}`}><Pencil className="size-4" /></Button>}
            </li>
          ))}
        </ul>
      )}
      {editing && <RoomTypeModal shortlet={shortlet} unitCount={hotel.roomTypes.reduce((n, t) => n + unitsOf(t).length, 0)} hotelId={hotel.id} currency={hotel.currency} type={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {addingUnit && <AddUnitModal shortlet={shortlet} type={addingUnit} onClose={() => setAddingUnit(null)} />}
    </Card>
  )
}

/** For a shortlet this is the whole unit: saving a new one makes the type and its first unit together. */
function RoomTypeModal({ shortlet, unitCount, hotelId, currency, type, onClose }: { shortlet: boolean; unitCount: number; hotelId: string; currency: string; type: ContentRoomType | null; onClose: () => void }) {
  const create = useCreateRoomType()
  const update = useUpdateRoomType()
  const addUnit = useAddUnit()
  const renameUnit = useUpdateUnit()
  const [unit, setUnit] = useState(`Unit ${unitCount + 1}`)
  const [f, setF] = useState<RoomTypeInput>({
    name: type?.name ?? '', description: type?.description ?? '', basePrice: Number(type?.basePrice ?? 100), maxAdults: type?.maxAdults ?? 2,
    maxChildren: type?.maxChildren ?? 0, beds: type?.beds ?? BED_PRESETS[0]!, sizeSqm: type?.sizeSqm ?? null, isActive: type?.isActive ?? true,
    bedrooms: type?.bedrooms ?? (shortlet && !type ? 1 : null), bathrooms: type?.bathrooms ?? (shortlet && !type ? 1 : null),
  })
  const set = <K extends keyof RoomTypeInput>(k: K, v: RoomTypeInput[K]) => setF((x) => ({ ...x, [k]: v }))
  const m = type ? update : create
  function save(e: FormEvent) {
    e.preventDefault()
    const done = { onSuccess: () => { toast.success(type ? `Saved ${f.name}` : `Added ${f.name}`, type ? undefined : { description: 'Now add its rooms (units).' }); onClose() } }
    if (type) update.mutate({ id: type.id, patch: f }, done)
    else if (shortlet) {
      create.mutate({ hotelId, input: f }, {
        onSuccess: async (made) => {
          try {
            // Demo mode has already made the unit with the type; it only needs its name.
            if (oneUnitPerType) await renameUnit.mutateAsync({ roomId: made.id, patch: { roomNumber: unit.trim() } })
            else await addUnit.mutateAsync({ roomTypeId: made.id, input: { roomNumber: unit.trim(), floor: null } })
            toast.success(`Added ${unit.trim()}`, { description: 'Add photos next, so guests can see it.' })
          } catch (err) {
            toast.fromError(err, `${f.name} was saved, but ${unit.trim()} could not be added to it`)
          }
          onClose()
        },
      })
    } else create.mutate({ hotelId, input: f }, done)
  }
  return (
    <Modal open onClose={onClose} title={type ? `Edit ${type.name}` : shortlet ? 'Add a unit' : 'Add a room type'}>
      <form onSubmit={save} className="space-y-4">
        {shortlet && !type && <Field label="Unit name or number" hint="What you and your team call it. Guests see the name below."><Input value={unit} onChange={(e) => setUnit(e.target.value)} required maxLength={20} /></Field>}
        <Field label={shortlet ? 'Name guests see' : 'Name'}><Input value={f.name} onChange={(e) => set('name', e.target.value)} required maxLength={120} placeholder={shortlet ? 'Two-bedroom apartment' : 'Deluxe King'} /></Field>
        <Field label="Description"><Textarea value={f.description} onChange={(e) => set('description', e.target.value)} maxLength={4000} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`Price per night (${currency})`}><Input type="number" min={0} step="0.01" value={f.basePrice} onChange={(e) => set('basePrice', Number(e.target.value))} required /></Field>
          <Field label="Size in m² (optional)"><Input type="number" min={1} value={f.sizeSqm ?? ''} onChange={(e) => set('sizeSqm', e.target.value ? Number(e.target.value) : null)} /></Field>
          <Field label={shortlet ? 'Bedrooms (0 for a studio)' : 'Bedrooms (optional)'}><Input type="number" min={0} max={20} value={f.bedrooms ?? ''} required={shortlet} onChange={(e) => set('bedrooms', e.target.value === '' ? null : Number(e.target.value))} /></Field>
          <Field label={shortlet ? 'Bathrooms' : 'Bathrooms (optional)'}><Input type="number" min={0} max={20} value={f.bathrooms ?? ''} required={shortlet} onChange={(e) => set('bathrooms', e.target.value === '' ? null : Number(e.target.value))} /></Field>
          <Field label="Adults (max)"><Input type="number" min={1} max={20} value={f.maxAdults} onChange={(e) => set('maxAdults', Number(e.target.value))} required /></Field>
          <Field label="Children (max)"><Input type="number" min={0} max={20} value={f.maxChildren} onChange={(e) => set('maxChildren', Number(e.target.value))} required /></Field>
        </div>
        <Field label="Beds">
          <Select value={f.beds ?? ''} onChange={(e) => set('beds', e.target.value || null)}>
            <option value="">Not set</option>
            {[...new Set([...BED_PRESETS, ...(f.beds ? [f.beds] : [])])].map((b) => <option key={b} value={b}>{b}</option>)}
          </Select>
        </Field>
        <Switch checked={f.isActive} onChange={(v) => set('isActive', v)} label="Offered to guests" hint="Switched off, guests and the desk can't book it; stays already booked are kept." />
        {m.error && <ErrorNote>{m.error.message}</ErrorNote>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={m.isPending || addUnit.isPending || renameUnit.isPending}>{type ? 'Save' : shortlet ? 'Add unit' : 'Add room type'}</Button>
        </div>
      </form>
    </Modal>
  )
}

function AddUnitModal({ shortlet, type, onClose }: { shortlet: boolean; type: ContentRoomType; onClose: () => void }) {
  const add = useAddUnit()
  const [roomNumber, setRoomNumber] = useState('')
  const [floor, setFloor] = useState('')
  function save(e: FormEvent) {
    e.preventDefault()
    add.mutate({ roomTypeId: type.id, input: { roomNumber, floor: floor === '' ? null : Number(floor) } }, {
      onSuccess: () => { toast.success(`Added ${shortlet ? '' : 'room '}${roomNumber} to ${type.name}`); onClose() },
    })
  }
  return (
    <Modal open onClose={onClose} title={shortlet ? `Another unit like ${type.name}` : `Add a ${type.name} room`}>
      <form onSubmit={save} className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label={shortlet ? 'Unit name or number' : 'Room number'} hint="Unique at this property."><Input value={roomNumber} onChange={(e) => setRoomNumber(e.target.value)} required maxLength={20} placeholder={shortlet ? 'Unit 2' : '204'} /></Field>
          <Field label="Floor (optional)"><Input type="number" min={-5} max={200} value={floor} onChange={(e) => setFloor(e.target.value)} /></Field>
        </div>
        {add.error && <ErrorNote>{add.error.message}</ErrorNote>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={add.isPending}><DoorOpen className="size-4" /> Add {shortlet ? 'unit' : 'room'}</Button>
        </div>
      </form>
    </Modal>
  )
}

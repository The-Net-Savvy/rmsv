/**
 * Stage 18.8: the super-admin panel. Every organization and its properties, approve / suspend / reactivate,
 * and basic platform counts. Only the super admin (main admin) reaches it; Postgres refuses everyone else too.
 */
import { useMemo, useState, type FormEvent } from 'react'
import { queryOptions, useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { BadgeCheck, Building2, CalendarCheck, CirclePause, CirclePlay, Clock, ExternalLink, Globe, Hourglass, PhoneCall, Search, UsersRound } from 'lucide-react'
import { Button, Card, Field, Input, Modal, Textarea } from '../../components/ui'
import { PageBanner, BannerStats } from '../../components/PageBanner'
import { RegisterHotelCard } from '../../components/admin/RegisterHotelCard'
import { PreviewsCard } from '../../components/admin/PreviewsCard'
import { ToneBadge, type StatusTone } from '../../components/shared'
import { awaiting, platformApi, SUSPEND_REASON_MAX } from '../../lib/platform-api'
import { demoRequestsApi, type DemoRequestChange } from '../../lib/demo-requests-api'
import { DEMO_STATUS, demoRequestsQuery, whenLabel } from './demo'
import { hrefOn, site } from '../../lib/tenant'
import { IMG } from '../../lib/seed'
import { toast } from '../../lib/toast'
import type { DemoRequest, PlanName, PlatformOrganization, PlatformProperty, PropertyStatus } from '../../lib/types'
import { GRACE_DAYS, PLAN_NAME, plansFor } from '../../lib/plans'
import { typeLabel } from '../../lib/property-types'
import { content } from '../../lib/content-api'
import { cn } from '../../lib/utils'

export const platformQuery = () => queryOptions({ queryKey: ['platform'], queryFn: () => platformApi.overview() })

type Filter = 'all' | 'review' | 'setup' | 'active' | 'suspended'
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'review', label: 'Awaiting review' },
  { id: 'setup', label: 'Being set up' },
  { id: 'active', label: 'Live' },
  { id: 'suspended', label: 'Suspended' },
]
const matches = (p: PlatformProperty, f: Filter) =>
  f === 'all' || (f === 'review' ? awaiting(p) : f === 'setup' ? p.status === 'pending' && !p.submittedAt : p.status === f)

/** The property's own booking site (SaaS), or its page in the catalogue (single-tenant). */
const siteOf = (slug: string) => (site.root ? hrefOn({ slug }) : `/hotels/${slug}`)
const date = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

export function PlatformPage() {
  const { data } = useSuspenseQuery(platformQuery())
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const t = data.totals

  const orgs = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return data.organizations
      .map((o) => {
        const orgHit = !needle || [o.name, o.owner?.email, o.owner?.name].some((s) => s?.toLowerCase().includes(needle))
        const properties = o.properties.filter((p) => matches(p, filter)
          && (orgHit || [p.name, p.slug, p.city, p.country].some((s) => s.toLowerCase().includes(needle))))
        return { ...o, properties, total: o.properties.length }
      })
      .filter((o) => o.properties.length > 0 || (filter === 'all' && !q.trim()))
  }, [data, filter, q])

  const count = (f: Filter) => data.organizations.reduce((n, o) => n + o.properties.filter((p) => matches(p, f)).length, 0)

  return (
    <div className="space-y-6">
      <PageBanner
        image={IMG.resort}
        chip={t.awaitingReview === 0 ? 'Nothing is waiting for review' : t.awaitingReview === 1 ? '1 property is waiting for you' : `${t.awaitingReview} properties are waiting for you`}
        eyebrow="Platform"
        title="Every property on Roomsville,"
        accent="in one place."
        subtitle="Approve properties their owners have submitted, suspend one that breaks the rules, and bring it back when it's sorted. Owners are told each time."
        aside={<BannerStats items={[
          { label: 'Live', value: t.active },
          { label: 'To review', value: t.awaitingReview },
          { label: 'Suspended', value: t.suspended },
        ]} />}
      />

      <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Tile icon={Clock} label="Awaiting review" value={t.awaitingReview} hint={`${t.pending - t.awaitingReview} still being set up`} />
        <Tile icon={BadgeCheck} label="Live properties" value={t.active} hint={`of ${t.properties} in all`} />
        <Tile icon={Building2} label="Organizations" value={t.organizations} hint={`${t.newOrganizations30d} new in the last 30 days`} />
        <Tile icon={CalendarCheck} label="Bookings" value={t.bookings30d} hint="confirmed, last 30 days" />
        <Tile icon={UsersRound} label="Staff" value={t.staff} hint="across organizations" />
        <Tile icon={Hourglass} label="On free trial" value={t.onTrial} hint={`${t.trialEnded} trial${t.trialEnded === 1 ? '' : 's'} ended, not subscribed`} />
      </dl>

      <DemoRequests />
      <RegisterHotelCard />
      <PreviewsCard />

      <div className="flex flex-wrap items-center gap-3">
        <div role="tablist" aria-label="Show properties" className="flex flex-wrap gap-1 rounded-2xl bg-surface-2 p-1">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}
              className={cn('rounded-xl px-3 py-1.5 text-sm font-medium transition',
                filter === f.id ? 'bg-surface text-strong shadow-sm' : 'text-muted hover:text-text')}>
              {f.label} <span className="ml-1 text-subtle">{count(f.id)}</span>
            </button>
          ))}
        </div>
        <label className="relative ml-auto w-full sm:w-72">
          <span className="sr-only">Search organizations and properties</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, owner, city…" className="pl-9" />
        </label>
      </div>

      {orgs.length === 0
        ? <Card className="p-10 text-center text-sm text-muted">No properties match. Try another filter or search.</Card>
        : orgs.map((o) => <OrganizationCard key={o.id} org={o} />)}
    </div>
  )
}

/** Demo calls owners asked for: confirm a time (or a new one), mark done, or cancel. Open requests only. */
function DemoRequests() {
  const { data } = useSuspenseQuery(demoRequestsQuery('open'))
  if (data.length === 0) return null
  return (
    <Card className="overflow-hidden p-0">
      <header className="flex items-center gap-2 border-b border-border px-5 py-4">
        <PhoneCall className="size-4 text-primary" />
        <h2 className="text-lg font-semibold text-strong">Demo requests</h2>
        <span className="text-sm text-muted">{data.length} open</span>
      </header>
      <ul className="divide-y divide-border">{data.map((r) => <DemoRequestRow key={r.id} r={r} />)}</ul>
    </Card>
  )
}

/** A datetime-local value (local time) for an ISO instant, and back. */
const toLocalInput = (ms: number) => { const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000); return d.toISOString().slice(0, 16) }

function DemoRequestRow({ r }: { r: DemoRequest }) {
  const qc = useQueryClient()
  const [dialog, setDialog] = useState<'confirm' | 'cancel' | null>(null)
  const [when, setWhen] = useState(() => toLocalInput(r.scheduledAt ? Date.parse(r.scheduledAt) : Math.ceil((Date.now() + 86_400_000) / 3_600_000) * 3_600_000))
  const [link, setLink] = useState(r.meetingLink ?? '')
  const [message, setMessage] = useState(r.message)
  const change = useMutation({
    mutationFn: (v: DemoRequestChange) => demoRequestsApi.setStatus(r.id, v),
    onSuccess: (next) => {
      toast.success(next.status === 'confirmed' ? `Demo with ${r.organizationName ?? 'the owner'} booked` : next.status === 'completed' ? 'Demo marked done' : 'Demo request cancelled',
        { description: next.status === 'completed' ? undefined : `${r.contactName} has been emailed.` })
      setDialog(null)
      void qc.invalidateQueries({ queryKey: ['demo-requests'] })
    },
    onError: (err) => toast.fromError(err, 'Could not update the demo request'),
  })
  const confirm = (e: FormEvent) => {
    e.preventDefault()
    const ms = Date.parse(when)
    if (Number.isNaN(ms) || ms <= Date.now()) { toast.error('Pick a time in the future for the call'); return }
    change.mutate({ action: 'confirm', scheduledAt: new Date(ms).toISOString(), meetingLink: link.trim() || null, message: message.trim() || null })
  }
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 font-semibold text-strong">
          {r.organizationName ?? 'Organization'} <ToneBadge tone={DEMO_STATUS[r.status].tone}>{DEMO_STATUS[r.status].label}</ToneBadge>
        </p>
        <p className="mt-0.5 text-sm text-text">{r.contactName} · <a href={`tel:${r.phone.replace(/[^\d+]/g, '')}`} className="hover:underline">{r.phone}</a> · {r.contactEmail}</p>
        <p className="mt-1 text-sm text-muted">
          {r.status === 'confirmed' && r.scheduledAt ? <>Call {whenLabel(r.scheduledAt)}{r.meetingLink ? ' · has a meeting link' : ' · by phone'}</> : <>Suits them: {r.preferredTimes}</>}
        </p>
        {r.notes && <p className="mt-1 text-sm text-muted">Wants to see: {r.notes}</p>}
        <p className="mt-1 text-xs text-subtle">Asked {date(r.createdAt)}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => setDialog('confirm')}>{r.status === 'confirmed' ? 'Change time' : 'Confirm a time'}</Button>
        {r.status === 'confirmed' && (
          <Button size="sm" variant="outline" loading={change.isPending && change.variables?.action === 'complete'} disabled={change.isPending}
            onClick={() => change.mutate({ action: 'complete' })}>Mark done</Button>
        )}
        <Button size="sm" variant="outline" onClick={() => setDialog('cancel')}>Cancel</Button>
      </div>

      <Modal open={dialog === 'confirm'} onClose={() => setDialog(null)} title={`Demo with ${r.organizationName ?? r.contactName}`}>
        <form onSubmit={confirm} className="space-y-4">
          <p className="text-sm text-muted">Suits them: {r.preferredTimes}</p>
          <Field label="Date and time" hint={`In your time zone (${Intl.DateTimeFormat().resolvedOptions().timeZone}).`}>
            <Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} required />
          </Field>
          <Field label="Meeting link (optional)" hint={`Leave empty to call them on ${r.phone}.`}>
            <Input type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://meet.google.com/…" maxLength={500} />
          </Field>
          <Field label="Message (optional)">
            <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={3} maxLength={500} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setDialog(null)}>Back</Button>
            <Button type="submit" loading={change.isPending}>Confirm and email them</Button>
          </div>
        </form>
      </Modal>
      <Modal open={dialog === 'cancel'} onClose={() => setDialog(null)} title="Cancel this demo request?">
        <div className="space-y-4">
          <p className="text-sm text-muted">{r.contactName} will be emailed and can ask for another one.</p>
          <Field label="Message (optional)">
            <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={3} maxLength={500} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setDialog(null)}>Keep it</Button>
            <Button variant="danger" loading={change.isPending} onClick={() => change.mutate({ action: 'cancel', message: message.trim() || null })}>Cancel request</Button>
          </div>
        </div>
      </Modal>
    </li>
  )
}

function Tile({ icon: Icon, label, value, hint }: { icon: typeof Clock; label: string; value: number; hint: string }) {
  return (
    <div className="rounded-3xl border border-border bg-surface p-4">
      <dt className="flex items-center gap-1.5 text-xs font-medium text-subtle"><Icon className="size-3.5" /> {label}</dt>
      <dd className="mt-1 text-2xl font-semibold text-strong">{value}</dd>
      <dd className="text-xs text-muted">{hint}</dd>
    </div>
  )
}

function OrganizationCard({ org }: { org: PlatformOrganization & { total: number } }) {
  return (
    <Card className="overflow-hidden p-0">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-strong">
            {org.name}
            {org.isDefault && <ToneBadge tone="neutral" dot={false}>Original</ToneBadge>}
          </h2>
          <p className="mt-0.5 text-sm text-muted">
            {org.owner ? <>Owner: {org.owner.name ? `${org.owner.name} · ` : ''}{org.owner.email}</> : unowned(org) ? 'No owner yet: hand it over under Register a property' : 'No owner on record'}
          </p>
          {!org.isDefault && <SubscriptionBar org={org} />}
        </div>
        <p className="text-right text-xs text-subtle">
          Joined {date(org.createdAt)}<br />
          {org.members === 1 ? '1 team member' : `${org.members} team members`} · {org.total === 1 ? '1 property' : `${org.total} properties`}
        </p>
      </header>
      {org.properties.length === 0
        ? <p className="px-5 py-4 text-sm text-muted">No properties yet.</p>
        : <ul className="divide-y divide-border">{org.properties.map((p) => <PropertyRow key={p.id} p={p} />)}</ul>}
    </Card>
  )
}

/** Registered by the super admin and not handed over yet: its trial has not started. */
const unowned = (o: PlatformOrganization) => o.subscription === 'trial' && !o.trialEndsAt

/** Stage 18.10: the organization's trial or plan, and the super admin's two moves (mark subscribed, extend the trial). */
function SubscriptionBar({ org }: { org: PlatformOrganization }) {
  const qc = useQueryClient()
  // Shortlet plans are for organizations with nothing but shortlets (Postgres refuses the rest).
  const { data } = useSuspenseQuery(platformQuery())
  const all = data.organizations.find((o) => o.id === org.id)?.properties ?? []
  const shortlet = all.length > 0 && all.every((p) => p.propertyType === 'shortlet')
  const [plan, setPlan] = useState<PlanName>(org.plan ?? (shortlet ? 'business' : 'starter'))
  const change = useMutation({
    mutationFn: (v: { action: 'activate'; plan: PlanName } | { action: 'extend'; days: number }) => platformApi.setSubscription(org.id, v),
    onSuccess: (r) => {
      toast.success(r.subscription === 'active' ? `${org.name} is subscribed` : `${org.name}'s trial now ends ${date(r.trialEndsAt!)}`,
        { description: r.subscription === 'active' ? 'Its booking sites are open and its owners have been told.' : undefined })
      void qc.invalidateQueries({ queryKey: ['platform'] })
    },
    onError: (err) => toast.fromError(err, `Could not change ${org.name}'s subscription`),
  })
  const planName = org.plan ? PLAN_NAME[org.plan] : undefined
  const ends = org.trialEndsAt ? Date.parse(org.trialEndsAt) : null
  let badge: { tone: StatusTone; text: string }
  const paid = org.paidUntil ? Date.parse(org.paidUntil) : null
  if (org.subscription === 'active' && org.locked) badge = { tone: 'danger', text: `${planName ?? 'Subscription'} ran out ${date(org.paidUntil!)} · paused` }
  else if (org.subscription === 'active' && paid && paid <= Date.now()) badge = { tone: 'warning', text: `${planName ?? 'Subscription'} · payment due since ${date(org.paidUntil!)}` }
  else if (org.subscription === 'active') badge = { tone: 'success', text: `${planName ? `Subscribed · ${planName}` : 'Subscribed'}${paid ? ` · paid until ${date(org.paidUntil!)}` : ''}` }
  else if (org.removalHeldAt) badge = { tone: 'danger', text: 'Trial ended · kept: guests booked or paid there' }
  else if (org.locked && ends) badge = { tone: 'danger', text: `Trial ended · removed ${date(new Date(ends + GRACE_DAYS * 86_400_000).toISOString())} unless subscribed` }
  else if (unowned(org)) badge = { tone: 'neutral', text: 'Waiting for its owner · trial not started' }
  else badge = { tone: 'warning', text: ends ? `Free trial · ends ${date(org.trialEndsAt!)}` : 'Free trial' }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <ToneBadge tone={badge.tone}>{badge.text}</ToneBadge>
      {org.subscription === 'trial' && !unowned(org) && (
        <>
          <label className="sr-only" htmlFor={`plan-${org.id}`}>Plan for {org.name}</label>
          <select id={`plan-${org.id}`} value={plan} onChange={(e) => setPlan(e.target.value as PlanName)}
            className="h-9 rounded-xl border border-border bg-surface px-3 text-sm text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
            {plansFor(shortlet ? 'shortlet' : 'hotel').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <Button size="sm" loading={change.isPending && change.variables?.action === 'activate'} disabled={change.isPending}
            onClick={() => change.mutate({ action: 'activate', plan })}>Mark subscribed</Button>
          <Button size="sm" variant="outline" loading={change.isPending && change.variables?.action === 'extend'} disabled={change.isPending}
            onClick={() => change.mutate({ action: 'extend', days: 7 })}>Extend trial 7 days</Button>
        </>
      )}
    </div>
  )
}

const STATUS: Record<PropertyStatus, { tone: StatusTone; label: string }> = {
  pending: { tone: 'warning', label: 'Pending' },
  active: { tone: 'success', label: 'Live' },
  suspended: { tone: 'danger', label: 'Suspended' },
}

function PropertyRow({ p }: { p: PlatformProperty }) {
  const qc = useQueryClient()
  const [dialog, setDialog] = useState<'approve' | 'suspend' | 'reactivate' | 'domain' | null>(null)
  const [reason, setReason] = useState('')
  const move = useMutation({
    mutationFn: (v: { status: 'active' | 'suspended'; reason?: string }) => platformApi.setPropertyStatus(p.id, v.status, v.reason),
    onSuccess: (r) => {
      toast.success(r.status === 'suspended' ? `${p.name} is suspended` : dialog === 'approve' ? `${p.name} is approved and live` : `${p.name} is live again`,
        { description: 'Its owners have been told.' })
      setDialog(null)
      setReason('')
      void qc.invalidateQueries({ queryKey: ['platform'] })
      void qc.invalidateQueries({ queryKey: ['hotels'] })
    },
    onError: (err) => toast.fromError(err, `Could not change ${p.name}`),
  })
  const connect = useMutation({
    mutationFn: () => content.connectDomain(p.id),
    onSuccess: (d) => {
      toast.success(`${d.domain} now opens ${p.name}`, { description: 'Its owners have been told.' })
      setDialog(null)
      void qc.invalidateQueries({ queryKey: ['platform'] })
      void qc.invalidateQueries({ queryKey: ['hotels'] })
    },
    onError: (err) => toast.fromError(err, 'Could not connect the domain'),
  })
  const s = STATUS[p.status]
  const label = awaiting(p) ? 'Awaiting review' : p.status === 'pending' ? 'Being set up' : s.label
  const why = p.lastChange?.to === p.status ? p.lastChange.reason : null

  function suspend(e: FormEvent) {
    e.preventDefault()
    if (reason.trim()) move.mutate({ status: 'suspended', reason })
  }

  return (
    <li className="grid gap-3 px-5 py-4 md:grid-cols-[minmax(0,1.4fr)_minmax(17rem,1fr)_auto] md:items-center">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/dashboard/hotels/$hotelId" params={{ hotelId: p.id }} className="truncate font-semibold text-strong hover:text-primary">{p.name}</Link>
          <ToneBadge tone={awaiting(p) ? 'info' : s.tone}>{label}</ToneBadge>
          {(p.propertyType ?? 'hotel') !== 'hotel' && <ToneBadge tone="neutral" dot={false}>{typeLabel(p.propertyType)}</ToneBadge>}
        </div>
        <p className="mt-0.5 text-sm text-muted">
          {p.city}, {p.country} ·{' '}
          <a href={siteOf(p.slug)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-primary">
            {site.root ? `${p.slug}.${site.root}` : `/hotels/${p.slug}`} <ExternalLink className="size-3" />
          </a>
        </p>
        {why && <p className="mt-1 text-xs text-danger">Reason: {why}</p>}
        {p.customDomain && (
          <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted">
            <Globe className="size-3.5 text-primary" />
            {p.customDomain.status === 'connected' ? <>Own domain: <strong className="text-text">{p.customDomain.domain}</strong></>
              : <>Wants the domain <strong className="text-text">{p.customDomain.domain}</strong> <button type="button" onClick={() => setDialog('domain')} className="font-semibold text-primary hover:underline">Connect it</button></>}
          </p>
        )}
        {p.status === 'pending' && (
          <p className="mt-1 text-xs text-subtle">
            {p.submittedAt ? `Submitted ${date(p.submittedAt)}` : 'Not submitted yet: its team is still setting it up'}
            {p.problems > 0 && ` · ${p.problems === 1 ? '1 thing' : `${p.problems} things`} still missing`}
          </p>
        )}
      </div>
      <dl className="grid grid-cols-3 gap-2 text-sm">
        <Stat label={p.propertyType === 'shortlet' ? 'Units' : 'Rooms'} value={p.rooms} />
        <Stat label="Bookings 30d" value={p.bookings30d} />
        <Stat label="Upcoming" value={p.upcoming} />
      </dl>
      <div className="flex flex-wrap gap-2 md:justify-end">
        {/* Not submitted yet: the line under its name says so, and there is nothing to approve. */}
        {p.status === 'pending' && p.submittedAt && (
          <Button size="sm" variant="success" disabled={p.problems > 0} onClick={() => setDialog('approve')}>
            <BadgeCheck className="size-4" /> Approve
          </Button>
        )}
        {p.status === 'active' && (
          <Button size="sm" variant="danger" onClick={() => setDialog('suspend')}><CirclePause className="size-4" /> Suspend</Button>
        )}
        {p.status === 'suspended' && (
          <Button size="sm" variant="outline" onClick={() => setDialog('reactivate')}><CirclePlay className="size-4" /> Reactivate</Button>
        )}
      </div>

      <GoLiveModal open={dialog === 'approve' || dialog === 'reactivate'} loading={move.isPending}
        title={`${dialog === 'reactivate' ? 'Reactivate' : 'Approve'} ${p.name}?`} confirm={dialog === 'reactivate' ? 'Reactivate' : 'Approve'}
        text={dialog === 'reactivate' ? 'Guests can find and book it again straight away. Its owners are told.'
          : 'It goes live at once: guests can find it on its own address and book it. Its owners are told. You can suspend it later if needed.'}
        onConfirm={() => move.mutate({ status: 'active' })} onClose={() => setDialog(null)} />
      <Modal open={dialog === 'domain'} onClose={() => setDialog(null)} title={`Connect ${p.customDomain?.domain}?`}>
        <div className="space-y-4 text-sm text-muted">
          <p>Do these first; the button below only switches it on in Roomsville:</p>
          <ol className="list-decimal space-y-2 pl-5">
            <li>In Vercel, open the project, then Settings → Domains, and add <strong className="text-text">{p.customDomain?.domain}</strong> (and its www. form).</li>
            <li>Send the owner the DNS records Vercel shows, and wait until Vercel says the domain is valid.</li>
            <li>In Supabase, under Authentication → URL Configuration, add <strong className="break-all text-text">https://{p.customDomain?.domain}/**</strong> to the redirect addresses, so guests can sign in there.</li>
          </ol>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="outline" onClick={() => setDialog(null)}>Not yet</Button>
            <Button loading={connect.isPending} onClick={() => connect.mutate()}>It's ready: switch it on</Button>
          </div>
        </div>
      </Modal>
      <Modal open={dialog === 'suspend'} onClose={() => setDialog(null)} title={`Suspend ${p.name}?`}>
        <form onSubmit={suspend} className="space-y-4">
          <p className="text-sm leading-relaxed text-muted">
            Guests can no longer find or book it, and its address shows a "paused" page. Bookings already made stay as they are
            {p.upcoming > 0 && <> ({p.upcoming === 1 ? '1 upcoming stay' : `${p.upcoming} upcoming stays`})</>}. You can reactivate it at any time.
          </p>
          <Field label="Why? Its owners will see this" hint={`${reason.trim().length}/${SUSPEND_REASON_MAX}`}>
            <Textarea value={reason} maxLength={SUSPEND_REASON_MAX} required autoFocus onChange={(e) => setReason(e.target.value)}
              placeholder="For example: guests reported the address is wrong. Fix it, then contact us." />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
            <Button type="submit" variant="danger" loading={move.isPending} disabled={!reason.trim()}>Suspend</Button>
          </div>
        </form>
      </Modal>
    </li>
  )
}

/** Approve or reactivate: both put the property live (a positive action, so not the red confirm dialog). */
function GoLiveModal({ open, title, text, confirm, loading, onConfirm, onClose }: {
  open: boolean; title: string; text: string; confirm: string; loading: boolean; onConfirm: () => void; onClose: () => void
}) {
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <p className="text-sm leading-relaxed text-muted">{text}</p>
      <div className="mt-6 flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="button" variant="success" loading={loading} onClick={onConfirm}>
          {confirm === 'Reactivate' ? <CirclePlay className="size-4" /> : <BadgeCheck className="size-4" />} {confirm}
        </Button>
      </div>
    </Modal>
  )
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-2xl bg-surface-2 px-3 py-2">
      <dt className="text-[11px] font-medium uppercase leading-tight tracking-wide text-subtle">{label}</dt>
      <dd className="font-semibold text-text">{value}</dd>
    </div>
  )
}

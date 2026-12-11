/**
 * Stage 18.8: the super-admin panel. Every organization and its properties, approve / suspend / reactivate,
 * and basic platform counts. Only the super admin (main admin) reaches it; Postgres refuses everyone else too.
 */
import { useMemo, useState, type FormEvent } from 'react'
import { queryOptions, useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { BadgeCheck, Building2, CalendarCheck, CirclePause, CirclePlay, Clock, ExternalLink, Hourglass, Search, UsersRound } from 'lucide-react'
import { Button, Card, Field, Input, Modal, Textarea } from '../../components/ui'
import { PageBanner, BannerStats } from '../../components/PageBanner'
import { ToneBadge, type StatusTone } from '../../components/shared'
import { awaiting, platformApi, SUSPEND_REASON_MAX } from '../../lib/platform-api'
import { hrefOn, site } from '../../lib/tenant'
import { IMG } from '../../lib/seed'
import { toast } from '../../lib/toast'
import type { PlanName, PlatformOrganization, PlatformProperty, PropertyStatus } from '../../lib/types'
import { GRACE_DAYS, PLANS } from '../../lib/plans'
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
        title="Every hotel on Roomsville,"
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
        <Tile icon={UsersRound} label="Hotel staff" value={t.staff} hint="across organizations" />
        <Tile icon={Hourglass} label="On free trial" value={t.onTrial} hint={`${t.trialEnded} trial${t.trialEnded === 1 ? '' : 's'} ended, not subscribed`} />
      </dl>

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
            {org.owner ? <>Owner: {org.owner.name ? `${org.owner.name} · ` : ''}{org.owner.email}</> : 'No owner on record'}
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

/** Stage 18.10: the organization's trial or plan, and the super admin's two moves (mark subscribed, extend the trial). */
function SubscriptionBar({ org }: { org: PlatformOrganization }) {
  const qc = useQueryClient()
  const [plan, setPlan] = useState<PlanName>(org.plan ?? 'starter')
  const change = useMutation({
    mutationFn: (v: { action: 'activate'; plan: PlanName } | { action: 'extend'; days: number }) => platformApi.setSubscription(org.id, v),
    onSuccess: (r) => {
      toast.success(r.subscription === 'active' ? `${org.name} is subscribed` : `${org.name}'s trial now ends ${date(r.trialEndsAt!)}`,
        { description: r.subscription === 'active' ? 'Its booking sites are open and its owners have been told.' : undefined })
      void qc.invalidateQueries({ queryKey: ['platform'] })
    },
    onError: (err) => toast.fromError(err, `Could not change ${org.name}'s subscription`),
  })
  const planName = PLANS.find((p) => p.id === org.plan)?.name
  const ends = org.trialEndsAt ? Date.parse(org.trialEndsAt) : null
  let badge: { tone: StatusTone; text: string }
  if (org.subscription === 'active') badge = { tone: 'success', text: planName ? `Subscribed · ${planName}` : 'Subscribed' }
  else if (org.removalHeldAt) badge = { tone: 'danger', text: 'Trial ended · kept: guests booked or paid there' }
  else if (org.locked && ends) badge = { tone: 'danger', text: `Trial ended · removed ${date(new Date(ends + GRACE_DAYS * 86_400_000).toISOString())} unless subscribed` }
  else badge = { tone: 'warning', text: ends ? `Free trial · ends ${date(org.trialEndsAt!)}` : 'Free trial' }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <ToneBadge tone={badge.tone}>{badge.text}</ToneBadge>
      {org.subscription === 'trial' && (
        <>
          <label className="sr-only" htmlFor={`plan-${org.id}`}>Plan for {org.name}</label>
          <select id={`plan-${org.id}`} value={plan} onChange={(e) => setPlan(e.target.value as PlanName)}
            className="h-9 rounded-xl border border-border bg-surface px-3 text-sm text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
            {PLANS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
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
  const [dialog, setDialog] = useState<'approve' | 'suspend' | 'reactivate' | null>(null)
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
        </div>
        <p className="mt-0.5 text-sm text-muted">
          {p.city}, {p.country} ·{' '}
          <a href={siteOf(p.slug)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-primary">
            {site.root ? `${p.slug}.${site.root}` : `/hotels/${p.slug}`} <ExternalLink className="size-3" />
          </a>
        </p>
        {why && <p className="mt-1 text-xs text-danger">Reason: {why}</p>}
        {p.status === 'pending' && (
          <p className="mt-1 text-xs text-subtle">
            {p.submittedAt ? `Submitted ${date(p.submittedAt)}` : 'Not submitted yet: its team is still setting it up'}
            {p.problems > 0 && ` · ${p.problems === 1 ? '1 thing' : `${p.problems} things`} still missing`}
          </p>
        )}
      </div>
      <dl className="grid grid-cols-3 gap-2 text-sm">
        <Stat label="Rooms" value={p.rooms} />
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

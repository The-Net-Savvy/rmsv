/**
 * Platform → Register a property: set up a hotel's or shortlet's real booking site before its owner has an account, send them the private
 * link, and hand the hotel over once they agree. Their free trial starts at the hand-over.
 */
import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Copy, ExternalLink, Hotel, KeyRound, RefreshCw, Trash2 } from 'lucide-react'
import { privateLink, registrationsApi, registrationsQuery } from '../../lib/register-api'
import { TRIAL_DAYS } from '../../lib/plans'
import { site } from '../../lib/tenant'
import { toast } from '../../lib/toast'
import { PROPERTY_TYPES } from '../../lib/property-types'
import type { PropertyType, RegisteredHotel } from '../../lib/types'
import { CURRENCIES } from '../../lib/utils'
import { ToneBadge } from '../shared'
import { Button, Card, Field, Input, Modal, Select } from '../ui'
import { suggestSlug } from './PreviewsCard'

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const root = site.root ?? 'roomsville.com'
const EMPTY = { name: '', city: '', phone: '', country: 'Nigeria', currency: 'NGN', propertyType: 'hotel' as PropertyType }

function useRefresh() {
  const qc = useQueryClient()
  return () => { for (const key of ['hotel-registrations', 'platform', 'hotels']) void qc.invalidateQueries({ queryKey: [key] }) }
}

export function RegisterHotelCard() {
  const { data } = useSuspenseQuery(registrationsQuery())
  const refresh = useRefresh()
  const [f, setF] = useState(EMPTY)
  const [slug, setSlug] = useState<string | null>(null)
  const address = slug ?? suggestSlug(f.name)
  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value } as typeof EMPTY)
  const register = useMutation({
    mutationFn: () => registrationsApi.register({ ...f, slug: address }),
    onSuccess: (h) => {
      toast.success(`${h.name} is registered`, { description: 'Copy its private link from the list and send it to the owner.' })
      setF({ ...EMPTY, country: f.country, currency: f.currency, propertyType: f.propertyType }); setSlug(null)
      refresh()
    },
    onError: (err) => toast.fromError(err, 'Could not register the property'),
  })
  const submit = (e: FormEvent) => { e.preventDefault(); register.mutate() }
  // Live hotels are done here: they are in the list of properties below.
  const rows = data.filter((h) => h.status === 'pending')

  return (
    <Card className="overflow-hidden p-0">
      <header className="border-b border-border px-5 py-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-strong"><Hotel className="size-4 text-primary" /> Register a property</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Sets up the property's own booking site with sample rooms (or a sample unit). Anyone with its address can see it, marked as an example, and no booking can be completed.
          When the owner says yes, hand it over: they choose a password and their {TRIAL_DAYS}-day free trial starts.
        </p>
      </header>
      <form onSubmit={submit} className="grid items-start gap-3 border-b border-border px-5 py-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Property type">
          <Select value={f.propertyType} onChange={set('propertyType')}>
            {PROPERTY_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </Select>
        </Field>
        <Field label="Property name"><Input value={f.name} onChange={set('name')} required minLength={2} maxLength={120} /></Field>
        <Field label="Area or city"><Input value={f.city} onChange={set('city')} required maxLength={80} placeholder="Ikeja, Lagos" /></Field>
        <Field label="Phone (optional)"><Input type="tel" value={f.phone} onChange={set('phone')} maxLength={40} /></Field>
        <Field label="Web address" hint={`${address || 'address'}.${root}`}>
          <Input value={address} onChange={(e) => setSlug(e.target.value.toLowerCase())} required minLength={3} maxLength={63} />
        </Field>
        <Field label="Country"><Input value={f.country} onChange={set('country')} required maxLength={80} /></Field>
        <Field label="Currency">
          <Select value={f.currency} onChange={set('currency')}>
            {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
          </Select>
        </Field>
        <div className="sm:col-span-2 lg:col-span-3"><Button type="submit" loading={register.isPending}>Register property</Button></div>
      </form>
      {rows.length === 0
        ? <p className="px-5 py-4 text-sm text-muted">No registered properties are waiting.</p>
        : <ul className="divide-y divide-border">{rows.map((h) => <Row key={h.hotelId} h={h} />)}</ul>}
    </Card>
  )
}

function Row({ h }: { h: RegisteredHotel }) {
  const refresh = useRefresh()
  const [dialog, setDialog] = useState<'owner' | 'remove' | 'link' | null>(null)
  const [email, setEmail] = useState('')
  const [fullName, setFullName] = useState('')
  const expired = Date.parse(h.linkExpiresAt) <= Date.now()
  const done = (message: string, description?: string) => { toast.success(message, { description }); setDialog(null); refresh() }

  const handOver = useMutation({
    mutationFn: () => registrationsApi.handOver(h.hotelId, { email, fullName }),
    onSuccess: (r) => done(`${h.name} now belongs to ${r.email}`,
      `${r.invited ? 'They have been emailed an invite to choose a password.' : 'They already have an account and can sign in now.'} Their free trial ends ${day(r.trialEndsAt)}.`),
    onError: (err) => toast.fromError(err, 'Could not hand the property over'),
  })
  const renew = useMutation({
    mutationFn: () => registrationsApi.renewLink(h.hotelId),
    onSuccess: () => done(`New link for ${h.name}`, 'It works for 30 days. The old one has stopped.'),
    onError: (err) => toast.fromError(err, 'Could not make a new link'),
  })
  const remove = useMutation({
    mutationFn: () => registrationsApi.remove(h.hotelId),
    onSuccess: () => done(`${h.name} removed`),
    onError: (err) => toast.fromError(err, 'Could not remove the property'),
  })
  async function copy() {
    try {
      await navigator.clipboard.writeText(privateLink(h))
      toast.success(`Link for ${h.name} copied`)
    } catch {
      toast.error("Your browser didn't allow copying", { description: 'Right-click Open and copy the link address instead.' })
    }
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 font-semibold text-strong">
          <Link to="/dashboard/hotels/$hotelId" params={{ hotelId: h.hotelId }} className="hover:text-primary">{h.name}</Link>
          {h.handedOverAt ? <ToneBadge tone="success">Handed over</ToneBadge> : <ToneBadge tone="warning">Waiting for the owner</ToneBadge>}
          {expired ? <ToneBadge tone="danger">Link expired</ToneBadge>
            : <ToneBadge tone="neutral">{h.views === 0 ? 'Not opened yet' : `Opened ${h.views === 1 ? 'once' : `${h.views} times`}`}</ToneBadge>}
        </p>
        <p className="mt-0.5 text-sm text-muted">
          {h.city} · {h.slug}.{root}{h.phone && <> · <a href={`tel:${h.phone.replace(/[^\d+]/g, '')}`} className="hover:underline">{h.phone}</a></>}
        </p>
        <p className="mt-0.5 text-xs text-subtle">
          {h.handedOverAt && <>Given to {h.ownerEmail} on {day(h.handedOverAt)} · </>}
          {h.lastViewedAt && <>Last opened {day(h.lastViewedAt)} (your own visits count) · </>}Link {expired ? 'expired' : 'works until'} {day(h.linkExpiresAt)}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {!expired && (
          <>
            <Button size="sm" onClick={() => void copy()}><Copy className="size-4" /> Copy link</Button>
            <a href={privateLink(h)} target="_blank" rel="noreferrer"
              className="inline-flex h-9 items-center gap-2 rounded-xl border border-border-strong bg-surface px-3 text-sm font-semibold text-text hover:bg-hover">
              <ExternalLink className="size-4" /> Open
            </a>
          </>
        )}
        <Button size="sm" variant="outline" onClick={() => setDialog('link')}><RefreshCw className="size-4" /> New link</Button>
        {!h.handedOverAt && (
          <>
            <Button size="sm" variant="outline" onClick={() => setDialog('owner')}><KeyRound className="size-4" /> Hand over</Button>
            <Button size="sm" variant="outline" onClick={() => setDialog('remove')} aria-label={`Remove ${h.name}`}><Trash2 className="size-4" /> Remove</Button>
          </>
        )}
      </div>

      <Modal open={dialog === 'owner'} onClose={() => setDialog(null)} title={`Hand ${h.name} over to its owner`}>
        <form onSubmit={(e) => { e.preventDefault(); handOver.mutate() }} className="space-y-4">
          <p className="text-sm text-muted">
            Only do this once the owner has agreed. They get an email to choose a password, the property becomes theirs and their {TRIAL_DAYS}-day
            free trial starts today. They check the rooms and prices, then submit it for your approval.
          </p>
          <Field label="Owner's email" hint="Check it with them: whoever has this email gets the property.">
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254} autoFocus />
          </Field>
          <Field label="Owner's name (optional)"><Input value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={120} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setDialog(null)}>Not yet</Button>
            <Button type="submit" loading={handOver.isPending}>Hand over and invite</Button>
          </div>
        </form>
      </Modal>
      <Modal open={dialog === 'link'} onClose={() => setDialog(null)} title={`Make a new link for ${h.name}?`}>
        <p className="text-sm text-muted">The new link works for 30 days. The old one stops straight away, also for anyone you already sent it to.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" onClick={() => setDialog(null)}>Keep the old one</Button>
          <Button loading={renew.isPending} onClick={() => renew.mutate()}>Make new link</Button>
        </div>
      </Modal>
      <Modal open={dialog === 'remove'} onClose={() => setDialog(null)} title={`Remove ${h.name}?`}>
        <p className="text-sm text-muted">Its site, rooms, photos and private link are deleted for good, and its address becomes free again.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" onClick={() => setDialog(null)}>Keep it</Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Remove property</Button>
        </div>
      </Modal>
    </li>
  )
}

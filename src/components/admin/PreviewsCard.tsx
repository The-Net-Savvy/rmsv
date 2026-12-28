/** Platform → Hotel previews: make a private preview for a hotel that hasn't signed up, copy its link, see if it was opened. */
import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Copy, Eye, ExternalLink, Trash2 } from 'lucide-react'
import { slugify } from '../../lib/content-api'
import { previewLink, previewsApi, previewsQuery } from '../../lib/preview-api'
import { site } from '../../lib/tenant'
import { toast } from '../../lib/toast'
import type { HotelPreview } from '../../lib/types'
import { ToneBadge } from '../shared'
import { Button, Card, Field, Input, Modal } from '../ui'

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
/** "La Topik Hotel & Suites" → "la-topik": the words every hotel shares are dropped, unless nothing is left. */
export const suggestSlug = (name: string) => {
  const all = slugify(name)
  const short = all.split('-').filter((w) => !['hotel', 'hotels', 'suite', 'suites', 'and'].includes(w)).join('-')
  return short.length >= 3 ? short : all
}

async function copy(p: HotelPreview) {
  try {
    await navigator.clipboard.writeText(previewLink(p.code))
    toast.success(`Link for ${p.name} copied`)
  } catch {
    toast.error("Your browser didn't allow copying", { description: 'Open the preview and copy its address instead.' })
  }
}

export function PreviewsCard() {
  const { data } = useSuspenseQuery(previewsQuery())
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [area, setArea] = useState('')
  const [slug, setSlug] = useState<string | null>(null)
  const create = useMutation({
    mutationFn: () => previewsApi.create({ name, area, slug: slug ?? suggestSlug(name) }),
    onSuccess: (p) => {
      toast.success(`Preview for ${p.name} is ready`, { description: 'Copy its link from the list.' })
      setName(''); setArea(''); setSlug(null)
      void qc.invalidateQueries({ queryKey: ['hotel-previews'] })
    },
    onError: (err) => toast.fromError(err, 'Could not make the preview'),
  })
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate() }
  // Register a hotel replaced previews: this stays only while there are links still out.
  if (data.length === 0) return null

  return (
    <Card className="overflow-hidden p-0">
      <header className="border-b border-border px-5 py-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-strong"><Eye className="size-4 text-primary" /> Hotel previews</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Show a hotel what its booking site could look like before it signs up. The page says Roomsville made it, uses example rooms and
          prices, and takes no bookings. No account or trial is created. Links work for 30 days.
        </p>
      </header>
      <form onSubmit={submit} className="grid items-start gap-3 border-b border-border px-5 py-4 md:grid-cols-[2fr_1fr_1fr_auto]">
        <Field label="Hotel name"><Input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} /></Field>
        <Field label="Area or city"><Input value={area} onChange={(e) => setArea(e.target.value)} required minLength={2} maxLength={80} /></Field>
        <Field label="Suggested address" hint={`${slug ?? (suggestSlug(name) || 'address')}.${site.root ?? 'roomsville.com'}`}>
          <Input value={slug ?? suggestSlug(name)} onChange={(e) => setSlug(e.target.value.toLowerCase())} required minLength={3} maxLength={63} />
        </Field>
        <Button type="submit" loading={create.isPending} className="md:mt-6">Make preview</Button>
      </form>
      {data.length === 0
        ? <p className="px-5 py-4 text-sm text-muted">No previews yet.</p>
        : <ul className="divide-y divide-border">{data.map((p) => <PreviewRow key={p.id} p={p} />)}</ul>}
    </Card>
  )
}

function PreviewRow({ p }: { p: HotelPreview }) {
  const qc = useQueryClient()
  const [asking, setAsking] = useState(false)
  const expired = Date.parse(p.expiresAt) <= Date.now()
  const remove = useMutation({
    mutationFn: () => previewsApi.remove(p.id),
    onSuccess: () => {
      toast.success(`Preview for ${p.name} removed`)
      setAsking(false)
      void qc.invalidateQueries({ queryKey: ['hotel-previews'] })
    },
    onError: (err) => toast.fromError(err, 'Could not remove the preview'),
  })
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 font-semibold text-strong">
          {p.name}
          {expired ? <ToneBadge tone="danger">Expired</ToneBadge>
            : p.views > 0 ? <ToneBadge tone="success">{`Opened ${p.views === 1 ? 'once' : `${p.views} times`}`}</ToneBadge>
            : <ToneBadge tone="neutral">Not opened yet</ToneBadge>}
        </p>
        <p className="mt-0.5 text-sm text-muted">{p.area} · {p.slug}.{site.root ?? 'roomsville.com'}</p>
        <p className="mt-0.5 text-xs text-subtle">
          {p.lastViewedAt && <>Last opened {day(p.lastViewedAt)} (your own visits count) · </>}{expired ? 'Expired' : 'Works until'} {day(p.expiresAt)}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {!expired && (
          <>
            <Button size="sm" onClick={() => void copy(p)}><Copy className="size-4" /> Copy link</Button>
            <a href={previewLink(p.code)} target="_blank" rel="noreferrer"
              className="inline-flex h-9 items-center gap-2 rounded-xl border border-border-strong bg-surface px-3 text-sm font-semibold text-text hover:bg-hover">
              <ExternalLink className="size-4" /> Open
            </a>
          </>
        )}
        <Button size="sm" variant="outline" onClick={() => setAsking(true)} aria-label={`Remove the preview for ${p.name}`}><Trash2 className="size-4" /> Remove</Button>
      </div>
      <Modal open={asking} onClose={() => setAsking(false)} title={`Remove the preview for ${p.name}?`}>
        <p className="text-sm text-muted">Its link stops working straight away, also for anyone you already sent it to.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" onClick={() => setAsking(false)}>Keep it</Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Remove preview</Button>
        </div>
      </Modal>
    </li>
  )
}

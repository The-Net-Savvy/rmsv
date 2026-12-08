import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowDown, ArrowUp, Plus, Sparkles, Trash2, X } from 'lucide-react'
import { Button, Card, ErrorNote, Field, Input, Skeleton, Switch, Textarea } from '../../ui'
import { hrefOk } from '../../../lib/cms-api'
import { adminSiteQuery, useUpdateSite } from '../../../lib/cms-queries'
import { toast } from '../../../lib/toast'
import type { Footer, Promo, SiteContent, SiteLink } from '../../../lib/types'

const HREF_HINT = 'A page path like /hotels, or an https://, mailto: or tel: address'

export function LayoutTab() {
  const { data, error, isPending } = useQuery(adminSiteQuery())
  if (error) return <ErrorNote>{error.message}</ErrorNote>
  if (isPending) return <Skeleton className="h-96 rounded-3xl" />
  return (
    <div className="space-y-6">
      <PromoCard key={JSON.stringify(data.promo)} site={data} />
      <FooterCard key={JSON.stringify(data.footer)} site={data} />
    </div>
  )
}

function PromoCard({ site }: { site: SiteContent }) {
  const [p, setP] = useState<Promo>(site.promo)
  const save = useUpdateSite()
  const dirty = JSON.stringify(p) !== JSON.stringify(site.promo)
  const linkProblem = (p.linkHref || p.linkLabel.trim()) && (!p.linkHref || !p.linkLabel.trim())
    ? 'A link needs both a label and an address' : p.linkHref && !hrefOk(p.linkHref) ? HREF_HINT : null
  const problem = p.enabled && !p.message.trim() ? 'Write a message, or switch the banner off' : linkProblem
  const set = (patch: Partial<Promo>) => setP((x) => ({ ...x, ...patch }))

  return (
    <Card className="space-y-5 p-6">
      <div>
        <h2 className="text-lg font-semibold text-strong">Promo banner</h2>
        <p className="mt-1 text-sm text-muted">The strip above the header on every public page. Visitors can dismiss it; a new message shows to everyone again.</p>
      </div>
      <Switch label="Show the banner" checked={p.enabled} onChange={(enabled) => set({ enabled })} />
      <Field label="Message" hint={`${p.message.length}/160`}>
        <Input value={p.message} onChange={(e) => set({ message: e.target.value })} maxLength={160} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Link label (optional)"><Input value={p.linkLabel} onChange={(e) => set({ linkLabel: e.target.value })} maxLength={30} placeholder="Start browsing" /></Field>
        <Field label="Link address" hint={HREF_HINT}><Input value={p.linkHref} onChange={(e) => set({ linkHref: e.target.value.trim() })} maxLength={500} placeholder="/hotels" /></Field>
      </div>
      {p.enabled && p.message.trim() && (
        <div aria-label="Preview" className="flex items-center gap-3 rounded-2xl bg-primary px-4 py-2 text-sm text-white">
          <Sparkles className="size-4 shrink-0" />
          <p>{p.message} {p.linkLabel && <span className="font-semibold underline underline-offset-2">{p.linkLabel}</span>}</p>
        </div>
      )}
      {problem && <ErrorNote>{problem}</ErrorNote>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={!dirty} onClick={() => setP(site.promo)}>Discard changes</Button>
        <Button disabled={!dirty || !!problem} loading={save.isPending} onClick={() => save.mutate({ promo: p }, {
          onSuccess: () => toast.success(p.enabled ? 'Promo banner saved' : 'Promo banner switched off'),
          onError: (err) => toast.fromError(err, 'Could not save the banner'),
        })}>Save banner</Button>
      </div>
    </Card>
  )
}

function linkProblem(links: SiteLink[]) {
  const bad = links.find((l) => !l.label.trim() || !hrefOk(l.href))
  return bad ? `"${bad.label || 'A link without a label'}": ${!bad.label.trim() ? 'add a label' : HREF_HINT.toLowerCase()}` : null
}

function FooterCard({ site }: { site: SiteContent }) {
  const [f, setF] = useState<Footer>(site.footer)
  const save = useUpdateSite()
  const dirty = JSON.stringify(f) !== JSON.stringify(site.footer)
  const problem = f.columns.some((c) => !c.title.trim()) ? 'Every column needs a title'
    : f.columns.map((c) => linkProblem(c.links)).find(Boolean) ?? linkProblem(f.bottomLinks)
  const setCol = (i: number, patch: Partial<Footer['columns'][number]>) =>
    setF((x) => ({ ...x, columns: x.columns.map((c, j) => (j === i ? { ...c, ...patch } : c)) }))
  const move = (i: number, d: -1 | 1) => setF((x) => {
    const cols = [...x.columns]
    const [c] = cols.splice(i, 1)
    cols.splice(i + d, 0, c!)
    return { ...x, columns: cols }
  })

  return (
    <Card className="space-y-6 p-6">
      <div>
        <h2 className="text-lg font-semibold text-strong">Footer</h2>
        <p className="mt-1 text-sm text-muted">
          Up to 4 columns of links and a bottom bar. The contact column comes from <Link to="/dashboard/settings" className="font-semibold text-primary">Settings</Link>.
        </p>
      </div>
      <Field label="About text (under the logo)" hint={`${f.about.length}/300`}>
        <Textarea value={f.about} onChange={(e) => setF((x) => ({ ...x, about: e.target.value }))} maxLength={300} />
      </Field>
      <div className="grid gap-4 lg:grid-cols-2">
        {f.columns.map((c, i) => (
          <div key={i} className="space-y-3 rounded-3xl border border-border p-4">
            <div className="flex items-end gap-2">
              <Field label={`Column ${i + 1} title`}><Input value={c.title} onChange={(e) => setCol(i, { title: e.target.value })} maxLength={40} /></Field>
              <Button variant="ghost" size="sm" aria-label="Move column earlier" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-4" /></Button>
              <Button variant="ghost" size="sm" aria-label="Move column later" disabled={i === f.columns.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-4" /></Button>
              <Button variant="ghost" size="sm" aria-label={`Remove column ${c.title || i + 1}`} onClick={() => setF((x) => ({ ...x, columns: x.columns.filter((_, j) => j !== i) }))}>
                <Trash2 className="size-4" />
              </Button>
            </div>
            <LinkList links={c.links} max={8} onChange={(links) => setCol(i, { links })} />
          </div>
        ))}
        {f.columns.length < 4 && (
          <button type="button" onClick={() => setF((x) => ({ ...x, columns: [...x.columns, { title: 'New column', links: [] }] }))}
            className="grid min-h-40 place-items-center rounded-3xl border border-dashed border-border-strong text-sm font-semibold text-muted hover:text-strong">
            <span className="inline-flex items-center gap-2"><Plus className="size-4" /> Add a column</span>
          </button>
        )}
      </div>
      <div className="space-y-3 rounded-3xl border border-border p-4">
        <Field label="Bottom bar text" hint="Shown after © and the year"><Input value={f.bottomText} onChange={(e) => setF((x) => ({ ...x, bottomText: e.target.value }))} maxLength={160} /></Field>
        <p className="text-sm font-medium text-muted">Bottom bar links</p>
        <LinkList links={f.bottomLinks} max={6} onChange={(bottomLinks) => setF((x) => ({ ...x, bottomLinks }))} />
      </div>
      {problem && <ErrorNote>{problem}</ErrorNote>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={!dirty} onClick={() => setF(site.footer)}>Discard changes</Button>
        <Button disabled={!dirty || !!problem} loading={save.isPending} onClick={() => save.mutate({ footer: f }, {
          onSuccess: () => toast.success('Footer saved'),
          onError: (err) => toast.fromError(err, 'Could not save the footer'),
        })}>Save footer</Button>
      </div>
    </Card>
  )
}

function LinkList({ links, max, onChange }: { links: SiteLink[]; max: number; onChange: (links: SiteLink[]) => void }) {
  const set = (i: number, patch: Partial<SiteLink>) => onChange(links.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  return (
    <div className="space-y-2">
      {links.map((l, i) => (
        <div key={i} className="flex items-center gap-2">
          <Input aria-label={`Link ${i + 1} label`} value={l.label} onChange={(e) => set(i, { label: e.target.value })} maxLength={40} placeholder="Label" className="flex-1" />
          <Input aria-label={`Link ${i + 1} address`} value={l.href} onChange={(e) => set(i, { href: e.target.value.trim() })} maxLength={500} placeholder="/page"
            aria-invalid={!!l.href && !hrefOk(l.href)} className="flex-1 font-mono text-xs" />
          <button type="button" aria-label={`Remove ${l.label || 'link'}`} onClick={() => onChange(links.filter((_, j) => j !== i))}
            className="grid size-9 shrink-0 place-items-center rounded-xl text-subtle hover:bg-surface-3 hover:text-text">
            <X className="size-4" />
          </button>
        </div>
      ))}
      {links.length < max
        ? <Button variant="ghost" size="sm" onClick={() => onChange([...links, { label: '', href: '' }])}><Plus className="size-4" /> Add a link</Button>
        : <p className="text-xs text-subtle">At most {max} links here.</p>}
    </div>
  )
}

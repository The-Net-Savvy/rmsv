import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react'
import { Button, Card, Field, Input, Select, Textarea } from '../../ui'
import { RichTextEditor } from '../../shared'
import { FEATURE_ICON } from '../../public/PageBlocks'
import { ImageField } from './ImageField'
import { hrefOk } from '../../../lib/cms-api'
import { FEATURE_ICONS, type FeatureIcon, type PageBlock, type PageBlockType } from '../../../lib/types'

export const BLOCK_LABEL: Record<PageBlockType, string> = {
  rich_text: 'Text', features: 'Features', faq: 'Questions', cta: 'Call to action', image: 'Image', contact_form: 'Contact form',
}
const NEW_BLOCK: Record<PageBlockType, () => PageBlock> = {
  rich_text: () => ({ type: 'rich_text', html: '' }),
  features: () => ({ type: 'features', title: '', items: [{ icon: 'sparkles', title: '', text: '' }] }),
  faq: () => ({ type: 'faq', title: '', items: [{ question: '', answer: '' }] }),
  cta: () => ({ type: 'cta', title: '', text: '', label: '', href: '/hotels' }),
  image: () => ({ type: 'image', image: '', alt: '', caption: '' }),
  contact_form: () => ({ type: 'contact_form', title: 'Send us a message', text: '' }),
}

/** What is wrong with the blocks, in the words the database would use (it checks again on save). */
export function blocksProblem(blocks: PageBlock[]): string | null {
  for (const [i, b] of blocks.entries()) {
    const n = `Block ${i + 1} (${BLOCK_LABEL[b.type].toLowerCase()})`
    if (b.type === 'features' && b.items.some((it) => !it.title.trim())) return `${n}: every item needs a title`
    if (b.type === 'faq' && b.items.some((it) => !it.question.trim() || !it.answer.trim())) return `${n}: every question needs an answer`
    if (b.type === 'cta' && (!b.title.trim() || !b.label.trim())) return `${n}: add a title and a button label`
    if (b.type === 'cta' && !hrefOk(b.href)) return `${n}: the button needs a page path like /hotels, or an https:// address`
    if (b.type === 'image' && !b.image) return `${n}: upload an image or give its address`
  }
  return blocks.length > 30 ? 'A page can have at most 30 blocks' : null
}

/** Reusable page blocks: add, reorder, edit and remove. Rich text comes out of RichTextEditor already sanitised. */
export function BlockEditor({ blocks, onChange }: { blocks: PageBlock[]; onChange: (blocks: PageBlock[]) => void }) {
  const set = (i: number, b: PageBlock) => onChange(blocks.map((x, j) => (j === i ? b : x)))
  const move = (i: number, d: -1 | 1) => {
    const next = [...blocks]
    const [b] = next.splice(i, 1)
    next.splice(i + d, 0, b!)
    onChange(next)
  }
  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold text-strong">Blocks</h3>
      {blocks.length === 0 && <p className="rounded-3xl border border-dashed border-border p-6 text-center text-sm text-muted">No blocks yet. Add one below.</p>}
      {blocks.map((b, i) => (
        <Card key={i} className="space-y-4 p-5">
          <div className="flex items-center gap-2">
            <p className="mr-auto text-sm font-semibold text-strong">{i + 1}. {BLOCK_LABEL[b.type]}</p>
            <Button variant="ghost" size="sm" aria-label="Move block up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-4" /></Button>
            <Button variant="ghost" size="sm" aria-label="Move block down" disabled={i === blocks.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-4" /></Button>
            <Button variant="ghost" size="sm" aria-label={`Remove block ${i + 1}`} onClick={() => onChange(blocks.filter((_, j) => j !== i))}><Trash2 className="size-4" /></Button>
          </div>
          <BlockFields block={b} onChange={(nb) => set(i, nb)} />
        </Card>
      ))}
      {blocks.length < 30 && (
        <div className="flex flex-wrap items-center gap-2 rounded-3xl border border-dashed border-border-strong p-4">
          <span className="mr-1 text-sm font-medium text-muted">Add a block:</span>
          {(Object.keys(BLOCK_LABEL) as PageBlockType[]).map((t) => (
            <Button key={t} size="sm" variant="outline" onClick={() => onChange([...blocks, NEW_BLOCK[t]()])}><Plus className="size-3.5" /> {BLOCK_LABEL[t]}</Button>
          ))}
        </div>
      )}
    </div>
  )
}

function BlockFields({ block: b, onChange }: { block: PageBlock; onChange: (b: PageBlock) => void }) {
  switch (b.type) {
    case 'rich_text':
      return <RichTextEditor value={b.html} onChange={(html) => onChange({ ...b, html })} minHeight="min-h-48" label="Text block" />
    case 'features':
      return (
        <div className="space-y-3">
          <Field label="Heading (optional)"><Input value={b.title ?? ''} maxLength={120} onChange={(e) => onChange({ ...b, title: e.target.value })} /></Field>
          {b.items.map((it, j) => {
            const setItem = (patch: Partial<typeof it>) => onChange({ ...b, items: b.items.map((x, k) => (k === j ? { ...x, ...patch } : x)) })
            const Icon = FEATURE_ICON[it.icon ?? 'sparkles']
            return (
              <div key={j} className="grid gap-2 rounded-2xl bg-surface-2 p-3 sm:grid-cols-[9rem_minmax(0,1fr)_minmax(0,2fr)_auto] sm:items-start">
                <div className="flex items-center gap-2">
                  <Icon className="size-5 shrink-0 text-primary" />
                  <Select aria-label="Icon" value={it.icon ?? 'sparkles'} onChange={(e) => setItem({ icon: e.target.value as FeatureIcon })}>
                    {FEATURE_ICONS.map((ic) => <option key={ic} value={ic}>{ic}</option>)}
                  </Select>
                </div>
                <Input aria-label="Item title" placeholder="Title" value={it.title} maxLength={80} onChange={(e) => setItem({ title: e.target.value })} />
                <Input aria-label="Item text" placeholder="A sentence or two" value={it.text ?? ''} maxLength={300} onChange={(e) => setItem({ text: e.target.value })} />
                <RemoveButton disabled={b.items.length === 1} onClick={() => onChange({ ...b, items: b.items.filter((_, k) => k !== j) })} />
              </div>
            )
          })}
          {b.items.length < 12 && <Button size="sm" variant="ghost" onClick={() => onChange({ ...b, items: [...b.items, { icon: 'sparkles', title: '', text: '' }] })}><Plus className="size-4" /> Add an item</Button>}
        </div>
      )
    case 'faq':
      return (
        <div className="space-y-3">
          <Field label="Heading (optional)"><Input value={b.title ?? ''} maxLength={120} onChange={(e) => onChange({ ...b, title: e.target.value })} /></Field>
          {b.items.map((it, j) => {
            const setItem = (patch: Partial<typeof it>) => onChange({ ...b, items: b.items.map((x, k) => (k === j ? { ...x, ...patch } : x)) })
            return (
              <div key={j} className="space-y-2 rounded-2xl bg-surface-2 p-3">
                <div className="flex gap-2">
                  <Input aria-label="Question" placeholder="Question" value={it.question} maxLength={200} onChange={(e) => setItem({ question: e.target.value })} />
                  <RemoveButton disabled={b.items.length === 1} onClick={() => onChange({ ...b, items: b.items.filter((_, k) => k !== j) })} />
                </div>
                <Textarea aria-label="Answer" placeholder="Answer (plain text)" value={it.answer} maxLength={2000} onChange={(e) => setItem({ answer: e.target.value })} />
              </div>
            )
          })}
          {b.items.length < 30 && <Button size="sm" variant="ghost" onClick={() => onChange({ ...b, items: [...b.items, { question: '', answer: '' }] })}><Plus className="size-4" /> Add a question</Button>}
        </div>
      )
    case 'cta':
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Title"><Input value={b.title} maxLength={120} onChange={(e) => onChange({ ...b, title: e.target.value })} /></Field>
          <Field label="Text (optional)"><Input value={b.text ?? ''} maxLength={300} onChange={(e) => onChange({ ...b, text: e.target.value })} /></Field>
          <Field label="Button label"><Input value={b.label} maxLength={30} onChange={(e) => onChange({ ...b, label: e.target.value })} /></Field>
          <Field label="Button address" hint="A page path like /hotels, or an https://, mailto: or tel: address">
            <Input value={b.href} maxLength={500} aria-invalid={!hrefOk(b.href)} className="font-mono" onChange={(e) => onChange({ ...b, href: e.target.value.trim() })} />
          </Field>
        </div>
      )
    case 'image':
      return (
        <div className="space-y-3">
          <ImageField label="Image" folder="pages" value={b.image} url={b.imageUrl} onChange={(image, imageUrl) => onChange({ ...b, image: image ?? '', imageUrl })} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Alt text" hint="Describe the image for people who can't see it"><Input value={b.alt ?? ''} maxLength={200} onChange={(e) => onChange({ ...b, alt: e.target.value })} /></Field>
            <Field label="Caption (optional)"><Input value={b.caption ?? ''} maxLength={200} onChange={(e) => onChange({ ...b, caption: e.target.value })} /></Field>
          </div>
        </div>
      )
    case 'contact_form':
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Heading (optional)"><Input value={b.title ?? ''} maxLength={120} onChange={(e) => onChange({ ...b, title: e.target.value })} /></Field>
          <Field label="Text (optional)"><Input value={b.text ?? ''} maxLength={300} onChange={(e) => onChange({ ...b, text: e.target.value })} /></Field>
          <p className="text-xs text-subtle sm:col-span-2">Messages arrive under Enquiries; staff get a notification for each one.</p>
        </div>
      )
  }
}

function RemoveButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" aria-label="Remove" onClick={onClick} disabled={disabled}
      className="grid size-11 shrink-0 place-items-center rounded-xl text-subtle hover:bg-surface-3 hover:text-text disabled:opacity-40">
      <X className="size-4" />
    </button>
  )
}

import { useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, ExternalLink, Globe, ImagePlus, Link2, Palette, Trash2, TriangleAlert } from 'lucide-react'
import { Button, Card, ErrorNote, Field, Input, Skeleton, Textarea } from '../ui'
import { originOf } from '../../lib/tenant'
import { toast } from '../../lib/toast'
import {
  SITE_PHOTO_FIELDS, SITE_TEXT_FIELDS, SITE_TEXT_MAX, hotelColourProblem, hotelColours, siteContentApi, siteContentKey, siteContentProblem, siteContentQuery,
  type HotelSiteContentState,
} from '../../lib/site-content-api'
import type { ContentHotelDetail, HotelSiteContent, HotelSiteContentKey } from '../../lib/types'
import { cn } from '../../lib/utils'

type Page = 'home' | 'about' | 'location' | 'colours'
const PAGES: { id: Page; label: string }[] = [
  { id: 'home', label: 'Home page' }, { id: 'about', label: 'About page' }, { id: 'location', label: 'Location' }, { id: 'colours', label: 'Colours' },
]

/** A photo field's value as a list (single photos are a list of one). */
const asList = (v: unknown): string[] => (Array.isArray(v) ? v : v ? [String(v)] : [])

/**
 * Dashboard → hotel → Website: the words and photos of this hotel's own booking site, edited by its owner or manager.
 * Every field is optional; an empty one keeps the site's own wording or the hotel's photos. Photos are uploaded here
 * or given as https links.
 */
export function WebsiteCard({ hotel, canEdit }: { hotel: ContentHotelDetail; canEdit: boolean }) {
  const { data, error, isPending } = useQuery(siteContentQuery(hotel.id))
  const site = originOf({ slug: hotel.slug }) || location.origin
  return (
    <Card className="p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-strong"><Globe className="size-5 text-primary" /> Website</h2>
        <a href={site} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline">
          Open your site <ExternalLink className="size-4" />
        </a>
      </div>
      <p className="mb-5 text-sm text-muted">
        The words and photos guests see on {hotel.name}'s own booking site. Leave a field empty to keep the standard wording.
      </p>
      {error ? <ErrorNote>{error.message}</ErrorNote>
        : isPending ? <Skeleton className="h-64 rounded-2xl" />
        : <WebsiteForm key={JSON.stringify(data.content)} hotel={hotel} state={data} canEdit={canEdit} />}
    </Card>
  )
}

function WebsiteForm({ hotel, state, canEdit }: { hotel: ContentHotelDetail; state: HotelSiteContentState; canEdit: boolean }) {
  const qc = useQueryClient()
  const [page, setPage] = useState<Page>('home')
  const [content, setContent] = useState<HotelSiteContent>(state.content)
  // Uploaded photos as addresses for the previews (the saved value is the stored path).
  const [previews, setPreviews] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {}
    for (const f of SITE_PHOTO_FIELDS) {
      const stored = asList(state.content[f.key])
      const shown = asList(state.shown[f.key])
      stored.forEach((s, i) => { if (shown[i]) map[s] = shown[i]! })
    }
    return map
  })
  const [problem, setProblem] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: () => siteContentApi.save(hotel.id, content),
    onSuccess: (next) => {
      qc.setQueryData(siteContentKey(hotel.id), next)
      void qc.invalidateQueries({ queryKey: ['public'] })
      toast.success('Website saved', { description: 'Guests see the changes on your site now.' })
    },
    onError: (e) => toast.fromError(e, 'Could not save the website'),
  })

  const set = (key: HotelSiteContentKey, value: string | string[]) => setContent((c) => ({ ...c, [key]: value }))
  function submit(e: FormEvent) {
    e.preventDefault()
    const p = siteContentProblem(content)
    setProblem(p)
    if (!p) save.mutate()
  }

  const texts = SITE_TEXT_FIELDS.filter((f) => f.page === page)
  const photos = SITE_PHOTO_FIELDS.filter((f) => f.page === page)
  return (
    <form onSubmit={submit} className="space-y-5">
      <div role="tablist" aria-label="Page" className="inline-flex flex-wrap rounded-2xl bg-surface-2 p-1">
        {PAGES.map((p) => (
          <button key={p.id} type="button" role="tab" aria-selected={page === p.id} onClick={() => setPage(p.id)}
            className={cn('rounded-xl px-4 py-2 text-sm font-semibold transition', page === p.id ? 'bg-surface text-strong shadow-sm' : 'text-muted hover:text-text')}>
            {p.label}
          </button>
        ))}
      </div>

      <fieldset disabled={!canEdit || save.isPending} className="min-w-0 space-y-5">
        {page === 'colours' && <Colours content={content} onChange={(key, v) => set(key, v)} />}
        {photos.map((f) => (
          <PhotoField key={f.key} hotelId={hotel.id} label={f.label} many={!!f.many} value={asList(content[f.key])} previews={previews}
            onUploaded={(path, url) => setPreviews((m) => ({ ...m, [path]: url }))}
            onChange={(list) => set(f.key, f.many ? list : list[0] ?? '')} />
        ))}
        <div className="grid gap-4 md:grid-cols-2">
          {texts.map((f) => (
            <div key={f.key} className={f.long ? 'md:col-span-2' : undefined}>
              <Field label={f.label} hint={f.hint}>
                {f.long
                  ? <Textarea maxLength={SITE_TEXT_MAX} rows={f.key === 'aboutStory' ? 6 : 3} value={String(content[f.key] ?? '')} onChange={(e) => set(f.key, e.target.value)} />
                  : <Input maxLength={200} value={String(content[f.key] ?? '')} onChange={(e) => set(f.key, e.target.value)} />}
              </Field>
            </div>
          ))}
        </div>
      </fieldset>
      {problem && <ErrorNote>{problem}</ErrorNote>}
      {canEdit && <div className="flex justify-end"><Button type="submit" loading={save.isPending}>Save website</Button></div>}
    </form>
  )
}

/** The site's main colour (buttons, links, highlights): one for light mode and, optionally, one for dark mode. */
function Colours({ content, onChange }: { content: HotelSiteContent; onChange: (key: 'brandColor' | 'brandColorDark', v: string) => void }) {
  const used = hotelColours({ brandColor: content.brandColor?.toLowerCase(), brandColorDark: content.brandColorDark?.toLowerCase() })
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">
        Your site's buttons, links and highlights use this colour. Leave it empty to keep Roomsville's blue. Colours that
        would make white button text hard to read are refused.
      </p>
      <div className="grid gap-5 md:grid-cols-2">
        <ColourField label="Brand colour" hint="Used in light mode, and in dark mode too when it reads well there."
          value={content.brandColor ?? ''} onChange={(v) => onChange('brandColor', v)} />
        <ColourField label="Dark-mode colour (optional)" dark hint="A lighter shade for dark mode, if your brand colour is very dark."
          value={content.brandColorDark ?? ''} onChange={(v) => onChange('brandColorDark', v)} />
      </div>
      {content.brandColor && !content.brandColorDark && used.brandColor && !used.brandColorDark && (
        <p className="flex items-start gap-2 text-sm text-muted">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
          Your brand colour is too dark to stand out in dark mode, so dark mode keeps Roomsville's blue. Pick a dark-mode colour to change that.
        </p>
      )}
    </div>
  )
}

function ColourField({ label, hint, value, dark, onChange }: { label: string; hint: string; value: string; dark?: boolean; onChange: (v: string) => void }) {
  const colour = value.trim().toLowerCase()
  const problem = colour ? hotelColourProblem(colour, dark) : null
  return (
    <div className="space-y-2">
      <p className="flex items-center gap-2 text-sm font-medium text-text"><Palette className="size-4 text-subtle" /> {label}</p>
      <div className="flex items-center gap-2">
        {/* The colour picker needs a full #rrggbb; an empty or half-typed value shows Roomsville's blue in it. */}
        <input type="color" aria-label={`${label}: pick`} value={/^#[0-9a-f]{6}$/.test(colour) ? colour : '#3b82f6'}
          onChange={(e) => onChange(e.target.value)} className="h-11 w-14 shrink-0 cursor-pointer rounded-xl border border-border bg-surface p-1" />
        <Input aria-label={label} placeholder="#1d4ed8" maxLength={7} value={value} onChange={(e) => onChange(e.target.value)} className="font-mono" />
        {value && <Button type="button" variant="outline" onClick={() => onChange('')}>Clear</Button>}
      </div>
      <p className="text-xs text-subtle">{hint}</p>
      {colour && (problem
        ? <p className="flex items-start gap-1.5 text-xs text-danger"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> This colour {problem}.</p>
        : (
          <div className="flex items-center gap-3">
            {/* The hotel's own colour, shown as its buttons will look. */}
            <span className="rounded-xl px-4 py-2 text-sm font-semibold text-white" style={{ backgroundColor: colour }}>Book now</span>
            <span className="flex items-center gap-1 text-xs text-success"><CheckCircle2 className="size-3.5" /> Easy to read</span>
          </div>
        ))}
    </div>
  )
}

/** Up to 3 photos (or one): upload a file or paste an https link; each can be removed. */
function PhotoField({ hotelId, label, many, value, previews, onUploaded, onChange }: {
  hotelId: string; label: string; many: boolean; value: string[]; previews: Record<string, string>
  onUploaded: (path: string, url: string) => void; onChange: (list: string[]) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [link, setLink] = useState('')
  const [uploading, setUploading] = useState(false)
  const max = many ? 3 : 1
  const full = value.length >= max

  async function upload(files: FileList | null) {
    const file = files?.[0]
    if (!file) return
    setUploading(true)
    try {
      const photo = await siteContentApi.uploadPhoto(hotelId, file)
      onUploaded(photo.path, photo.url)
      onChange(many ? [...value, photo.path].slice(0, max) : [photo.path])
    } catch (e) {
      toast.fromError(e, 'Could not upload the photo')
    } finally {
      setUploading(false)
      if (input.current) input.current.value = ''
    }
  }
  function addLink() {
    const url = link.trim()
    if (!/^https:\/\/\S+$/.test(url)) return toast.error('Photo links must start with https://')
    onChange(many ? [...value, url].slice(0, max) : [url])
    setLink('')
  }

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-text">{label} <span className="font-normal text-subtle">{many ? `(up to ${max})` : ''}</span></p>
      <div className="flex flex-wrap gap-3">
        {value.map((v, i) => (
          <div key={v + i} className="relative">
            <img src={previews[v] ?? v} alt="" className="h-24 w-36 rounded-xl border border-border object-cover" />
            <button type="button" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label="Remove photo"
              className="absolute right-1.5 top-1.5 grid size-7 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80">
              <Trash2 className="size-3.5" />
            </button>
          </div>
        ))}
        {!full && (
          <button type="button" onClick={() => input.current?.click()} disabled={uploading}
            className="grid h-24 w-36 place-items-center rounded-xl border border-dashed border-border-strong text-sm text-muted hover:border-primary hover:text-primary disabled:opacity-60">
            <span className="flex flex-col items-center gap-1"><ImagePlus className="size-5" />{uploading ? 'Uploading…' : 'Upload'}</span>
          </button>
        )}
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/avif" className="hidden" onChange={(e) => void upload(e.target.files)} />
      </div>
      {!full && (
        <div className="flex max-w-xl gap-2">
          <Input type="url" placeholder="…or paste a photo link (https://)" value={link} onChange={(e) => setLink(e.target.value)} aria-label={`${label} link`} />
          <Button type="button" variant="outline" onClick={addLink} disabled={!link.trim()}><Link2 className="size-4" />Add</Button>
        </div>
      )}
      {!value.length && <p className="text-xs text-subtle">None chosen: the site uses the property's own photos.</p>}
    </div>
  )
}

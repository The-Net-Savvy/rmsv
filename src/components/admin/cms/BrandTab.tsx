import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleCheck, ImageUp, RotateCcw, Trash2, TriangleAlert } from 'lucide-react'
import { Button, Card, ErrorNote, Field, Input, Skeleton } from '../../ui'
import { ToneBadge } from '../../shared'
import { BRAND_IMAGE_MAX, BRAND_IMAGE_TYPES } from '../../../lib/cms-api'
import { adminSiteQuery, useRemoveLogo, useUpdateSite, useUploadLogo } from '../../../lib/cms-queries'
import { BRAND_KEYS, brandTokens, contrastChecks, DEFAULT_BRAND, type BrandKey } from '../../../lib/theme-tokens'
import { toast } from '../../../lib/toast'
import type { Brand, SiteContent } from '../../../lib/types'
import { cn } from '../../../lib/utils'

const LABEL: Record<BrandKey, { name: string; hint: string }> = {
  primary: { name: 'Primary', hint: 'Buttons, links, highlights' },
  bg: { name: 'Background', hint: 'Behind everything' },
  surface: { name: 'Surface', hint: 'Cards, menus, forms' },
  text: { name: 'Text', hint: 'Body text; headings are derived' },
}
const HEX = /^#[0-9a-f]{6}$/i
const sameBrand = (a: Brand, b: Brand) => BRAND_KEYS.every((k) => a.light[k] === b.light[k] && a.dark[k] === b.dark[k])

export function BrandTab() {
  const { data, error, isPending } = useQuery(adminSiteQuery())
  if (error) return <ErrorNote>{error.message}</ErrorNote>
  if (isPending) return <Skeleton className="h-96 rounded-3xl" />
  return (
    <div className="space-y-6">
      <ColoursCard key={JSON.stringify(data.brand)} site={data} />
      <IdentityCard key={`${data.siteName}|${data.tagline}`} site={data} />
      <LogosCard site={data} />
    </div>
  )
}

function ColoursCard({ site }: { site: SiteContent }) {
  const [draft, setDraft] = useState<Brand>(site.brand)
  const save = useUpdateSite()
  const dirty = !sameBrand(draft, site.brand)
  const complete = BRAND_KEYS.every((k) => HEX.test(draft.light[k]) && HEX.test(draft.dark[k]))
  const checks = { light: contrastChecks(draft.light), dark: contrastChecks(draft.dark) }
  const readable = checks.light.every((c) => c.ok) && checks.dark.every((c) => c.ok)

  // Unsaved colours show across the whole dashboard while editing; leaving the tab drops the preview.
  useEffect(() => { brandTokens.preview(dirty && complete ? draft : null) }, [draft, dirty, complete])
  useEffect(() => () => brandTokens.preview(null), [])

  const set = (mode: keyof Brand, k: BrandKey, v: string) => setDraft((d) => ({ ...d, [mode]: { ...d[mode], [k]: v } }))
  const submit = () => save.mutate({ brand: draft }, {
    onSuccess: () => toast.success('Brand colours saved', { description: 'Every visitor sees them from their next page load.' }),
    onError: (err) => toast.fromError(err, 'Could not save the colours'),
  })

  return (
    <Card className="space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-strong">Brand colours</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Four colours per mode; every other shade is worked out from them. Unreadable combinations can’t be saved.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setDraft(DEFAULT_BRAND)} disabled={sameBrand(draft, DEFAULT_BRAND)}>
          <RotateCcw className="size-3.5" /> Use the default colours
        </Button>
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        {(['light', 'dark'] as const).map((mode) => (
          <div key={mode} className="space-y-4 rounded-3xl border border-border p-4 sm:p-5">
            <h3 className="font-semibold text-strong">{mode === 'light' ? 'Light mode' : 'Dark mode'}</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              {BRAND_KEYS.map((k) => (
                <ColourInput key={k} label={LABEL[k].name} hint={LABEL[k].hint} value={draft[mode][k]} onChange={(v) => set(mode, k, v)} />
              ))}
            </div>
            <Sample set={draft[mode]} />
            <ul className="flex flex-wrap gap-2" aria-label={`${mode} mode readability`}>
              {checks[mode].map((c) => (
                <li key={c.label}>
                  <ToneBadge tone={c.ok ? 'success' : 'danger'} dot={false}>
                    {c.ok ? <CircleCheck className="size-3.5" /> : <TriangleAlert className="size-3.5" />}
                    {c.label}: {c.ratio.toFixed(1)}:1{c.ok ? '' : ` (needs ${c.min}:1)`}
                  </ToneBadge>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border pt-4">
        {dirty && <p className="mr-auto text-sm text-muted">{complete ? 'Previewing unsaved colours on this page.' : 'Finish every colour as #rrggbb to preview it.'}</p>}
        <Button variant="ghost" onClick={() => setDraft(site.brand)} disabled={!dirty}>Discard changes</Button>
        <Button onClick={submit} loading={save.isPending} disabled={!dirty || !complete || !readable}>Save colours</Button>
      </div>
      {dirty && complete && !readable && <ErrorNote>Some text would be hard to read. Adjust the colours marked in red, then save.</ErrorNote>}
    </Card>
  )
}

/** A small page drawn with the raw colours, so each mode can be judged side by side. */
function Sample({ set }: { set: Record<BrandKey, string> }) {
  const ok = BRAND_KEYS.every((k) => HEX.test(set[k]))
  if (!ok) return null
  return (
    <div aria-hidden className="rounded-2xl p-4" style={{ background: set.bg, color: set.text }}>
      <div className="rounded-xl p-4" style={{ background: set.surface }}>
        <p className="text-sm font-bold">Seaview Double</p>
        <p className="mt-1 text-xs opacity-80">2 guests · Breakfast included</p>
        <div className="mt-3 flex items-center gap-3">
          <span className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white" style={{ background: set.primary }}>Reserve</span>
          <span className="text-xs font-semibold underline" style={{ color: set.primary }}>See photos</span>
        </div>
      </div>
    </div>
  )
}

function ColourInput({ label, hint, value, onChange }: { label: string; hint: string; value: string; onChange: (v: string) => void }) {
  const valid = HEX.test(value)
  return (
    <Field label={label} hint={valid ? hint : 'Use a colour like #1e293b'}>
      <div className="flex items-center gap-2">
        <input type="color" value={valid ? value : '#000000'} onChange={(e) => onChange(e.target.value)} aria-label={`${label} colour picker`}
          className="size-11 shrink-0 cursor-pointer rounded-2xl border border-border bg-surface p-1" />
        <Input value={value} spellCheck={false} aria-invalid={!valid} aria-label={`${label} colour value`} maxLength={7}
          onChange={(e) => onChange(e.target.value.trim().toLowerCase())}
          className={cn('font-mono uppercase', !valid && 'border-danger focus:border-danger')} />
      </div>
    </Field>
  )
}

function IdentityCard({ site }: { site: SiteContent }) {
  const [name, setName] = useState(site.siteName)
  const [tagline, setTagline] = useState(site.tagline)
  const save = useUpdateSite()
  const dirty = name !== site.siteName || tagline !== site.tagline
  return (
    <Card className="space-y-4 p-6">
      <div>
        <h2 className="text-lg font-semibold text-strong">Name and tagline</h2>
        <p className="mt-1 text-sm text-muted">The name appears next to the built-in logo and in browser tabs.</p>
      </div>
      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Field label="Site name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} /></Field>
        <Field label="Tagline" hint={`${tagline.length}/160`}><Input value={tagline} onChange={(e) => setTagline(e.target.value)} maxLength={160} /></Field>
      </div>
      <div className="flex justify-end">
        <Button disabled={!dirty || !name.trim()} loading={save.isPending} onClick={() => save.mutate({ siteName: name.trim(), tagline: tagline.trim() }, {
          onSuccess: () => toast.success('Name and tagline saved'),
          onError: (err) => toast.fromError(err, 'Could not save the name'),
        })}>Save</Button>
      </div>
    </Card>
  )
}

function LogosCard({ site }: { site: SiteContent }) {
  return (
    <Card className="space-y-4 p-6">
      <div>
        <h2 className="text-lg font-semibold text-strong">Logos</h2>
        <p className="mt-1 text-sm text-muted">
          One for each mode: dark artwork for light mode, light artwork for dark mode (also used over photos).
          PNG, JPEG, WebP or AVIF up to 2 MB, ideally about 360×72 px with a transparent background. SVG is not accepted.
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <LogoSlot mode="light" url={site.logos.light} />
        <LogoSlot mode="dark" url={site.logos.dark} />
      </div>
    </Card>
  )
}

function LogoSlot({ mode, url }: { mode: 'light' | 'dark'; url: string | null }) {
  const input = useRef<HTMLInputElement>(null)
  const upload = useUploadLogo()
  const remove = useRemoveLogo()
  const onFile = (file: File | undefined) => {
    if (!file) return
    if (!BRAND_IMAGE_TYPES.includes(file.type)) return toast.error('Logos must be PNG, JPEG, WebP or AVIF', { description: 'SVG files can carry scripts, so they are not accepted.' })
    if (file.size > BRAND_IMAGE_MAX) return toast.error(`This file is ${(file.size / 1048576).toFixed(1)} MB; logos can be at most 2 MB`)
    upload.mutate({ mode, file }, {
      onSuccess: () => toast.success(`${mode === 'light' ? 'Light' : 'Dark'} mode logo updated`),
      onError: (err) => toast.fromError(err, 'Could not upload the logo'),
    })
  }
  // The preview sits on that mode's own background, so the logo is judged where it will appear.
  const { surface: bg, text: ink } = DEFAULT_BRAND[mode]
  return (
    <div className="space-y-3 rounded-3xl border border-border p-4">
      <p className="text-sm font-semibold text-strong">{mode === 'light' ? 'Light mode' : 'Dark mode'}</p>
      <div className="grid h-24 place-items-center rounded-2xl border border-border" style={{ background: bg }}>
        {url ? <img src={url} alt={`${mode} mode logo`} className="max-h-14 max-w-[80%] object-contain" />
          : <span className="text-xs opacity-70" style={{ color: ink }}>Built-in logo</span>}
      </div>
      <input ref={input} type="file" accept={BRAND_IMAGE_TYPES.join(',')} hidden onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = '' }} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" loading={upload.isPending} onClick={() => input.current?.click()}><ImageUp className="size-4" /> {url ? 'Replace' : 'Upload'}</Button>
        {url && (
          <Button size="sm" variant="ghost" loading={remove.isPending} onClick={() => remove.mutate(mode, {
            onSuccess: () => toast.info('Back to the built-in logo'),
            onError: (err) => toast.fromError(err, 'Could not remove the logo'),
          })}><Trash2 className="size-4" /> Use the built-in logo</Button>
        )}
      </div>
    </div>
  )
}

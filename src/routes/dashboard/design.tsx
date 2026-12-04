import { useState, type ReactNode } from 'react'
import { RotateCcw, TriangleAlert } from 'lucide-react'
import { Button, Card, Field, Input, StatusBadge, ThemeToggle } from '../../components/ui'
import {
  Breadcrumb, ImageSlider, ListPagination, LoadingSpinner, RichText, RichTextEditor, StarRating, ToneBadge, usePagination,
} from '../../components/shared'
import { IMG } from '../../lib/seed'
import { useTheme } from '../../lib/theme'
import { BRAND_KEYS, brandTokens, contrastRatio, useBrandTokens, type BrandKey } from '../../lib/theme-tokens'
import { toast, type ToastKind } from '../../lib/toast'
import { STATUS_LABEL, type BookingStatus } from '../../lib/types'
import { cn } from '../../lib/utils'

const DERIVED = [
  ['strong', 'Headings'], ['text', 'Body text'], ['muted', 'Secondary text'], ['subtle', 'Hints, icons'],
  ['surface-2', 'Raised fill'], ['surface-3', 'Sunken fill'], ['border', 'Lines'], ['border-strong', 'Strong lines'],
  ['primary-hover', 'Primary hover'], ['primary-soft', 'Primary tint'], ['focus', 'Focus ring'],
] as const
const STATUS = ['success', 'warning', 'danger', 'accent', 'highlight'] as const
const CHART = ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'] as const
const BRAND_LABEL: Record<BrandKey, string> = { primary: 'Primary', bg: 'Background', surface: 'Surface', text: 'Text' }
const SAMPLE = [38, 52, 45, 61, 70, 66, 58]

export function DesignSystemPage() {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 pt-2">
        <div>
          <Breadcrumb items={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Design system' }]} />
          <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-strong sm:text-4xl">Design system</h1>
          <p className="mt-1 max-w-xl text-muted">Theme tokens, colours and shared components. Everything here follows light/dark mode and the brand colours below.</p>
        </div>
        <ThemeToggle />
      </div>

      <BrandEditor />

      <Section title="Derived tokens" note="Computed from the four brand colours with color-mix(). Not editable on their own.">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {DERIVED.map(([token, use]) => <Swatch key={token} token={token} use={use} />)}
        </div>
      </Section>

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="Status colours" note="Fixed per mode; brand changes don't affect them.">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {STATUS.map((t) => <Swatch key={t} token={t} use={t === 'highlight' ? 'Photo banner CTA' : `${t[0]!.toUpperCase()}${t.slice(1)}`} />)}
          </div>
        </Section>
        <Section title="Chart palette" note="Okabe–Ito, readable with the common forms of colour blindness.">
          <ChartSample />
        </Section>
      </div>

      <ToastPlayground />

      <Section title="Components">
        <div className="grid gap-6 lg:grid-cols-2">
          <Demo name="LoadingSpinner">
            <div className="flex flex-wrap items-center gap-6">
              <LoadingSpinner />
              <LoadingSpinner label="Loading rooms…" />
              <Button loading>Saving</Button>
            </div>
          </Demo>
          <Demo name="StatusBadge">
            <div className="flex flex-wrap gap-2">
              {(Object.keys(STATUS_LABEL) as BookingStatus[]).map((s) => <StatusBadge key={s} status={s} />)}
              <ToneBadge tone="accent" dot={false}>Featured</ToneBadge>
            </div>
          </Demo>
          <Demo name="StarRating">
            <RatingDemo />
          </Demo>
          <Demo name="Breadcrumb">
            <Breadcrumb items={[{ label: 'Hotels', to: '/dashboard' }, { label: 'Malta', to: '/dashboard' }, { label: 'The Malta Suite' }]} />
          </Demo>
          <Demo name="ListPagination" className="lg:col-span-2">
            <PaginationDemo />
          </Demo>
          <Demo name="ImageSlider">
            <ImageSlider images={[IMG.santorini, IMG.room1, IMG.pool, IMG.maldives]} alt="Sample hotel" />
          </Demo>
          <Demo name="RichTextEditor">
            <EditorDemo />
          </Demo>
        </div>
      </Section>
    </div>
  )
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-semibold text-strong">{title}</h2>
      {note && <p className="mt-0.5 text-sm text-muted">{note}</p>}
      <div className="mt-5">{children}</div>
    </Card>
  )
}

function Demo({ name, children, className }: { name: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('rounded-3xl border border-border p-4 sm:p-5', className)}>
      <p className="mb-4 font-mono text-xs font-semibold text-subtle">&lt;{name} /&gt;</p>
      {children}
    </div>
  )
}

function Swatch({ token, use }: { token: string; use: string }) {
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-surface-2 p-2.5">
      <span className="size-10 shrink-0 rounded-xl border border-border" style={{ background: `var(--color-${token})` }} />
      <div className="min-w-0">
        <p className="truncate font-mono text-xs font-semibold text-strong">{token}</p>
        <p className="truncate text-xs text-muted">{use}</p>
      </div>
    </div>
  )
}

function BrandEditor() {
  const mode = useTheme()
  useBrandTokens() // re-render when overrides change
  const value = (k: BrandKey) => brandTokens.value(mode, k)
  const ratio = contrastRatio(value('text'), value('surface'))
  const primaryRatio = contrastRatio('#ffffff', value('primary'))
  const overridden = Object.keys(brandTokens.get()[mode] ?? {}).length > 0

  return (
    <Section title={`Brand colours · ${mode} mode`} note="The only four inputs. Changes apply instantly, are saved in this browser, and are kept separately per mode.">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {BRAND_KEYS.map((k) => (
          <ColourInput key={`${mode}-${k}`} label={BRAND_LABEL[k]} value={value(k)} onChange={(v) => brandTokens.set(mode, k, v)} />
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <ContrastNote label="Text on surface" ratio={ratio} min={4.5} />
        <ContrastNote label="White on primary" ratio={primaryRatio} min={3} />
        <Button variant="outline" size="sm" className="ml-auto" disabled={!overridden} onClick={() => { brandTokens.reset(mode); toast.info(`${mode === 'dark' ? 'Dark' : 'Light'} brand colours reset`) }}>
          <RotateCcw className="size-3.5" /> Reset {mode} colours
        </Button>
      </div>
    </Section>
  )
}

function ColourInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState(value)
  const [seen, setSeen] = useState(value)
  if (value !== seen) { setSeen(value); setDraft(value) }
  const valid = /^#[0-9a-f]{6}$/i.test(draft)
  return (
    <Field label={label}>
      <div className="flex items-center gap-2">
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label={`${label} colour picker`}
          className="size-11 shrink-0 cursor-pointer rounded-2xl border border-border bg-surface p-1" />
        <Input
          value={draft}
          spellCheck={false}
          aria-invalid={!valid}
          onChange={(e) => { setDraft(e.target.value); if (/^#[0-9a-f]{6}$/i.test(e.target.value)) onChange(e.target.value) }}
          className={cn('font-mono uppercase', !valid && 'border-danger focus:border-danger')}
        />
      </div>
    </Field>
  )
}

function ContrastNote({ label, ratio, min }: { label: string; ratio: number; min: number }) {
  const ok = ratio >= min
  return (
    <ToneBadge tone={ok ? 'success' : 'danger'} dot={false}>
      {!ok && <TriangleAlert className="size-3.5" />}
      {label}: {ratio.toFixed(1)}:1 {ok ? '' : `(needs ${min}:1)`}
    </ToneBadge>
  )
}

function ChartSample() {
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
  return (
    <div>
      <div className="flex h-40 items-end gap-2" role="img" aria-label="Sample stacked bar chart using the five chart colours">
        {SAMPLE.map((total, i) => (
          <div key={i} className="flex h-full min-w-0 flex-1 flex-col justify-end gap-0.5">
            {CHART.map((c, j) => (
              <div key={c} className={cn('w-full', j === 0 && 'rounded-t-md')} style={{ height: `${(total / 100) * ((5 - j) / 15) * 100}%`, background: `var(--color-${c})` }} />
            ))}
            <span className="mt-1.5 text-center text-[11px] text-subtle">{days[i]}</span>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2">
        {CHART.map((c) => (
          <span key={c} className="inline-flex items-center gap-1.5 font-mono text-xs text-muted">
            <span className="size-3 rounded" style={{ background: `var(--color-${c})` }} /> {c}
          </span>
        ))}
      </div>
    </div>
  )
}

function ToastPlayground() {
  const kinds: { kind: ToastKind; title: string; description: string }[] = [
    { kind: 'success', title: 'Booking confirmed', description: 'RV-1042 · The Malta Suite, 3 nights' },
    { kind: 'info', title: 'Hold expires in 10 minutes', description: 'Complete payment to keep the room' },
    { kind: 'warning', title: 'Room under maintenance', description: 'New bookings are paused' },
    { kind: 'error', title: 'Payment could not be verified', description: 'Paystack returned "abandoned". Nothing was charged.' },
  ]
  return (
    <Section title="Toasts" note="Each type has its own colour and duration; errors are red, stay 10 s and can be dismissed. Any call can override colour and duration.">
      <div className="flex flex-wrap gap-2">
        {kinds.map(({ kind, title, description }) => (
          <Button key={kind} variant="outline" size="sm" onClick={() => toast[kind](title, { description })}>
            <span className="size-2 rounded-full" style={{ background: `var(--color-${kind === 'error' ? 'danger' : kind === 'info' ? 'primary' : kind})` }} />
            {kind[0]!.toUpperCase() + kind.slice(1)}
          </Button>
        ))}
        <Button variant="outline" size="sm" onClick={() => toast.success('Custom colour and duration', { description: 'chart-4, stays 2 seconds', color: 'var(--color-chart-4)', duration: 2000 })}>
          <span className="size-2 rounded-full bg-chart-4" /> Per-call override
        </Button>
        <Button variant="ghost" size="sm" onClick={() => toast.dismiss()}>Dismiss all</Button>
      </div>
    </Section>
  )
}

function RatingDemo() {
  const [v, setV] = useState(4)
  return (
    <div className="space-y-3">
      <StarRating value={4.5} label="Average rating" />
      <StarRating value={v} onChange={setV} size="md" label="Your rating" />
    </div>
  )
}

const DEMO_ROWS = Array.from({ length: 47 }, (_, i) => `Booking RV-${1001 + i}`)
function PaginationDemo() {
  const pager = usePagination(DEMO_ROWS, 5)
  return (
    <div>
      <ul className="mb-4 grid gap-1.5 sm:grid-cols-5">
        {pager.pageItems.map((r) => <li key={r} className="rounded-xl bg-surface-2 px-3 py-2 text-sm text-text">{r}</li>)}
      </ul>
      <ListPagination page={pager.page} pageSize={pager.pageSize} total={pager.total} onPageChange={pager.setPage} noun="bookings" />
    </div>
  )
}

function EditorDemo() {
  const [html, setHtml] = useState('<h2>House rules</h2><p>Check-in from <strong>3 pm</strong>. Quiet hours start at 10 pm.</p><ul><li>No smoking indoors</li><li>Pets on request</li></ul>')
  return (
    <div className="space-y-3">
      <RichTextEditor value={html} onChange={setHtml} label="House rules" />
      <details className="rounded-2xl bg-surface-2 p-3 text-sm">
        <summary className="cursor-pointer font-medium text-muted">Rendered output</summary>
        <RichText html={html} className="mt-3" />
      </details>
    </div>
  )
}

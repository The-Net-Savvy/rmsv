import { ArrowRight, BedDouble, Clock, Coffee, CreditCard, Globe, Heart, CircleHelp, Leaf, Mail, Map, Phone, Shield, Sparkles, Star, Sun, Users, type LucideIcon } from 'lucide-react'
import { RichText } from '../shared'
import { Breadcrumb } from '../shared'
import { ContactForm } from './ContactForm'
import { SmartLink } from './SmartLink'
import type { FeatureIcon, PageBlock, PageHero as Hero } from '../../lib/types'
import { cn } from '../../lib/utils'

export const FEATURE_ICON: Record<FeatureIcon, LucideIcon> = {
  sparkles: Sparkles, shield: Shield, heart: Heart, map: Map, clock: Clock, star: Star, users: Users, bed: BedDouble, card: CreditCard,
  mail: Mail, phone: Phone, globe: Globe, leaf: Leaf, sun: Sun, coffee: Coffee, help: CircleHelp,
}

/** A stored image reference as a URL: https and demo data: URLs as they are (server responses add imageUrl). */
export const imageSrc = (image: string | null | undefined, imageUrl?: string | null) =>
  imageUrl ?? (image && (image.startsWith('https://') || image.startsWith('data:image/')) ? image : null)

/** The top of a content page: label, title and intro, over a photo when there is one. */
export function PageHero({ hero, title, subtitle, crumb }: { hero: Hero; title: string; subtitle?: string; crumb?: string }) {
  const src = imageSrc(hero.image, hero.imageUrl)
  const crumbs = [{ label: 'Home', to: '/' }, { label: crumb ?? (hero.eyebrow || title) }]
  if (src) {
    return (
      <section className="relative isolate overflow-hidden rounded-[32px] bg-black sm:rounded-[40px]">
        <img src={src} alt="" className="absolute inset-0 -z-10 size-full object-cover" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-r from-black/85 via-black/55 to-black/15" />
        <div className="max-w-2xl p-6 py-14 sm:p-12 sm:py-20">
          {hero.eyebrow && <p className="text-xs font-bold uppercase tracking-[0.28em] text-white/80">{hero.eyebrow}</p>}
          <h1 className="mt-3 text-4xl font-extrabold tracking-tight text-white sm:text-5xl">{title}</h1>
          {subtitle && <p className="mt-4 text-base leading-relaxed text-white/85 sm:text-lg">{subtitle}</p>}
        </div>
      </section>
    )
  }
  return (
    <section className="pt-2">
      <Breadcrumb items={crumbs} />
      {hero.eyebrow && <p className="mt-6 text-xs font-bold uppercase tracking-[0.28em] text-primary">{hero.eyebrow}</p>}
      <h1 className={cn('text-4xl font-extrabold tracking-tight text-strong sm:text-5xl', hero.eyebrow ? 'mt-3' : 'mt-6')}>{title}</h1>
      {subtitle && <p className="mt-4 max-w-2xl text-base leading-relaxed text-muted sm:text-lg">{subtitle}</p>}
    </section>
  )
}

/** The body of a content page, block by block. Unknown block types are skipped, never shown raw. */
export function PageBlocks({ blocks }: { blocks: PageBlock[] }) {
  return (
    <div className="space-y-10">
      {blocks.map((b, i) => <Block key={i} block={b} />)}
    </div>
  )
}

function Block({ block: b }: { block: PageBlock }) {
  switch (b.type) {
    case 'rich_text':
      return <RichText html={b.html} className="rich-text-page max-w-3xl" />
    case 'features':
      return (
        <section>
          {b.title && <h2 className="mb-5 text-2xl font-bold tracking-tight text-strong">{b.title}</h2>}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {b.items.map((it, i) => {
              const Icon = FEATURE_ICON[it.icon ?? 'sparkles'] ?? Sparkles
              return (
                <div key={i} className="rounded-3xl border border-border bg-surface p-5">
                  <span className="grid size-10 place-items-center rounded-2xl bg-primary-soft text-primary"><Icon className="size-5" /></span>
                  <h3 className="mt-4 font-semibold text-strong">{it.title}</h3>
                  {it.text && <p className="mt-1 text-sm leading-relaxed text-muted">{it.text}</p>}
                </div>
              )
            })}
          </div>
        </section>
      )
    case 'faq':
      return (
        <section className="max-w-3xl">
          {b.title && <h2 className="mb-4 text-2xl font-bold tracking-tight text-strong">{b.title}</h2>}
          <div className="divide-y divide-border rounded-3xl border border-border bg-surface">
            {b.items.map((it, i) => (
              <details key={i} className="group px-5 py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium text-strong [&::-webkit-details-marker]:hidden">
                  {it.question}
                  <span aria-hidden className="text-xl leading-none text-subtle transition group-open:rotate-45">+</span>
                </summary>
                <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-muted">{it.answer}</p>
              </details>
            ))}
          </div>
        </section>
      )
    case 'cta':
      return (
        <section className="flex flex-col items-start gap-4 rounded-3xl bg-primary-soft p-6 sm:flex-row sm:items-center sm:justify-between sm:p-8">
          <div>
            <h2 className="text-xl font-bold text-strong">{b.title}</h2>
            {b.text && <p className="mt-1 text-sm text-muted">{b.text}</p>}
          </div>
          <SmartLink href={b.href} className="inline-flex h-11 shrink-0 items-center gap-2 rounded-2xl bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-hover">
            {b.label} <ArrowRight className="size-4" />
          </SmartLink>
        </section>
      )
    case 'image': {
      const src = imageSrc(b.image, b.imageUrl)
      if (!src) return null
      return (
        <figure className="max-w-4xl">
          <img src={src} alt={b.alt ?? ''} loading="lazy" className="w-full rounded-3xl object-cover" />
          {b.caption && <figcaption className="mt-2 text-sm text-subtle">{b.caption}</figcaption>}
        </figure>
      )
    }
    case 'contact_form':
      return <div className="max-w-3xl"><ContactForm title={b.title} text={b.text} /></div>
    default:
      return null
  }
}

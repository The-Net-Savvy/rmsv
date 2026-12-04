import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { ArrowRight } from 'lucide-react'
import { Img } from './ui'
import { cn } from '../lib/utils'

/** Lime pill CTA used on photo banners. Apply to a <Link> via `bannerButtonClass`. */
export const bannerButtonClass =
  'group inline-flex h-11 shrink-0 items-center gap-2 rounded-full bg-lime-glow pl-5 pr-1.5 text-sm font-bold text-slate-950 transition hover:brightness-105'

export function BannerButtonInner({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <span className="grid size-8 place-items-center rounded-full bg-slate-950 text-lime-glow transition group-hover:translate-x-0.5">
        <ArrowRight className="size-4" />
      </span>
    </>
  )
}

export function BannerButton({ children, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...props} className={cn(bannerButtonClass, className)}>
      <BannerButtonInner>{children}</BannerButtonInner>
    </button>
  )
}

interface Props {
  image: string
  /** Text in the frosted "live" chip, top-left. Defaults to today's date. */
  chip?: string
  eyebrow: string
  title: string
  /** Second headline line, in lime. */
  accent: string
  subtitle?: ReactNode
  action?: ReactNode
  /** Right-hand content on wide screens, e.g. <BannerStats> or a ring. */
  aside?: ReactNode
  /** Leave room at the bottom for content that overlaps the banner edge. */
  overlap?: boolean
}

/** Bold photo header shared by the dashboard pages, matching the landing hero. */
export function PageBanner({ image, chip, eyebrow, title, accent, subtitle, action, aside, overlap }: Props) {
  return (
    <section className="relative isolate overflow-hidden rounded-[32px] bg-slate-950 sm:rounded-[40px]">
      <Img src={image} alt="" className="animate-kenburns absolute inset-0 -z-10 size-full" />
      <div className="absolute inset-0 -z-10 bg-gradient-to-r from-slate-950/90 via-slate-950/60 to-slate-950/10" />
      <div className="absolute inset-0 -z-10 bg-gradient-to-t from-slate-950/70 via-transparent to-slate-950/30" />

      <div className={cn('flex flex-col gap-8 p-6 sm:p-9', overlap ? 'pb-24 sm:pb-24' : 'sm:pb-10')}>
        <div className="flex items-center justify-between gap-3">
          <span className="inline-flex min-w-0 items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-xs font-medium text-white backdrop-blur-md sm:text-sm">
            <span className="relative flex size-2 shrink-0">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-lime-glow opacity-75" />
              <span className="relative inline-flex size-2 rounded-full bg-lime-glow" />
            </span>
            <span className="truncate">
              {chip ?? `Live · ${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}`}
            </span>
          </span>
          {action}
        </div>

        <div className="grid items-end gap-8 md:grid-cols-[minmax(0,1fr)_auto]">
          <div className="animate-rise">
            <p className="flex items-center gap-3 text-xs font-bold uppercase tracking-[0.28em] text-lime-glow">
              <span className="h-px w-8 bg-lime-glow/70" /> {eyebrow}
            </p>
            <h1 className="mt-4 text-[clamp(2.6rem,6vw,5rem)] font-extrabold leading-[0.92] tracking-[-0.045em] text-white">
              {title}
              <br />
              <span className="text-lime-glow">{accent}</span>
            </h1>
            {subtitle && <p className="mt-5 max-w-md text-sm leading-relaxed text-white/75 sm:text-base">{subtitle}</p>}
          </div>
          {aside}
        </div>
      </div>
    </section>
  )
}

/** Frosted stat tiles for the banner's right side. */
export function BannerStats({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid animate-rise grid-cols-3 gap-2 [animation-delay:.12s] md:gap-3">
      {items.map(({ label, value }) => (
        <div key={label} className="min-w-0 rounded-[22px] border border-white/20 bg-white/10 px-3 py-3.5 text-white sm:px-4 backdrop-blur-xl md:min-w-28 md:px-5 md:py-4">
          <dd className="truncate text-xl font-extrabold sm:text-2xl tracking-tight md:text-3xl">{value}</dd>
          <dt className="mt-1 break-words text-[10px] font-medium uppercase tracking-wide text-white/60 md:text-[11px] md:tracking-wider">{label}</dt>
        </div>
      ))}
    </dl>
  )
}

/** White bar that overlaps the bottom edge of a banner (search, filters…). */
export function BannerBar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="relative z-10 -mt-12 px-2 sm:px-5">
      <div className={cn('rounded-[28px] bg-surface p-2 shadow-soft', className)}>{children}</div>
    </div>
  )
}

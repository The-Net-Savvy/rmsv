import { useEffect, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react'
import {
  BadgeCheck, Bath, Moon, Sun, Car, Compass, Dumbbell, LoaderCircle, Mountain, Star, Tv, Utensils, Waves, Wifi, Wind, X, Sparkles,
  type LucideIcon,
} from 'lucide-react'
import { avatarTone, cn, initials } from '../lib/utils'
import { theme, useTheme } from '../lib/theme'
import { STATUS_LABEL, type BookingStatus, type GuestTier } from '../lib/types'

export function Logo({ className, light }: { className?: string; light?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5 font-bold tracking-tight', className)}>
      <span className="grid size-9 place-items-center rounded-xl bg-brand-500 text-white shadow-[0_8px_20px_-8px_var(--color-brand-500)]">
        <Compass className="size-5" strokeWidth={2.4} />
      </span>
      <span className={cn('text-lg', light ? 'text-white' : 'text-slate-900')}>Roomsville</span>
    </span>
  )
}

type Variant = 'primary' | 'success' | 'ghost' | 'outline' | 'soft'
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-brand-500 text-white hover:bg-brand-600 shadow-[0_10px_24px_-12px_var(--color-brand-500)]',
  success: 'bg-mint-500 text-white hover:bg-mint-600 shadow-[0_10px_24px_-12px_var(--color-mint-500)]',
  ghost: 'text-slate-600 hover:bg-slate-100',
  outline: 'border border-slate-200 bg-surface text-slate-700 hover:border-slate-300 hover:bg-slate-50',
  soft: 'bg-accent-50 text-accent-500 hover:bg-accent-100',
}

export function Button({
  variant = 'primary', size = 'md', loading, className, children, ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; loading?: boolean }) {
  return (
    <button
      {...props}
      disabled={props.disabled || loading}
      className={cn(
        'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-2xl font-semibold transition active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-60',
        size === 'sm' && 'h-9 px-3.5 text-sm',
        size === 'md' && 'h-11 px-5 text-sm',
        size === 'lg' && 'h-14 px-7 text-base',
        VARIANTS[variant],
        className,
      )}
    >
      {loading && <LoaderCircle className="size-4 animate-spin" />}
      {children}
    </button>
  )
}

export function IconButton({ className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className={cn(
        'grid size-11 shrink-0 place-items-center rounded-2xl border border-slate-200 bg-surface text-slate-600 transition hover:border-slate-300 hover:text-slate-900',
        className,
      )}
    >
      {children}
    </button>
  )
}

export function ThemeToggle({ className }: { className?: string }) {
  const t = useTheme()
  const label = t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'
  return (
    <IconButton onClick={theme.toggle} aria-label={label} title={label} className={className}>
      {t === 'dark' ? <Sun className="size-5" /> : <Moon className="size-5" />}
    </IconButton>
  )
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('rounded-[28px] bg-surface shadow-card', className)}>{children}</div>
}

/** Small orange pill, as in “View more” / “Save” in the concept. */
export function Pill({ children, className, onClick }: { children: ReactNode; className?: string; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn('rounded-lg bg-accent-50 px-2.5 py-1 text-xs font-medium text-accent-500 transition hover:bg-accent-100', className)}
    >
      {children}
    </button>
  )
}

export function Stars({ value, className }: { value: number; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-sm text-slate-500', className)}>
      <span className="inline-flex">
        {Array.from({ length: 5 }, (_, i) => (
          <Star key={i} className={cn('size-3.5', i < Math.round(value) ? 'fill-amber-400 text-amber-400' : 'fill-slate-200 text-slate-200')} />
        ))}
      </span>
      {value.toFixed(1).replace('.', ',')}
    </span>
  )
}

export function RatingBadge({ value, className }: { value: number; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-xl bg-white/95 px-2.5 py-1.5 text-xs font-medium text-slate-600 shadow-sm backdrop-blur', className)}>
      <Star className="size-4 fill-amber-400 text-amber-400" />
      {value.toFixed(1).replace('.', ',')}
    </span>
  )
}

export function Avatar({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cn('grid size-11 shrink-0 place-items-center rounded-2xl text-sm font-bold', avatarTone(name), className)}>
      {initials(name)}
    </span>
  )
}

export function TierBadge({ tier }: { tier: GuestTier }) {
  return tier === 'superstar' ? (
    <span className="inline-flex items-center gap-1.5 rounded-lg bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-600">
      <BadgeCheck className="size-3.5" /> Superstar member
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-500">
      Member
    </span>
  )
}

const STATUS_TONE: Record<BookingStatus, string> = {
  pending: 'bg-amber-50 text-amber-600',
  confirmed: 'bg-brand-50 text-brand-600',
  checked_in: 'bg-emerald-50 text-emerald-600',
  checked_out: 'bg-slate-100 text-slate-500',
  cancelled: 'bg-rose-50 text-rose-500',
}
export function StatusBadge({ status }: { status: BookingStatus }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-semibold', STATUS_TONE[status])}>
      <span className="size-1.5 rounded-full bg-current" />
      {STATUS_LABEL[status]}
    </span>
  )
}

export const FACILITIES: Record<string, { label: string; icon: LucideIcon }> = {
  wifi: { label: 'Wi-Fi', icon: Wifi },
  pool: { label: 'Pool', icon: Waves },
  'sea-view': { label: 'Sea view', icon: Mountain },
  breakfast: { label: 'Breakfast', icon: Utensils },
  spa: { label: 'Spa', icon: Bath },
  ac: { label: 'Air con', icon: Wind },
  tv: { label: 'Smart TV', icon: Tv },
  gym: { label: 'Gym', icon: Dumbbell },
  parking: { label: 'Parking', icon: Car },
}
export function FacilityIcon({ id, showLabel = true }: { id: string; showLabel?: boolean }) {
  const f = FACILITIES[id] ?? { label: id, icon: Sparkles }
  const Icon = f.icon
  return (
    <div className="flex flex-col items-center gap-2" title={f.label}>
      <span className="grid size-14 place-items-center rounded-2xl bg-slate-100 text-slate-600">
        <Icon className="size-5" />
      </span>
      {showLabel && <span className="text-xs text-slate-500">{f.label}</span>}
    </div>
  )
}

/** <img> that degrades to a soft gradient if the remote image fails. */
export function Img({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [src])
  if (failed) return <div role="img" aria-label={alt} className={cn('bg-gradient-to-br from-brand-200 via-sky-100 to-surface', className)} />
  return <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} className={cn('bg-slate-100 object-cover', className)} />
}

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle className={cn('size-5 animate-spin text-brand-500', className)} />
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-2xl bg-slate-200/70', className)} />
}

export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/30 p-4 backdrop-blur-sm sm:items-center" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="animate-rise max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[28px] bg-surface p-6 shadow-soft"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
          <IconButton onClick={onClose} aria-label="Close" className="size-9 rounded-xl"><X className="size-4" /></IconButton>
        </div>
        {children}
      </div>
    </div>
  )
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-slate-600">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-400">{hint}</span>}
    </label>
  )
}

const control = 'h-11 w-full rounded-2xl border border-slate-200 bg-surface px-4 text-sm text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-brand-400 focus:ring-4 focus:ring-brand-100'
export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn(control, props.className)} />
}
export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={cn(control, 'appearance-none pr-9 bg-[url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2712%27 height=%2712%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27%2394a3b8%27 stroke-width=%273%27%3E%3Cpath d=%27m6 9 6 6 6-6%27/%3E%3C/svg%3E")] bg-[right_14px_center] bg-no-repeat', props.className)} />
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <p className="rounded-2xl bg-rose-note px-4 py-3 text-sm leading-relaxed text-rose-500">{children}</p>
}

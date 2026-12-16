import { useEffect, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import {
  BadgeCheck, Bath, ChevronDown, Moon, Sun, Car, Compass, Dumbbell, LoaderCircle, Mountain, Star, Tv, Utensils, Waves, Wifi, Wind, X, Sparkles,
  type LucideIcon,
} from 'lucide-react'
import { avatarTone, cn, initials } from '../lib/utils'
import { theme, useTheme } from '../lib/theme'
import { useSite } from '../lib/site'
import { usePropertySite } from '../lib/property-site'
import { StarRating } from './shared/StarRating'
import { ToneBadge, type StatusTone } from './shared/StatusBadge'
import { STATUS_LABEL, type BookingStatus, type GuestTier } from '../lib/types'

/**
 * The site's logo: the uploaded one for the current mode (Brand & content), else the built-in mark with
 * the site name. `light` = drawn on a dark photo, so the dark-mode logo (light artwork) is used.
 */
/** `wrap`: a long name wraps instead of being cut short (the footer, where there is room below). */
export function Logo({ className, light, wrap }: { className?: string; light?: boolean; wrap?: boolean }) {
  const { site } = useSite()
  const property = usePropertySite()
  const mode = useTheme()
  const src = light ? site.logos.dark ?? null : site.logos[mode] ?? null
  const [failed, setFailed] = useState<string | null>(null)
  if (src && failed !== src) {
    return (
      <span className={cn('inline-flex min-w-0 items-center', className)}>
        {/* Narrower on phones, where the header also holds the menu, theme and account buttons. */}
        <img src={src} alt={site.siteName} onError={() => setFailed(src)} className="h-8 w-auto max-w-28 object-contain object-left sm:h-9 sm:max-w-44" />
      </span>
    )
  }
  // A property's own site with no logo shows its name with its initial, never Roomsville's mark.
  const hotel = property?.name ? property.name.trim().charAt(0).toUpperCase() : null
  return (
    <span className={cn('inline-flex min-w-0 max-w-full items-center gap-1.5 font-bold tracking-tight sm:gap-2.5', className)}>
      <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-primary text-white sm:size-9 shadow-[0_8px_20px_-8px_var(--color-primary)]">
        {hotel ? <span className="text-base sm:text-lg" aria-hidden>{hotel}</span> : <Compass className="size-5" strokeWidth={2.4} />}
      </span>
      <span className={cn(wrap ? 'min-w-0 break-words leading-tight' : 'truncate', 'text-base sm:text-lg', light ? 'text-white' : 'text-strong')}>{site.siteName}</span>
    </span>
  )
}

type Variant = 'primary' | 'success' | 'ghost' | 'outline' | 'soft' | 'danger'
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-primary text-white hover:bg-primary-hover shadow-[0_10px_24px_-12px_var(--color-primary)]',
  success: 'bg-success text-white hover:bg-success-hover shadow-[0_10px_24px_-12px_var(--color-success)]',
  ghost: 'text-muted hover:bg-surface-3',
  outline: 'border border-border bg-surface text-text hover:border-border-strong hover:bg-surface-2',
  soft: 'bg-accent-soft text-accent hover:bg-accent-soft',
  danger: 'border border-danger/40 bg-danger-soft text-danger hover:border-danger',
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
        'grid size-11 shrink-0 place-items-center rounded-2xl border border-border bg-surface text-muted transition hover:border-border-strong hover:text-strong',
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
      className={cn('rounded-lg bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent transition hover:bg-accent-soft', className)}
    >
      {children}
    </button>
  )
}

export function Stars({ value, className }: { value: number; className?: string }) {
  return <StarRating value={value} className={className} />
}

export function RatingBadge({ value, className }: { value: number; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-xl bg-white/95 px-2.5 py-1.5 text-xs font-medium text-muted shadow-sm backdrop-blur', className)}>
      <Star className="size-4 fill-warning text-warning" />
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
    <span className="inline-flex items-center gap-1.5 rounded-lg bg-primary-soft px-2.5 py-1 text-xs font-medium text-primary">
      <BadgeCheck className="size-3.5" /> Superstar member
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 rounded-lg bg-surface-3 px-2.5 py-1 text-xs font-medium text-muted">
      Member
    </span>
  )
}

const STATUS_TONE: Record<BookingStatus, StatusTone> = {
  pending: 'warning',
  confirmed: 'info',
  checked_in: 'success',
  checked_out: 'neutral',
  cancelled: 'danger',
}
export function StatusBadge({ status }: { status: BookingStatus }) {
  return <ToneBadge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</ToneBadge>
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
      <span className="grid size-14 place-items-center rounded-2xl bg-surface-3 text-muted">
        <Icon className="size-5" />
      </span>
      {showLabel && <span className="text-xs text-muted">{f.label}</span>}
    </div>
  )
}

/** <img> that degrades to a soft gradient if the remote image fails. */
export function Img({ src, alt, className, srcSet, sizes, eager }: { src: string; alt: string; className?: string; srcSet?: string; sizes?: string; eager?: boolean }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [src])
  if (failed) return <div role="img" aria-label={alt} className={cn('bg-gradient-to-br from-primary-tint via-chart-5/20 to-surface', className)} />
  return <img src={src} srcSet={srcSet} sizes={sizes} alt={alt} loading={eager ? 'eager' : 'lazy'} onError={() => setFailed(true)} className={cn('bg-surface-3 object-cover', className)} />
}

export { LoadingSpinner as Spinner } from './shared/LoadingSpinner'

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-2xl bg-border/70', className)} />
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
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 p-4 backdrop-blur-sm sm:items-center" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="animate-rise max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[28px] bg-surface p-6 shadow-soft"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-strong">{title}</h2>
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
      <span className="mb-1.5 block text-sm font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-subtle">{hint}</span>}
    </label>
  )
}

const control = 'h-11 w-full rounded-2xl border border-border bg-surface px-4 text-sm text-text outline-none transition placeholder:text-subtle focus:border-primary focus:ring-4 focus:ring-focus'
export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn(control, props.className)} />
}
export function Select({ wrapperClassName, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { wrapperClassName?: string }) {
  return (
    <span className={cn('relative block w-full', wrapperClassName)}>
      <select {...props} className={cn(control, 'appearance-none pr-9', props.className)} />
      <ChevronDown aria-hidden className="pointer-events-none absolute right-3.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
    </span>
  )
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <p className="rounded-2xl bg-danger-soft px-4 py-3 text-sm leading-relaxed text-danger">{children}</p>
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={3} {...props} className={cn(control, 'h-auto min-h-24 py-3 leading-relaxed', props.className)} />
}

/** On/off switch with a visible label. */
export function Switch({ checked, onChange, label, hint, disabled, hideLabel }: {
  checked: boolean; onChange: (next: boolean) => void; label: string; hint?: string; disabled?: boolean; hideLabel?: boolean
}) {
  return (
    <label className={cn('flex items-start justify-between gap-4', disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
      <span className={hideLabel ? 'sr-only' : 'min-w-0'}>
        <span className="block text-sm font-medium text-text">{label}</span>
        {hint && <span className="mt-0.5 block text-xs text-subtle">{hint}</span>}
      </span>
      <button
        type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn('relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus',
          checked ? 'bg-primary' : 'bg-border-strong')}
      >
        <span className={cn('absolute top-0.5 size-5 rounded-full bg-surface shadow transition-all', checked ? 'left-[22px]' : 'left-0.5')} />
      </button>
    </label>
  )
}

/** "Are you sure?" for destructive actions, in the app's own style (no native confirm()). */
export function ConfirmModal({ open, title, message, confirmLabel = 'Delete', loading, onConfirm, onClose, tone = 'danger', cancelLabel = 'Cancel' }: {
  open: boolean; title: string; message: ReactNode; confirmLabel?: string; loading?: boolean; onConfirm: () => void; onClose: () => void
  /** danger for deleting; primary for an ordinary change that still deserves a second look. */
  tone?: 'danger' | 'primary'; cancelLabel?: string
}) {
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <div className="text-sm leading-relaxed text-muted">{message}</div>
      <div className="mt-6 flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>{cancelLabel}</Button>
        <Button type="button" variant={tone === 'danger' ? 'danger' : 'primary'} loading={loading} onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </Modal>
  )
}

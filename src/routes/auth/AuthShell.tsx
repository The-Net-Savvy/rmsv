import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { ChevronLeft, Database } from 'lucide-react'
import { RoomInfoCard } from '../../components/RoomCard'
import { Img, Logo, ThemeToggle } from '../../components/ui'
import { authMode } from '../../lib/auth'
import { IMG, seedRooms } from '../../lib/seed'
import { hrefOn, site } from '../../lib/tenant'

/** Two-column frame shared by every sign-in page: the form on the left, a photo on the right. */
export function AuthShell({
  title, subtitle, children, footer, variant = 'guest', wide,
}: {
  title: string
  subtitle: string
  children: ReactNode
  footer?: ReactNode
  variant?: 'guest' | 'staff'
  wide?: boolean
}) {
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="flex flex-col px-4 py-6 sm:px-10">
        <div className="flex items-center justify-between">
          {site.guestArea ? <Link to="/"><Logo /></Link> : <a href={hrefOn('marketing')}><Logo /></a>}
          <div className="flex items-center gap-2">
            {/* On app.<root> (Stage 18.6) "home" is the Roomsville site, not this address's dashboard. */}
            {site.guestArea
              ? <Link to="/" className="flex items-center gap-1 text-sm font-medium text-muted hover:text-text"><ChevronLeft className="size-4" /> Home</Link>
              : <a href={hrefOn('marketing')} className="flex items-center gap-1 text-sm font-medium text-muted hover:text-text"><ChevronLeft className="size-4" /> Home</a>}
            <ThemeToggle />
          </div>
        </div>

        <div className={`mx-auto flex w-full ${wide ? 'max-w-xl' : 'max-w-md'} flex-1 flex-col justify-center py-12`}>
          {variant === 'staff' && (
            <span className="mb-3 w-fit rounded-full bg-accent-soft px-3 py-1 text-xs font-semibold text-accent">Staff area</span>
          )}
          <h1 className="text-3xl font-bold tracking-tight text-strong">{title}</h1>
          <p className="mt-2 text-muted">{subtitle}</p>

          <div className="mt-8 rounded-[28px] bg-surface p-6 shadow-card">{children}</div>
          {footer && <div className="mt-5 space-y-2 text-center text-sm text-muted">{footer}</div>}

          <p className="mt-6 flex items-start gap-2 text-xs leading-relaxed text-subtle">
            <Database className="mt-0.5 size-3.5 shrink-0" />
            {authMode === 'supabase'
              ? 'Connected to Supabase: accounts are stored in your project.'
              : 'Demo mode: accounts live in this browser only and no emails are sent. Add Supabase keys to .env.local to go live.'}
          </p>
        </div>
      </div>

      <div className="relative hidden p-4 lg:block">
        <div className="relative h-full overflow-hidden rounded-[36px]">
          <Img
            src={variant === 'staff' ? IMG.santoriniDome : seedRooms[0]!.image}
            alt={variant === 'staff' ? 'Blue-domed hotel overlooking the sea' : 'Bright hotel suite'}
            className="absolute inset-0 size-full"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent" />
          <div className="absolute inset-x-8 bottom-8">
            <p className="mb-5 max-w-md text-3xl font-semibold leading-tight text-white">
              {variant === 'staff' ? '“The front desk finally feels as calm as the view.”' : 'Your next stay, a few taps away.'}
            </p>
            <RoomInfoCard room={seedRooms[variant === 'staff' ? 1 : 0]!} className="max-w-md" />
          </div>
        </div>
      </div>
    </div>
  )
}

export function Divider({ children }: { children: ReactNode }) {
  return (
    <div className="my-6 flex items-center gap-3 text-xs text-subtle">
      <span className="h-px flex-1 bg-border" /> {children} <span className="h-px flex-1 bg-border" />
    </div>
  )
}

export function InfoNote({ children }: { children: ReactNode }) {
  return <div role="status" className="rounded-2xl bg-primary-soft px-4 py-3 text-sm text-primary">{children}</div>
}

/** Google's "G" mark, drawn with currentColor so it follows the theme. */
export function GoogleMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className} fill="currentColor">
      <path d="M21.35 11.1H12v2.98h5.35c-.23 1.4-1.66 4.1-5.35 4.1-3.22 0-5.85-2.67-5.85-5.96S8.78 6.26 12 6.26c1.83 0 3.06.78 3.76 1.45l2.56-2.47C16.68 3.7 14.55 2.75 12 2.75 6.9 2.75 2.75 6.9 2.75 12s4.15 9.25 9.25 9.25c5.34 0 8.88-3.75 8.88-9.04 0-.6-.07-1.06-.15-1.51Z" />
    </svg>
  )
}

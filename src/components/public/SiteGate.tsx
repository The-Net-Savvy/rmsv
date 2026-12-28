import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Clock, MapPinOff, PauseCircle, WifiOff } from 'lucide-react'
import { Logo } from '../ui'
import { siteStatusQuery } from '../../lib/property-site'
import { hasPrivateCode, privateProblem } from '../../lib/private-view'
import { privateSite } from '../../lib/public-api'
import { PrivateNotice } from './PrivateNotice'
import { ApiRequestError } from '../../lib/http'
import { hrefOn, site, type Site } from '../../lib/tenant'
import type { SiteStatus } from '../../lib/types'

/**
 * Stage 18.6: a property address ({slug}.roomsville.com) opens its booking site only when the property is live.
 * Unknown addresses get a 404, properties still being set up or reviewed "coming soon", suspended ones a notice.
 * Every other kind of address passes straight through.
 */
export function SiteGate({ children, current = site }: { children: ReactNode; current?: Site }) {
  const slug = current.kind === 'property' ? current.slug : null
  const status = useQuery({ ...siteStatusQuery(slug ?? ''), enabled: !!slug })

  if (current.kind === 'unknown') return <NoProperty />
  if (!slug) return children
  if (status.isPending) return <Loading />
  if (status.isError) {
    const e = status.error
    if (e instanceof ApiRequestError && e.status === 404) return <NoProperty />
    return (
      <SiteMessage icon={<WifiOff className="size-7" />} title="We couldn't load this hotel"
        text={e instanceof Error ? e.message : 'Check your connection, then try again.'}
        action={<button type="button" onClick={() => status.refetch()} className="font-semibold text-primary hover:underline">Try again</button>} />
    )
  }
  return <PropertyState status={status.data}>{children}</PropertyState>
}

const Loading = () => (
  <div className="grid min-h-screen place-items-center" role="status" aria-label="Loading">
    <span className="size-8 animate-spin rounded-full border-[3px] border-focus border-t-primary" />
  </div>
)

/** Not live yet: "coming soon", unless this tab came through the hotel's private link. */
function Pending({ status, children }: { status: SiteStatus; children: ReactNode }) {
  const view = useQuery({ queryKey: ['private-site', status.slug], queryFn: privateSite, enabled: hasPrivateCode(), staleTime: Infinity, retry: 1 })
  if (view.isLoading) return <Loading />
  if (view.data?.slug === status.slug) return <><PrivateNotice slug={status.slug} name={status.name} />{children}</>
  return <SiteMessage hotel icon={<Clock className="size-7" />} title={`${status.name} is coming soon`}
    text={privateProblem() ?? (view.isError ? view.error.message : 'This hotel is getting its booking site ready. Check back soon to see its rooms and book a stay.')} />
}

function PropertyState({ status, children }: { status: SiteStatus; children: ReactNode }) {
  // Stage 18.10: a live property whose free trial has ended is paused like a suspended one.
  if (status.status === 'active' && !status.locked) return children
  if (status.status === 'pending') return <Pending status={status}>{children}</Pending>
  return <SiteMessage hotel icon={<PauseCircle className="size-7" />} title={`${status.name} isn't taking bookings right now`}
    text="Online booking for this hotel is paused. If you already have a booking, it still stands: contact the hotel for anything about your stay." />
}

export function NoProperty() {
  return (
    <SiteMessage icon={<MapPinOff className="size-7" />} title="404 · No hotel at this address" code
      text="Check the address for typos. The hotel may also have moved to a new address." />
  )
}

/** `hotel`: a real property's own address, so it shows the hotel's brand and no link away to Roomsville. */
function SiteMessage({ icon, title, text, action, code, hotel }: { icon: ReactNode; title: string; text: string; action?: ReactNode; code?: boolean; hotel?: boolean }) {
  return (
    <main className="grid min-h-screen place-items-center bg-bg p-6 text-center">
      <div className="max-w-md">
        <div className="flex justify-center"><Logo /></div>
        <div className="mx-auto mt-10 grid size-16 place-items-center rounded-3xl bg-primary-soft text-primary">{icon}</div>
        <h1 className={code ? 'mt-6 text-2xl font-bold text-strong' : 'mt-6 text-3xl font-extrabold tracking-tight text-strong'}>{title}</h1>
        <p className="mt-3 text-muted">{text}</p>
        <div className="mt-8 flex flex-col items-center gap-3">
          {action}
          {!hotel && <a href={hrefOn('marketing')} className="text-sm font-semibold text-primary hover:underline">Go to Roomsville →</a>}
        </div>
      </div>
    </main>
  )
}

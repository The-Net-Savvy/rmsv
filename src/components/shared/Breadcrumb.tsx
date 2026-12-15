import { Fragment } from 'react'
import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { cn } from '../../lib/utils'
import { site } from '../../lib/tenant'
import { usePropertySite } from '../../lib/property-site'

export interface Crumb {
  label: string
  /** Route path. Omit for the current page (rendered as plain text). */
  to?: string
  params?: Record<string, string>
}

export function Breadcrumb({ items: all, className }: { items: Crumb[]; className?: string }) {
  // Where there is no "Hotels" list to go back to (the marketing site, a one-hotel property site), it is left out.
  // A hotel's own page (/hotels/<slug>) stays: on its property site that is the home page.
  const property = usePropertySite()
  const items = site.catalogue || property?.several ? all : all.filter((c) => c.to !== '/hotels')
  if (items.length < all.length && items.length < 2) return null
  return (
    <nav aria-label="Breadcrumb" className={cn('min-w-0', className)}>
      <ol className="flex min-w-0 items-center gap-1.5 text-sm">
        {items.map((c, i) => {
          const last = i === items.length - 1
          return (
            <Fragment key={c.label + i}>
              <li className={cn('min-w-0', last ? 'truncate' : 'shrink-0')}>
                {c.to && !last ? (
                  <Link to={c.to} params={c.params as never} className="rounded font-medium text-muted transition hover:text-strong focus-visible:outline-2 focus-visible:outline-primary">
                    {c.label}
                  </Link>
                ) : (
                  <span aria-current={last ? 'page' : undefined} className="font-semibold text-strong">{c.label}</span>
                )}
              </li>
              {!last && <li aria-hidden className="shrink-0 text-subtle"><ChevronRight className="size-4" /></li>}
            </Fragment>
          )
        })}
      </ol>
    </nav>
  )
}

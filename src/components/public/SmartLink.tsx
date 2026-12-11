import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { isInternalHref } from '../../lib/cms-api'
import { hrefOn, isStaffPath, site } from '../../lib/tenant'

/**
 * A link whose address comes from the CMS: page paths go through the router (no reload), https://
 * addresses open in a new tab, mailto:/tel: as they are. Addresses were checked on save (`hrefOk`).
 */
export function SmartLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  // Staff pages are on app.<root> in SaaS mode (Stage 18.6): a full link there.
  if (isInternalHref(href) && isStaffPath(href) && !site.staffArea) return <a href={hrefOn('app', href)} className={className}>{children}</a>
  if (isInternalHref(href)) {
    const [path, query] = href.split('?')
    const search = query ? Object.fromEntries(new URLSearchParams(query)) : undefined
    // CMS paths are any string, so they bypass the typed route list.
    return <Link to={path as never} search={search as never} className={className}>{children}</Link>
  }
  const external = href.startsWith('https://')
  return (
    <a href={href} className={className} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{children}</a>
  )
}

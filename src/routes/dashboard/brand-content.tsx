import { getRouteApi, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { FileText, Inbox, LayoutTemplate, Newspaper, Palette, type LucideIcon } from 'lucide-react'
import { BannerBar, PageBanner } from '../../components/PageBanner'
import { BrandTab } from '../../components/admin/cms/BrandTab'
import { LayoutTab } from '../../components/admin/cms/LayoutTab'
import { PagesTab } from '../../components/admin/cms/PagesTab'
import { BlogTab } from '../../components/admin/cms/BlogTab'
import { EnquiriesTab } from '../../components/admin/cms/EnquiriesTab'
import { useStaffAuth } from '../../lib/auth'
import { enquiriesQuery } from '../../lib/cms-queries'
import { IMG } from '../../lib/seed'
import { cn } from '../../lib/utils'

export const BRAND_CONTENT_TABS = ['brand', 'layout', 'pages', 'blog', 'enquiries'] as const
export type BrandContentTab = (typeof BRAND_CONTENT_TABS)[number]

const TABS: Record<BrandContentTab, { label: string; icon: LucideIcon }> = {
  brand: { label: 'Brand', icon: Palette },
  layout: { label: 'Header & footer', icon: LayoutTemplate },
  pages: { label: 'Pages', icon: FileText },
  blog: { label: 'Blog', icon: Newspaper },
  enquiries: { label: 'Enquiries', icon: Inbox },
}

const route = getRouteApi('/dashboard/brand-content')

/**
 * Brand & content (Stage 15). The main admin edits the brand, header and footer, pages and blog; every
 * staff member reads the Contact form's enquiries (hotel admins only those about their hotels).
 */
export function BrandContentPage() {
  const { user } = useStaffAuth()
  const main = user?.role === 'main_admin'
  const { tab: asked } = route.useSearch()
  const tabs = main ? BRAND_CONTENT_TABS : (['enquiries'] as const)
  const tab: BrandContentTab = asked && (tabs as readonly string[]).includes(asked) ? asked : tabs[0]
  const { data: inbox } = useQuery(enquiriesQuery({ status: 'open', page: 1, pageSize: 20 }))
  const unread = inbox?.counts.new ?? 0

  return (
    <div>
      <PageBanner
        image={IMG.santoriniStreet}
        chip={main ? 'Main admin: changes go live for every visitor' : 'Messages about the properties you manage'}
        eyebrow="Brand & content"
        title={main ? 'Make the site' : 'Guest messages,'}
        accent={main ? 'look and read like you.' : 'in one inbox.'}
        subtitle={main
          ? 'Colours, logos, the promo banner, the footer, every page and the blog. The public site falls back to the built-in content if this can’t be loaded.'
          : 'Messages sent through the Contact page that name one of your properties.'}
        overlap
      />
      <BannerBar>
        <nav aria-label="Brand and content sections" className="flex gap-1 overflow-x-auto">
          {tabs.map((t) => {
            const { label, icon: Icon } = TABS[t]
            return (
              <Link key={t} to="/dashboard/brand-content" search={{ tab: t }} aria-current={tab === t ? 'page' : undefined}
                className={cn('inline-flex shrink-0 items-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-medium transition',
                  tab === t ? 'bg-primary text-white' : 'text-muted hover:bg-surface-2 hover:text-strong')}>
                <Icon className="size-4" /> {label}
                {t === 'enquiries' && unread > 0 && (
                  <span className={cn('grid min-w-5 place-items-center rounded-full px-1.5 text-[11px] font-bold leading-5', tab === t ? 'bg-white/25 text-white' : 'bg-accent text-white')}>
                    {unread}
                  </span>
                )}
              </Link>
            )
          })}
        </nav>
      </BannerBar>
      <div className="mt-6">
        {tab === 'brand' && <BrandTab />}
        {tab === 'layout' && <LayoutTab />}
        {tab === 'pages' && <PagesTab />}
        {tab === 'blog' && <BlogTab />}
        {tab === 'enquiries' && <EnquiriesTab />}
      </div>
    </div>
  )
}

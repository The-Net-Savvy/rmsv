import type { ReactNode } from 'react'
import { SOCIAL_FIELDS, type HotelContact } from '../../lib/types'
import { cn } from '../../lib/utils'

/** Simple outline marks for the social networks (lucide has no brand icons). They draw in currentColor. */
const ICONS: Record<(typeof SOCIAL_FIELDS)[number][0], ReactNode> = {
  facebookUrl: <path d="M14 8h3V4h-3a4 4 0 0 0-4 4v3H7v4h3v6h4v-6h3l1-4h-4V8.5a.5.5 0 0 1 .5-.5Z" />,
  instagramUrl: <><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.5" cy="6.5" r="0.6" fill="currentColor" /></>,
  xUrl: <path d="M4 4l16 16M20 4 4 20" />,
  tiktokUrl: <path d="M14 3v11.5a3.5 3.5 0 1 1-3.5-3.5M14 3c.5 2.5 2.5 4.5 5 5" />,
  youtubeUrl: <><rect x="2.5" y="5.5" width="19" height="13" rx="4" /><path d="m10 9 5 3-5 3Z" fill="currentColor" /></>,
}

/** The hotel's social pages as round icon links; nothing when it has none. */
export function SocialLinks({ hotel, className }: { hotel: HotelContact | undefined; className?: string }) {
  const links = SOCIAL_FIELDS.filter(([k]) => hotel?.[k])
  if (!links.length) return null
  return (
    <ul className={cn('flex flex-wrap gap-2', className)} aria-label="Social media">
      {links.map(([k, label]) => (
        <li key={k}>
          <a href={hotel![k]!} target="_blank" rel="noreferrer noopener" aria-label={label}
            className="grid size-10 place-items-center rounded-full border border-border text-muted transition hover:border-primary hover:bg-primary hover:text-white">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-[18px]" aria-hidden="true">
              {ICONS[k]}
            </svg>
          </a>
        </li>
      ))}
    </ul>
  )
}

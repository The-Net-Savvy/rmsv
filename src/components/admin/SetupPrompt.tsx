import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight, ClipboardList, Hourglass } from 'lucide-react'
import { hotelsQuery } from '../../lib/content-queries'
import { wordsFor } from '../../lib/property-types'
import type { ContentHotel } from '../../lib/types'
import { ToneBadge } from '../shared'

/**
 * Stage 18.5: new properties still being set up, or waiting for review. Shown on the overview (every such
 * property) and on a hotel's page (just that one). Nothing renders for hotels without a wizard.
 */
export function SetupPrompt({ hotelId }: { hotelId?: string }) {
  const { data: hotels = [] } = useQuery(hotelsQuery())
  const open = hotels.filter((h): h is ContentHotel & { setup: NonNullable<ContentHotel['setup']> } =>
    !!h.setup && !h.isActive && (!hotelId || h.id === hotelId))
  if (open.length === 0) return null
  return (
    <div className="space-y-3">
      {open.map((h) => {
        const waiting = !!h.setup.submittedAt
        return (
          <Link key={h.id} to="/dashboard/hotels/$hotelId/setup" params={{ hotelId: h.id }}
            className="flex items-center gap-4 rounded-3xl border border-primary/30 bg-primary-soft p-4 transition-colors hover:bg-primary-tint">
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-primary text-bg">
              {waiting ? <Hourglass className="size-5" /> : <ClipboardList className="size-5" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-strong">
                {waiting ? `${h.name} is waiting for review` : `Finish setting up ${h.name}`}
              </span>
              <span className="block text-sm text-muted">
                {waiting
                  ? 'Roomsville will approve it before guests can book. You can keep improving it meanwhile.'
                  : `Step ${Math.min(h.setup.step, 6)} of 6: details, ${wordsFor(h.propertyType).rooms}, prices and policies, then submit it for review.`}
              </span>
            </span>
            <ArrowRight className="size-5 shrink-0 text-primary" />
          </Link>
        )
      })}
    </div>
  )
}

export function SetupBadge({ status, submittedAt }: { status?: string; submittedAt: string | null }) {
  if (status === 'active') return <ToneBadge tone="success">Live</ToneBadge>
  if (status === 'suspended') return <ToneBadge tone="danger">Suspended</ToneBadge>
  if (submittedAt) return <ToneBadge tone="info">Waiting for review</ToneBadge>
  return <ToneBadge tone="warning">Setting up</ToneBadge>
}

/** Stage 18.12: marks sample data a new property started with, until the team edits, keeps or removes it. */
export function SampleBadge({ className }: { className?: string }) {
  return <ToneBadge tone="accent" dot={false} className={className}>Sample</ToneBadge>
}

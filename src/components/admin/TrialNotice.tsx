import { Link } from '@tanstack/react-router'
import { Hourglass, Lock, LogOut } from 'lucide-react'
import { useStaffAuth } from '../../lib/auth'
import { GRACE_DAYS } from '../../lib/plans'
import { hrefOn } from '../../lib/tenant'
import type { StaffOrganization } from '../../lib/types'

/**
 * Stage 18.10: the dashboard's side of the free trial. Owners and their staff see how long is left; once every
 * organization they belong to has run out, the dashboard is replaced by a notice (Postgres already refuses them
 * their properties). There is no online billing yet, so "Subscribe" goes to the contact page.
 */
const DAY = 86_400_000
const subscribeHref = () => hrefOn('marketing', '/contact')
const plansHref = () => hrefOn('marketing', '/#pricing')
const fmtDay = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })

function useTrialOrgs() {
  const { user } = useStaffAuth()
  const orgs: StaffOrganization[] = user?.role === 'main_admin' ? [] : user?.organizations ?? []
  return {
    trial: orgs.filter((o) => o.subscription === 'trial' && !o.locked && o.trialEndsAt),
    locked: orgs.filter((o) => o.locked),
    allLocked: orgs.length > 0 && orgs.every((o) => o.locked),
  }
}

export function useTrialLocked() {
  return useTrialOrgs().allLocked
}

export function TrialBanner() {
  const { trial, locked } = useTrialOrgs()
  if (!trial.length && !locked.length) return null
  return (
    <div className="mb-6 space-y-3">
      {locked.map((o) => (
        <div key={o.id} role="status" className="flex flex-col gap-3 rounded-3xl border border-danger/30 bg-danger-soft p-4 sm:flex-row sm:items-center">
          <Lock className="size-5 shrink-0 text-danger" />
          <p className="flex-1 text-sm text-text">
            <span className="font-semibold text-strong">{o.name}: free trial ended.</span> Its booking site is paused. Subscribe to open it again.
          </p>
          <a href={subscribeHref()} className="inline-flex h-10 items-center justify-center rounded-full bg-text px-4 text-sm font-semibold text-surface hover:opacity-90">Subscribe</a>
        </div>
      ))}
      {trial.map((o) => {
        const left = Math.max(0, Date.parse(o.trialEndsAt!) - Date.now())
        const days = Math.ceil(left / DAY)
        return (
          <div key={o.id} role="status" className="flex flex-col gap-3 rounded-3xl border border-warning/30 bg-warning-soft p-4 sm:flex-row sm:items-center">
            <Hourglass className="size-5 shrink-0 text-warning" />
            <p className="flex-1 text-sm text-text">
              <span className="font-semibold text-strong">Free trial: {days <= 1 ? 'less than a day' : `${days} days`} left</span>
              {' '}for {o.name}. Subscribe before {fmtDay(Date.parse(o.trialEndsAt!))} to keep your booking site open.
            </p>
            <div className="flex flex-wrap gap-2">
              {o.role === 'owner' && (
                <Link to="/dashboard/demo" className="inline-flex h-10 items-center justify-center rounded-full border border-border-strong px-4 text-sm font-semibold text-strong hover:bg-hover">Book a demo</Link>
              )}
              <a href={plansHref()} className="inline-flex h-10 items-center justify-center rounded-full border border-border-strong px-4 text-sm font-semibold text-strong hover:bg-hover">See plans</a>
              <a href={subscribeHref()} className="inline-flex h-10 items-center justify-center rounded-full bg-text px-4 text-sm font-semibold text-surface hover:opacity-90">Subscribe</a>
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function TrialEnded({ onSignOut }: { onSignOut: () => void }) {
  const { locked } = useTrialOrgs()
  const first = locked[0]
  const removal = first?.trialEndsAt ? Date.parse(first.trialEndsAt) + GRACE_DAYS * DAY : null
  const names = locked.map((o) => o.name).join(', ')
  return (
    <div className="grid min-h-[60vh] place-items-center py-10 text-center">
      <div className="max-w-lg">
        <div className="mx-auto grid size-16 place-items-center rounded-3xl bg-danger-soft text-danger"><Lock className="size-7" /></div>
        <h1 className="mt-6 text-3xl font-bold tracking-tight text-strong">Your free trial has ended</h1>
        <p className="mt-3 text-muted">
          The booking site for {names} is paused and guests can't book. Subscribe to open it again and get back into your dashboard.
        </p>
        {removal && removal > Date.now() && (
          <p className="mt-3 text-sm text-text">
            If there's no subscription by <span className="font-semibold text-strong">{fmtDay(removal)}</span>, {names} and its details will be removed.
          </p>
        )}
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <a href={subscribeHref()} className="inline-flex h-11 items-center rounded-full bg-primary px-6 font-semibold text-white hover:bg-primary-hover">Subscribe</a>
          <a href={plansHref()} className="inline-flex h-11 items-center rounded-full border border-border-strong px-6 font-semibold text-strong hover:bg-hover">See plans</a>
          <button type="button" onClick={onSignOut} className="inline-flex h-11 items-center gap-2 rounded-full px-4 font-semibold text-muted hover:text-strong">
            <LogOut className="size-4" /> Sign out
          </button>
        </div>
      </div>
    </div>
  )
}

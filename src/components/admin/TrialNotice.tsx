import { Link } from '@tanstack/react-router'
import { AlertTriangle, Hourglass, Lock, LogOut } from 'lucide-react'
import { useStaffAuth } from '../../lib/auth'
import { GRACE_DAYS } from '../../lib/plans'
import { BILLING_GRACE_DAYS } from '../../lib/platform-api'
import { hrefOn } from '../../lib/tenant'
import type { StaffOrganization } from '../../lib/types'

/**
 * Stage 18.10 and billing: the dashboard's side of the free trial and the paid subscription. Owners and their staff see
 * how long is left and when a payment is due; once every organization they belong to is locked (trial over, or paid time
 * over for longer than the grace days), the dashboard is replaced by a notice (Postgres already refuses them their
 * properties). Owners pay on Billing, which stays open while locked; other staff are told to ask an owner.
 */
const DAY = 86_400_000
const plansHref = () => hrefOn('marketing', '/#pricing')
const fmtDay = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
const solid = 'inline-flex h-10 items-center justify-center rounded-full bg-text px-4 text-sm font-semibold text-surface hover:opacity-90'
const outline = 'inline-flex h-10 items-center justify-center rounded-full border border-border-strong px-4 text-sm font-semibold text-strong hover:bg-hover'

function useTrialOrgs() {
  const { user } = useStaffAuth()
  const orgs: StaffOrganization[] = user?.role === 'main_admin' ? [] : user?.organizations ?? []
  const now = Date.now()
  const paidEnd = (o: StaffOrganization) => (o.subscription === 'active' && o.paidUntil ? Date.parse(o.paidUntil) : null)
  return {
    trial: orgs.filter((o) => o.subscription === 'trial' && !o.locked && o.trialEndsAt),
    locked: orgs.filter((o) => o.locked),
    /** Paid time over, still in the grace days. */
    due: orgs.filter((o) => !o.locked && (paidEnd(o) ?? Infinity) <= now),
    /** Paid time ending within a week. */
    ending: orgs.filter((o) => { const end = paidEnd(o); return !o.locked && end !== null && end > now && end - now < 7 * DAY }),
    allLocked: orgs.length > 0 && orgs.every((o) => o.locked),
  }
}

export function useTrialLocked() {
  return useTrialOrgs().allLocked
}

/** Owners pay on Billing; anyone else asks an owner. */
function PayButton({ org, label, className = solid }: { org: StaffOrganization; label: string; className?: string }) {
  if (org.role !== 'owner') return <span className="text-sm font-medium text-muted">Ask an owner to {label.toLowerCase()}</span>
  return <Link to="/dashboard/billing" className={className}>{label}</Link>
}

export function TrialBanner() {
  const { trial, locked, due, ending } = useTrialOrgs()
  if (!trial.length && !locked.length && !due.length && !ending.length) return null
  return (
    <div className="mb-6 space-y-3">
      {locked.map((o) => (
        <div key={o.id} role="status" className="flex flex-col gap-3 rounded-3xl border border-danger/30 bg-danger-soft p-4 sm:flex-row sm:items-center">
          <Lock className="size-5 shrink-0 text-danger" />
          <p className="flex-1 text-sm text-text">
            <span className="font-semibold text-strong">{o.name}: {o.subscription === 'trial' ? 'free trial ended' : 'subscription ran out'}.</span> Its booking site is paused. Pay to open it again.
          </p>
          <PayButton org={o} label="Pay now" />
        </div>
      ))}
      {due.map((o) => {
        const locks = Date.parse(o.paidUntil!) + BILLING_GRACE_DAYS * DAY
        return (
          <div key={o.id} role="status" className="flex flex-col gap-3 rounded-3xl border border-danger/30 bg-danger-soft p-4 sm:flex-row sm:items-center">
            <AlertTriangle className="size-5 shrink-0 text-danger" />
            <p className="flex-1 text-sm text-text">
              <span className="font-semibold text-strong">Payment due for {o.name}.</span> Renew before {fmtDay(locks)} or its booking site will be paused.
            </p>
            <PayButton org={o} label="Renew" />
          </div>
        )
      })}
      {ending.map((o) => (
        <div key={o.id} role="status" className="flex flex-col gap-3 rounded-3xl border border-warning/30 bg-warning-soft p-4 sm:flex-row sm:items-center">
          <Hourglass className="size-5 shrink-0 text-warning" />
          <p className="flex-1 text-sm text-text">
            <span className="font-semibold text-strong">{o.name}'s plan ends on {fmtDay(Date.parse(o.paidUntil!))}.</span> Renew now: the new months start after it.
          </p>
          <PayButton org={o} label="Renew" />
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
              {o.role === 'owner' && <Link to="/dashboard/demo" className={outline}>Book a demo</Link>}
              <a href={plansHref()} className={outline}>See plans</a>
              <PayButton org={o} label="Subscribe" />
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
  const trialOver = first?.subscription === 'trial'
  // Only an unpaid trial is ever removed; a paid organization is kept, paused.
  const removal = trialOver && first?.trialEndsAt ? Date.parse(first.trialEndsAt) + GRACE_DAYS * DAY : null
  const names = locked.map((o) => o.name).join(', ')
  const owner = locked.find((o) => o.role === 'owner')
  return (
    <div className="grid min-h-[60vh] place-items-center py-10 text-center">
      <div className="max-w-lg">
        <div className="mx-auto grid size-16 place-items-center rounded-3xl bg-danger-soft text-danger"><Lock className="size-7" /></div>
        <h1 className="mt-6 text-3xl font-bold tracking-tight text-strong">{trialOver ? 'Your free trial has ended' : 'Your subscription has run out'}</h1>
        <p className="mt-3 text-muted">
          The booking site for {names} is paused and guests can't book. {owner ? 'Pay for a plan to open it again and get back into your dashboard.' : 'Ask an owner of your organization to pay for a plan.'}
        </p>
        {removal && removal > Date.now() && (
          <p className="mt-3 text-sm text-text">
            If there's no subscription by <span className="font-semibold text-strong">{fmtDay(removal)}</span>, {names} and its details will be removed.
          </p>
        )}
        {!trialOver && <p className="mt-3 text-sm text-text">Your bookings and details are kept.</p>}
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          {owner && <Link to="/dashboard/billing" className="inline-flex h-11 items-center rounded-full bg-primary px-6 font-semibold text-white hover:bg-primary-hover">Pay now</Link>}
          <a href={plansHref()} className="inline-flex h-11 items-center rounded-full border border-border-strong px-6 font-semibold text-strong hover:bg-hover">See plans</a>
          <button type="button" onClick={onSignOut} className="inline-flex h-11 items-center gap-2 rounded-full px-4 font-semibold text-muted hover:text-strong">
            <LogOut className="size-4" /> Sign out
          </button>
        </div>
      </div>
    </div>
  )
}

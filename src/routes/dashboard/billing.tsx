/**
 * Billing: an owner's subscription. Shows where it stands (trial, paid until, payment due, paused), lets them pick a
 * plan and 1, 3, 6 or 12 months and pay with Paystack, and lists past payments. Prices come from the server; a
 * payment counts only once Paystack confirms it. Unused trial or paid time is kept, and a locked owner can pay here.
 */
import { useState } from 'react'
import { queryOptions, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Check, CreditCard, Info, Lock, Receipt, ShieldCheck } from 'lucide-react'
import { Button, Card, Modal } from '../../components/ui'
import { ToneBadge, type StatusTone } from '../../components/shared'
import { BILLING_MONTHS, billingApi, planProblem, type PaymentOutcome } from '../../lib/billing-api'
import { staffAuth, useStaffAuth } from '../../lib/auth'
import { ApiRequestError } from '../../lib/http'
import { openPaystack } from '../../lib/paystack'
import { PLAN_LIMITS, PLAN_NAME, planHas, plansFor } from '../../lib/plans'
import { toast } from '../../lib/toast'
import type { BillingOrganization, PaidPlan, SubscriptionPaymentStart } from '../../lib/types'
import { cn, money, moneyExact } from '../../lib/utils'

export const billingQuery = () => queryOptions({ queryKey: ['billing'], queryFn: () => billingApi.overview() })

const DAY = 86_400_000
const day = (iso: string | number) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
const planName = (p: BillingOrganization['plan']) => (p ? PLAN_NAME[p] : 'No plan')
const addMonths = (ms: number, months: number) => { const d = new Date(ms); d.setUTCMonth(d.getUTCMonth() + months); return d.getTime() }

/** Where the organization stands, in one badge and one sentence. */
function standing(o: BillingOrganization): { tone: StatusTone; badge: string; text: string } {
  const now = Date.now()
  if (o.locked) {
    return { tone: 'danger', badge: 'Paused', text: o.subscription === 'trial'
      ? 'Your free trial has ended, so your booking site is paused. Pay for a plan to open it again straight away.'
      : 'Your subscription ran out, so your booking site is paused. Renew to open it again straight away.' }
  }
  if (o.subscription === 'trial') {
    const left = Math.max(1, Math.ceil((Date.parse(o.trialEndsAt!) - now) / DAY))
    return { tone: 'warning', badge: `Free trial · ${left} day${left === 1 ? '' : 's'} left`,
      text: `Your trial ends on ${day(o.trialEndsAt!)}. Pay now and your paid time starts when the trial ends, so you lose no free days.` }
  }
  if (!o.paidUntil) return { tone: 'success', badge: `${planName(o.plan)} · active`, text: 'Your subscription is active with no end date.' }
  const until = Date.parse(o.paidUntil)
  if (until <= now) {
    return { tone: 'danger', badge: 'Payment due', text: `Your ${planName(o.plan)} plan ran out on ${day(until)}. Everything keeps working until ${day(o.graceEndsAt!)}; renew before then or your booking site will be paused.` }
  }
  const soon = until - now < 7 * DAY
  return { tone: soon ? 'warning' : 'success', badge: `${planName(o.plan)} · paid until ${day(until)}`,
    text: soon ? `Your plan ends on ${day(until)}. Renew now: the new months are added after it.` : `Your plan is paid until ${day(until)}. Paying again adds months after that.` }
}

/** The end date a payment would give: the same rule as confirm_subscription_payment, for display only. */
function estimateEnd(o: BillingOrganization, plan: PaidPlan, months: number): number {
  const now = Date.now()
  const prices = o.prices ?? {}
  const until = o.paidUntil ? Date.parse(o.paidUntil) : null
  let start = now
  if (o.subscription === 'active' && until && until > now) {
    const oldPrice = o.plan && o.plan !== 'enterprise' ? prices[o.plan] : undefined
    start = o.plan === plan ? until : now + (oldPrice && prices[plan] ? (until - now) * (oldPrice / prices[plan]!) : 0)
  } else if (o.subscription === 'trial' && o.trialEndsAt && Date.parse(o.trialEndsAt) > now) {
    start = Date.parse(o.trialEndsAt)
  }
  return addMonths(start, months)
}

export function BillingPage() {
  const { user } = useStaffAuth()
  const { data } = useSuspenseQuery(billingQuery())
  const isOwner = (user?.organizations ?? []).some((o) => o.role === 'owner')

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header>
        <p className="text-sm font-semibold text-primary">Billing</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-strong">Your subscription</h1>
        <p className="mt-2 text-muted">Pick a plan and how many months to pay for. Paying keeps your booking site open; you'll get an email receipt.</p>
      </header>
      {data.organizations.length === 0 ? (
        <Card className="p-6 text-sm text-muted">
          {isOwner || user?.role === 'main_admin' ? 'There is nothing to pay for here.' : 'Only an owner of your organization manages its subscription. Ask them to renew it.'}
        </Card>
      ) : data.organizations.map((o) => <OrganizationBilling key={o.id} org={o} several={data.organizations.length > 1} online={data.onlinePayment} />)}
    </div>
  )
}

function OrganizationBilling({ org, several, online }: { org: BillingOrganization; several: boolean; online: 'paystack' | 'simulated' | null }) {
  const qc = useQueryClient()
  const family = plansFor(org.plans === 'shortlet' ? 'shortlet' : 'hotel').filter((p) => p.id !== 'enterprise')
  const fits = family.filter((p) => !planProblem(p.id as PaidPlan, org))
  // Their plan if it still fits; else the popular one if it does, or the smallest that does.
  const [plan, setPlan] = useState<PaidPlan>(() => (fits.find((p) => p.id === org.plan) ?? (org.plans === 'shortlet' ? fits.find((p) => p.popular) : undefined) ?? fits[0] ?? family.at(-1)!).id as PaidPlan)
  const [months, setMonths] = useState<number>(1)
  const [paying, setPaying] = useState(false)
  const [simulated, setSimulated] = useState<SubscriptionPaymentStart | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const s = standing(org)
  const price = org.prices?.[plan]
  const closesSite = !planHas(plan, 'website')
  const canPayOnline = !planProblem(plan, org) && !!org.prices && !!online && org.plan !== 'enterprise'

  async function settle(start: SubscriptionPaymentStart, outcome?: PaymentOutcome) {
    try {
      let r = await billingApi.verify(start.reference, outcome)
      // A bank transfer can take a moment to land: ask again a few times before saying so.
      for (let i = 0; r.status === 'pending' && outcome !== 'closed' && i < 4; i++) {
        await new Promise((res) => setTimeout(res, 3000))
        r = await billingApi.verify(start.reference)
      }
      if (r.status === 'paid') {
        toast.success('Payment received: thank you', { description: `${planName(start.plan)} plan, paid until ${day(r.payment?.periodEnd ?? Date.now())}. A receipt is on its way.` })
        await staffAuth.reload() // the dashboard unlocks with the new paid time
      } else if (outcome === 'closed') {
        toast.info('Payment window closed: nothing was charged')
      } else {
        toast.info("We're waiting for Paystack to confirm your payment", { description: 'This page updates once it does; you can leave it open or come back later.' })
      }
    } catch (err) {
      setProblem(err instanceof ApiRequestError || err instanceof Error ? err.message : 'We could not confirm the payment')
    } finally {
      setPaying(false)
      void qc.invalidateQueries({ queryKey: ['billing'] })
    }
  }

  async function pay() {
    setProblem(null)
    setPaying(true)
    try {
      const start = await billingApi.start(org.id, plan, months)
      if (start.provider === 'simulated') return setSimulated(start) // the window below reports what the owner chose
      await settle(start, await openPaystack(start.accessCode ?? ''))
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not start the payment')
      setPaying(false)
    }
  }

  return (
    <section className="space-y-4" aria-label={org.name}>
      {several && <h2 className="text-lg font-semibold text-strong">{org.name}</h2>}
      <Card className={cn('flex flex-col gap-4 p-5 sm:flex-row sm:items-center', org.locked && 'border-danger/40')}>
        <div className={cn('grid size-12 shrink-0 place-items-center rounded-2xl', org.locked ? 'bg-danger-soft text-danger' : 'bg-primary-soft text-primary')}>
          {org.locked ? <Lock className="size-6" /> : <ShieldCheck className="size-6" />}
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <ToneBadge tone={s.tone}>{s.badge}</ToneBadge>
          <p className="text-sm text-text">{s.text}</p>
          <p className="text-xs text-subtle">{org.properties} propert{org.properties === 1 ? 'y' : 'ies'}{org.plans === 'shortlet' && <> · {org.units ?? 0} unit{org.units === 1 ? '' : 's'} · {org.team ?? 0} team member{org.team === 1 ? '' : 's'}</>} in {org.name}</p>
        </div>
      </Card>

      {org.plan === 'enterprise' ? (
        <Card className="p-6 text-sm text-muted">You're on Enterprise, agreed with us directly. <Link to="/dashboard/demo" className="font-semibold text-primary hover:underline">Talk to us</Link> about changes.</Card>
      ) : !org.prices ? (
        <Card className="space-y-2 p-6">
          <p className="font-semibold text-strong">Online payment isn't available{org.currency ? ` in ${org.currency}` : ''} yet</p>
          <p className="text-sm text-muted">We take online payments in naira for now. Book a call and we'll set up your subscription with you.</p>
          <Link to="/dashboard/demo" className="inline-flex h-10 items-center rounded-full bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-hover">Talk to us</Link>
        </Card>
      ) : (
        <Card className="space-y-5 p-5 sm:p-6">
          <div>
            <h3 className="font-semibold text-strong">Choose your plan</h3>
            <div role="radiogroup" aria-label="Plan" className={cn('mt-3 grid gap-3', family.length > 2 ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3')}>
              {family.map((info) => {
                const id = info.id as PaidPlan
                const limit = PLAN_LIMITS[id]
                const tooSmall = planProblem(id, org)
                const on = plan === id
                return (
                  <button key={id} type="button" role="radio" aria-checked={on} disabled={!!tooSmall} onClick={() => setPlan(id)}
                    className={cn('flex flex-col rounded-2xl border p-4 text-left transition disabled:cursor-not-allowed disabled:opacity-50',
                      on ? 'border-primary bg-primary-tint ring-2 ring-primary/30' : 'border-border hover:border-border-strong')}>
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-strong">{info.name}</span>
                      {on && <Check className="size-4 text-primary" />}
                    </span>
                    <span className="mt-1 text-xl font-bold text-strong">{money(org.prices?.[id] ?? 0, org.currency ?? 'NGN')}<span className="text-sm font-medium text-muted"> / month</span></span>
                    <span className="mt-1 text-xs text-muted">{[limit.properties === 1 ? '1 property' : `Up to ${limit.properties} properties`, limit.units && (limit.units === 1 ? '1 unit' : `${limit.units} units`),
                      limit.team === 0 ? 'just you' : limit.team && `${limit.team} team members`].filter(Boolean).join(', ')} · {info.kind}</span>
                    {org.plan === id && org.subscription === 'active' && <span className="mt-2 text-xs font-semibold text-success">Your plan</span>}
                    {tooSmall && <span className="mt-2 text-xs font-medium text-warning">{tooSmall}</span>}
                  </button>
                )
              })}
              <div className="flex flex-col rounded-2xl border border-dashed border-border p-4">
                <span className="font-semibold text-strong">Enterprise</span>
                <span className="mt-1 text-sm text-muted">{org.plans === 'shortlet' ? 'For larger portfolios, at a price we agree.' : 'A booking engine and site built for your group, at a price we agree.'}</span>
                <Link to="/dashboard/demo" className="mt-auto pt-3 text-sm font-semibold text-primary hover:underline">Talk to us</Link>
              </div>
            </div>
          </div>

          <div>
            <h3 className="font-semibold text-strong">How long to pay for</h3>
            <div role="radiogroup" aria-label="Months" className="mt-3 flex flex-wrap gap-2">
              {BILLING_MONTHS.map((m) => (
                <button key={m} type="button" role="radio" aria-checked={months === m} onClick={() => setMonths(m)}
                  className={cn('rounded-full border px-4 py-2 text-sm font-semibold transition',
                    months === m ? 'border-primary bg-primary text-white' : 'border-border text-text hover:bg-surface-2')}>
                  {m === 12 ? '12 months' : `${m} month${m === 1 ? '' : 's'}`}
                </button>
              ))}
            </div>
          </div>

          {closesSite && (
            <p className="flex items-start gap-2 rounded-2xl bg-warning-soft px-4 py-3 text-sm text-warning">
              <Info className="mt-0.5 size-4 shrink-0" />
              <span>Basic has no website of its own, calendar sync or analytics. Once you pay, your own address stops being a website and takes guests to your page on the Roomsville marketplace instead. Bookings carry on as before.</span>
            </p>
          )}
          {price !== undefined && (
            <div className="flex flex-col gap-4 rounded-2xl bg-surface-2 p-4 sm:flex-row sm:items-center">
              <dl className="flex-1 space-y-1 text-sm">
                <div className="flex justify-between gap-3"><dt className="text-muted">{planName(plan)} × {months} month{months === 1 ? '' : 's'}</dt><dd className="font-medium text-text">{moneyExact(price * months, org.currency ?? 'NGN')}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-muted">Paid until</dt><dd className="font-medium text-text">{day(estimateEnd(org, plan, months))}</dd></div>
                {org.subscription === 'active' && org.plan !== plan && org.paidUntil && Date.parse(org.paidUntil) > Date.now() && (
                  <p className="text-xs text-subtle">Time left on your {planName(org.plan)} plan is converted at the two prices and kept.</p>
                )}
              </dl>
              <Button size="lg" className="shrink-0" loading={paying} disabled={!canPayOnline} onClick={() => void pay()}>
                <CreditCard className="size-4" /> Pay {money(price * months, org.currency ?? 'NGN')}
              </Button>
            </div>
          )}
          {!online && <p className="text-sm text-warning">Online payment isn't set up on this server yet. Book a call and we'll subscribe you.</p>}
          {online === 'paystack' && <p className="text-xs text-subtle">Paid securely with Paystack: card, bank transfer or USSD. We never see your card details.</p>}
          {online === 'simulated' && <p className="text-xs text-subtle">Test mode: a simulated payment window, no real card is charged.</p>}
          {problem && <p role="alert" className="text-sm font-medium text-danger">{problem}</p>}
        </Card>
      )}

      {org.payments.length > 0 && (
        <Card className="overflow-hidden p-0">
          <h3 className="flex items-center gap-2 border-b border-border px-5 py-3 font-semibold text-strong"><Receipt className="size-4 text-primary" /> Payments</h3>
          <ul className="divide-y divide-border">
            {org.payments.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                <div>
                  <p className="font-medium text-strong">{planName(p.plan)} · {p.months} month{p.months === 1 ? '' : 's'}</p>
                  <p className="text-xs text-subtle">{day(p.paidAt ?? p.createdAt)} · <span className="font-mono">{p.reference}</span>{p.status === 'paid' && p.periodEnd ? ` · until ${day(p.periodEnd)}` : ''}</p>
                  {p.status === 'failed' && p.failureReason && <p className="text-xs text-danger">{p.failureReason}</p>}
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-semibold text-strong">{moneyExact(p.amount, p.currency)}</span>
                  <ToneBadge tone={p.status === 'paid' ? 'success' : 'danger'}>{p.status === 'paid' ? 'Paid' : 'Not paid'}</ToneBadge>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <SimulatedWindow payment={simulated} onDone={(outcome) => { const p = simulated; setSimulated(null); if (p) void settle(p, outcome) }} />
    </section>
  )
}

/** Demo mode and local development without a Paystack key: a stand-in for Paystack's window. */
function SimulatedWindow({ payment, onDone }: { payment: SubscriptionPaymentStart | null; onDone: (outcome: PaymentOutcome) => void }) {
  return (
    <Modal open={!!payment} onClose={() => onDone('closed')} title="Paystack · test payment">
      {payment && (
        <div className="space-y-4 text-sm">
          <p className="rounded-2xl bg-warning-soft px-4 py-3 text-warning">Simulated: no real card is charged. Pick how the payment should end.</p>
          <dl className="space-y-1.5">
            <div className="flex justify-between gap-3"><dt className="text-muted">Amount</dt><dd className="text-lg font-bold text-strong">{moneyExact(payment.amount, payment.currency)}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">For</dt><dd className="text-text">{planName(payment.plan)}, {payment.months} month{payment.months === 1 ? '' : 's'}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Reference</dt><dd className="font-mono text-text">{payment.reference}</dd></div>
          </dl>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => onDone('closed')}>Close window</Button>
            <Button type="button" variant="outline" onClick={() => onDone('failed')}>Decline card</Button>
            <Button type="button" variant="success" onClick={() => onDone('success')}>Pay {moneyExact(payment.amount, payment.currency)}</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}

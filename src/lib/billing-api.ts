/**
 * Subscription billing: owners pay for their plan (Starter or Group; Basic, Business or Scale for shortlets) for 1, 3, 6 or 12 months at a time.
 *
 * With Supabase: GET /admin/billing, POST /admin/billing/:orgId/payments, POST /admin/billing/payments/:reference/verify
 * (billing_overview, start_subscription_payment, confirm_subscription_payment). Prices come from Postgres (plan_prices) and
 * a payment counts only once Paystack confirms it. Demo mode mirrors the rules in localStorage with a simulated window.
 */
import { latency, localDb, staffToken } from './api'
import { demoTeamSize } from './demo-admin'
import { staffAuth } from './auth'
import { demoCatalog } from './content-api'
import { demoNotifyStaffEmail } from './demo-notifications'
import { logDemoEmail } from './hold'
import { ApiRequestError, fetchAPI } from './http'
import { BILLING_GRACE_DAYS, orgLocked, readDemoOrganizations, saveDemoOrganization, type DemoOrganization } from './platform-api'
import { COUNTRIES, isShortletPlan, PLAN_LIMITS, PLAN_NAME, TRIAL_DAYS } from './plans'
import { DEMO_HOST, isSupabaseConfigured } from './supabase'
import type { BillingOrganization, BillingOverview, PaidPlan, SubscriptionPayment, SubscriptionPaymentStart } from './types'
import { uid } from './utils'

export type PaymentOutcome = 'success' | 'failed' | 'closed'
export const BILLING_MONTHS = [1, 3, 6, 12] as const

/** Why this organization can't move to this plan, or null: the checks start_subscription_payment makes, in the same order. */
export function planProblem(plan: PaidPlan, o: Pick<BillingOrganization, 'properties' | 'units' | 'team' | 'plans'>): string | null {
  const limit = PLAN_LIMITS[plan]
  const over = (what: string, has: number, most: number, many = `${what}s`) =>
    `The ${PLAN_NAME[plan]} plan covers ${most} ${most === 1 ? what : many}, and you have ${has}`
  if (isShortletPlan(plan) && o.plans !== 'shortlet') return `The ${PLAN_NAME[plan]} plan is for shortlets only`
  if (o.properties > limit.properties) return over('property', o.properties, limit.properties, 'properties')
  if (limit.units !== undefined && (o.units ?? 0) > limit.units) return over('unit', o.units!, limit.units)
  if (limit.team !== undefined && (o.team ?? 0) > limit.team) return limit.team === 0 ? 'The Basic plan is for you alone: remove your team members first' : over('team member', o.team!, limit.team)
  return null
}

export interface BillingApi {
  overview(): Promise<BillingOverview>
  /** 409 over the plan's property limit (RVG01) or in a currency with no online price (RVG02). */
  start(organizationId: string, plan: PaidPlan, months: number): Promise<SubscriptionPaymentStart>
  /** After the payment window: 200 paid, 202 still pending, 402 declined. `outcome` counts only for simulated payments. */
  verify(reference: string, outcome?: PaymentOutcome): Promise<{ status: 'paid' | 'pending'; payment?: SubscriptionPayment }>
}

/* ---------------------------------------------------------------- demo mode */

const PAYMENTS_KEY = 'roomsville:demo-subscription-payments'
/** Demo prices: naira, as live. */
const DEMO_PRICES = COUNTRIES.find((c) => c.code === 'NG')!.prices as Record<PaidPlan, number>
const DAY = 86_400_000
const readPayments = (): SubscriptionPayment[] => { try { return JSON.parse(localStorage.getItem(PAYMENTS_KEY) ?? '[]') as SubscriptionPayment[] } catch { return [] } }
const writePayments = (rows: SubscriptionPayment[]) => { try { localStorage.setItem(PAYMENTS_KEY, JSON.stringify(rows)) } catch { /* ignore */ } }
export const resetDemoBilling = () => { try { localStorage.removeItem(PAYMENTS_KEY) } catch { /* ignore */ } }

const addMonths = (ms: number, months: number) => { const d = new Date(ms); d.setUTCMonth(d.getUTCMonth() + months); return d.getTime() }

/** The organizations this demo session pays for. The demo manager gets the ones signed up here, or a sample hotel group. */
function myDemoOrgs(): DemoOrganization[] {
  const user = staffAuth.user
  if (!user) throw new ApiRequestError(401, 'Your session has ended. Sign in again.')
  const owned = new Set((user.organizations ?? []).filter((o) => o.role === 'owner').map((o) => o.id))
  let orgs = readDemoOrganizations().filter((o) => owned.has(o.id) || (user.role === 'main_admin' && o.ownerEmail && o.id !== DEMO_HOST.organization.id))
  if (!orgs.length && user.role === 'main_admin') {
    const sample: DemoOrganization = {
      id: `org-${uid()}`, name: 'Sample Hotel Group', ownerName: user.name, ownerEmail: user.email, createdAt: new Date().toISOString(),
      subscription: 'trial', trialEndsAt: new Date(Date.now() + TRIAL_DAYS * DAY).toISOString(),
    }
    saveDemoOrganization(sample)
    orgs = [sample]
  }
  return orgs
}

function demoBillingOrg(o: DemoOrganization): BillingOrganization {
  const mine = demoCatalog().hotels.filter((h) => h.organizationId === o.id)
  const properties = Math.max(1, mine.length)
  const places = new Set(mine.flatMap((h) => h.locations))
  const subscription = o.subscription ?? 'active'
  return {
    id: o.id, name: o.name, subscription, plan: o.plan ?? null, trialEndsAt: o.trialEndsAt ?? null, paidUntil: o.paidUntil ?? null,
    subscribedAt: o.subscribedAt ?? null,
    graceEndsAt: subscription === 'active' && o.paidUntil ? new Date(Date.parse(o.paidUntil) + BILLING_GRACE_DAYS * DAY).toISOString() : null,
    locked: orgLocked(o), currency: 'NGN', properties, units: localDb.load().rooms.filter((r) => places.has(r.location) && r.isActive !== false).length,
    team: Math.max(0, demoTeamSize(o.id)), plans: mine.length > 0 && mine.every((h) => h.propertyType === 'shortlet') ? 'shortlet' : 'hotel', prices: { ...DEMO_PRICES },
    payments: readPayments().filter((p) => p.organizationId === o.id && p.status !== 'pending').sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  }
}

const demoBilling: BillingApi = {
  async overview() {
    return latency({ organizations: myDemoOrgs().map(demoBillingOrg), onlinePayment: 'simulated' as const })
  },
  async start(organizationId, plan, months) {
    const org = myDemoOrgs().find((o) => o.id === organizationId)
    if (!org) throw new ApiRequestError(403, "Only the organization's owners pay for its subscription")
    if (!BILLING_MONTHS.includes(months as 1)) throw new ApiRequestError(400, 'Pay for 1, 3, 6 or 12 months')
    const view = demoBillingOrg(org)
    const problem = planProblem(plan, view)
    if (problem) throw new ApiRequestError(409, problem)
    const monthly = DEMO_PRICES[plan]
    const payment: SubscriptionPayment = {
      id: uid(), reference: `RVS-${uid().replace(/[^0-9a-f]/gi, '').toUpperCase().padEnd(20, '0').slice(0, 20)}`, organizationId, organizationName: org.name,
      plan, months, currency: 'NGN', monthlyAmount: monthly, amount: monthly * months, status: 'pending', provider: 'simulated', failureReason: null,
      payerEmail: staffAuth.user?.email ?? '', periodStart: null, periodEnd: null, createdAt: new Date().toISOString(), paidAt: null,
    }
    writePayments([payment, ...readPayments()])
    return latency({ reference: payment.reference, amount: payment.amount, currency: 'NGN', email: payment.payerEmail, provider: 'simulated' as const,
      accessCode: null, plan, months })
  },
  async verify(reference, outcome) {
    const all = readPayments()
    const p = all.find((x) => x.reference === reference)
    if (!p) throw new ApiRequestError(404, 'Subscription payment not found')
    if (p.status === 'paid') return latency({ status: 'paid' as const, payment: p })
    if (outcome === 'failed') {
      writePayments(all.map((x) => (x.id === p.id ? { ...x, status: 'failed' as const, failureReason: 'Declined (simulated)' } : x)))
      throw new ApiRequestError(402, 'The card was declined (simulated). Nothing was charged: try again.')
    }
    if (outcome !== 'success') return latency({ status: 'pending' as const })
    const org = readDemoOrganizations().find((o) => o.id === p.organizationId)
    if (!org) throw new ApiRequestError(404, 'Organization not found')
    // Same as confirm_subscription_payment: keep unused trial or paid time; a plan switch converts what is left.
    const now = Date.now()
    const paidUntil = org.paidUntil ? Date.parse(org.paidUntil) : null
    let start = now
    if ((org.subscription ?? 'active') === 'active' && paidUntil && paidUntil > now) {
      start = org.plan === p.plan ? paidUntil
        : now + (paidUntil - now) * ((org.plan && org.plan !== 'enterprise' ? DEMO_PRICES[org.plan] : 0) / p.monthlyAmount)
    } else if (org.subscription === 'trial' && org.trialEndsAt && Date.parse(org.trialEndsAt) > now) {
      start = Date.parse(org.trialEndsAt)
    }
    const end = new Date(addMonths(start, p.months)).toISOString()
    const paid: SubscriptionPayment = { ...p, status: 'paid', paidAt: new Date().toISOString(), periodStart: new Date(start).toISOString(), periodEnd: end }
    writePayments(all.map((x) => (x.id === p.id ? paid : x)))
    saveDemoOrganization({ ...org, subscription: 'active', plan: p.plan, paidUntil: end, subscribedAt: org.subscribedAt ?? new Date().toISOString() })
    staffAuth.demoChange((u) => ({ ...u, organizations: u.organizations?.map((o) => (o.id === org.id ? { ...o, subscription: 'active' as const, plan: p.plan, paidUntil: end, locked: false } : o)) }))
    const until = new Date(end).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
    const planName = PLAN_NAME[p.plan]
    logDemoEmail(p.payerEmail, `Receipt: Roomsville ${planName} plan for ${org.name}`, [
      'Hello,', `Thank you: we've received your payment, and ${org.name} is on the ${planName} plan until ${until}.`,
      `Paid: NGN ${p.amount.toLocaleString('en-US')} · Reference: ${p.reference}`,
    ])
    demoNotifyStaffEmail(p.payerEmail, {
      kind: 'subscription_active', hotelId: null, bookingReference: null, title: 'Payment received: subscription active',
      body: `${planName} plan, paid until ${until}`, link: '/dashboard/billing', source: 'db:subscription_payments.paid', dedupeKey: `subscription_paid:${p.reference}`,
    })
    return latency({ status: 'paid' as const, payment: paid })
  },
}

/* ---------------------------------------------------------------- Supabase */

const supabaseBilling: BillingApi = {
  overview: async () => fetchAPI<BillingOverview>('/admin/billing', { token: await staffToken() }),
  start: async (organizationId, plan, months) => fetchAPI<SubscriptionPaymentStart>(`/admin/billing/${organizationId}/payments`, {
    method: 'POST', token: await staffToken(), body: { plan, months },
  }),
  verify: async (reference, outcome) => fetchAPI<{ status: 'paid' | 'pending'; payment?: SubscriptionPayment }>(`/admin/billing/payments/${reference}/verify`, {
    method: 'POST', token: await staffToken(), body: outcome ? { outcome } : {},
  }),
}

export const billingApi: BillingApi = isSupabaseConfigured ? supabaseBilling : demoBilling

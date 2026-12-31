/**
 * Roomsville plans and prices, by country (marketing page and Billing). Hotels, guest houses and hostels take Starter or
 * Group; shortlets take Basic, Business or Scale; Enterprise is agreed with either. Prices are monthly, in the country's own
 * currency. Nigeria's prices are the approved ones; every other country's hotel prices are
 * PLACEHOLDERS until real prices are set, and their shortlet prices are given on request.
 * Sign-up starts a free trial; owners then pay on Billing (/dashboard/billing). What is charged comes from Postgres
 * (plan_prices, naira only for now); these figures are for the marketing page and must match it.
 */
import type { PaidPlan, PlanName, Subscription } from './types'

export const TRIAL_DAYS = 7
/** Days after the trial ends, while locked, before an unsubscribed property is removed. */
export const GRACE_DAYS = 7

export type PlanId = PlanName
export type PlanFamily = 'hotel' | 'shortlet'
export type PlanFeature = 'website' | 'calendar_sync' | 'analytics' | 'custom_domain'

/** What each plan covers (app.plan_property_limit, plan_unit_limit, plan_team_limit). No figure = no limit. Team is besides the owner. */
export const PLAN_LIMITS: Record<PaidPlan, { properties: number; units?: number; team?: number }> = {
  starter: { properties: 1 }, group: { properties: 5 },
  basic: { properties: 1, units: 1, team: 0 }, business: { properties: 5, units: 20, team: 3 }, scale: { properties: 15, units: 75, team: 10 },
}
export const PLAN_NAME: Record<PlanId, string> = { starter: 'Starter', group: 'Group', basic: 'Basic', business: 'Business', scale: 'Scale', enterprise: 'Enterprise' }
export const isShortletPlan = (p: PlanId | null | undefined) => p === 'basic' || p === 'business' || p === 'scale'
/** Mirrors app.plan_has: Basic is a marketplace listing only; an own domain needs Scale or Enterprise. */
export const planHas = (plan: PlanId | null | undefined, feature: PlanFeature) =>
  plan === 'basic' ? false : feature === 'custom_domain' ? !plan || plan === 'scale' || plan === 'enterprise' : true
/** Mirrors app.hotel_has: a free trial has everything except an own domain. */
export const orgHas = (o: { subscription?: Subscription; plan?: PlanId | null }, feature: PlanFeature) =>
  (o.subscription === 'trial' ? feature !== 'custom_domain' : planHas(o.plan, feature))

export interface CountryPricing {
  code: string
  name: string
  currency: string
  /** Monthly price per plan. Enterprise is always negotiated; a plan with no price here is "talk to us". */
  prices: Partial<Record<PaidPlan, number>>
  placeholder?: boolean
}

export const COUNTRIES: CountryPricing[] = [
  { code: 'NG', name: 'Nigeria', currency: 'NGN', prices: { starter: 25_000, group: 50_000, basic: 7_000, business: 18_000, scale: 30_000 } },
  { code: 'GH', name: 'Ghana', currency: 'GHS', prices: { starter: 250, group: 500 }, placeholder: true },
  { code: 'KE', name: 'Kenya', currency: 'KES', prices: { starter: 2_500, group: 5_000 }, placeholder: true },
  { code: 'ZA', name: 'South Africa', currency: 'ZAR', prices: { starter: 450, group: 900 }, placeholder: true },
  { code: 'GB', name: 'United Kingdom', currency: 'GBP', prices: { starter: 15, group: 30 }, placeholder: true },
  { code: 'US', name: 'United States', currency: 'USD', prices: { starter: 19, group: 39 }, placeholder: true },
  { code: 'XX', name: 'Other countries', currency: 'USD', prices: { starter: 19, group: 39 }, placeholder: true },
]

export interface Plan {
  id: PlanId
  name: string
  /** What kind of plan it is, in the owner's words. */
  kind: string
  forWho: string
  points: string[]
  popular?: boolean
}

export const HOTEL_PLANS: Plan[] = [
  {
    id: 'starter',
    name: 'Starter',
    kind: 'Booking widget',
    forWho: "For hotels with no website, or a page where guests can't book except through other booking sites.",
    points: [
      'A booking widget for the website or page you already have',
      'No website? Use your own address, like hotellife.roomsville.com',
      'Free advertising on Roomsville, with no extra charges per booking',
      '1 property',
      'Front desk, rooms, prices and bookings in one dashboard',
      'Owner, manager and front desk logins',
    ],
  },
  {
    id: 'group',
    name: 'Group',
    kind: 'Hybrid: your own website',
    forWho: "No website yet? We build one for your hotel, with the booking widget built in.",
    popular: true,
    points: [
      'A website made for your hotel, with booking built in',
      "The site is yours: you're not just renting the app",
      'Free advertising on Roomsville',
      'Up to 5 properties, each with its own address',
      'Earnings, bookings and reviews by branch',
      'Everything in Starter',
    ],
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    kind: 'Custom development',
    forWho: 'A booking engine and website built around your hotel group, at a price we agree together.',
    points: [
      'A dashboard customised for your hotel',
      'Dedicated hosting',
      'Advertising on Roomsville',
      'You own the site and the entire booking engine',
      'Stop the maintenance and monitoring fee any time and keep the project',
      'As many properties as you run',
    ],
  },
]

const enterprise = HOTEL_PLANS.find((p) => p.id === 'enterprise')!
export const SHORTLET_PLANS: Plan[] = [
  {
    id: 'basic',
    name: 'Basic',
    kind: 'Marketplace listing',
    forWho: 'For a host with one apartment or home to let.',
    points: [
      'Your shortlet listed on the Roomsville marketplace',
      '1 property with 1 unit',
      'Bookings, guests and prices in one dashboard',
      'No website of your own',
      'One login, for you',
    ],
  },
  {
    id: 'business',
    name: 'Business',
    kind: 'Your own booking site',
    forWho: 'For managers with a growing portfolio.',
    popular: true,
    points: [
      'Your own address, like lekkistays.roomsville.com',
      'Calendar sync (iCal) with Airbnb, Booking.com and others',
      'Analytics: earnings, occupancy and how each unit does',
      'Up to 5 properties and 20 units',
      'Up to 3 team members',
      'Everything in Basic',
    ],
  },
  {
    id: 'scale',
    name: 'Scale',
    kind: 'Your own domain',
    forWho: 'For companies running shortlets across a city or more.',
    points: [
      'Your own domain, like lekkistays.com',
      'Up to 15 properties and 75 units',
      'Up to 10 team members',
      'Everything in Business',
    ],
  },
  {
    ...enterprise,
    forWho: 'For larger portfolios, at a price we agree together.',
    points: ['More than 15 properties or 75 units', 'As many team members as you need', 'A dashboard customised for your business', 'Dedicated hosting', 'Everything in Scale'],
  },
]
export const plansFor = (family: PlanFamily) => (family === 'shortlet' ? SHORTLET_PLANS : HOTEL_PLANS)

/** A first guess at the visitor's country from their time zone (no location lookup); Nigeria otherwise. */
export function guessCountry(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const byZone: Record<string, string> = {
      'Africa/Lagos': 'NG', 'Africa/Accra': 'GH', 'Africa/Nairobi': 'KE', 'Africa/Johannesburg': 'ZA',
      'Europe/London': 'GB',
    }
    if (byZone[tz]) return byZone[tz]
    if (tz.startsWith('America/')) return 'US'
  } catch { /* ignore */ }
  return 'NG'
}

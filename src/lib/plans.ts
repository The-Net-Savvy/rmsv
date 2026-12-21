/**
 * Roomsville plans and prices for hotels, by country (marketing page). Prices are monthly, in the country's own
 * currency. Nigeria's prices are the approved ones; every other country's are PLACEHOLDERS until real prices are set.
 * Sign-up starts a free trial; owners then pay on Billing (/dashboard/billing). What is charged comes from Postgres
 * (plan_prices, naira only for now); these figures are for the marketing page and must match it.
 */

export const TRIAL_DAYS = 7
/** Days after the trial ends, while locked, before an unsubscribed property is removed. */
export const GRACE_DAYS = 7

export type PlanId = 'starter' | 'group' | 'enterprise'

export interface CountryPricing {
  code: string
  name: string
  currency: string
  /** Monthly price per plan. Enterprise is always negotiated. */
  prices: Record<Exclude<PlanId, 'enterprise'>, number>
  placeholder?: boolean
}

export const COUNTRIES: CountryPricing[] = [
  { code: 'NG', name: 'Nigeria', currency: 'NGN', prices: { starter: 25_000, group: 50_000 } },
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

export const PLANS: Plan[] = [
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

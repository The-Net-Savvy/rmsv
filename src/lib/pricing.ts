/**
 * Pricing rules, the client's copy. The source of truth is Postgres (`app.price_parts`,
 * `app.service_line_total`, `quote_stay` and the booking triggers in
 * supabase/migrations/20261205120000_pricing.sql); this file must give the same answer to the cent.
 * `npm run pricing:test` checks both against supabase/tests/pricing-examples.json, and
 * `npm run api:test` compares this function with the server's /quote.
 *
 * Everything is computed in whole cents so floating point can't drift; tax rounds half up,
 * like Postgres `round(numeric, 2)`. No imports: Node runs this file directly in the tests.
 */

export type ServicePricingMode = 'per_booking' | 'per_night' | 'per_guest' | 'per_guest_night'

export interface PricingRules {
  infantMaxAge: number
  childMaxAge: number
  infantFee: number
  childFee: number
  teenFee: number
  taxRate: number // percent
}

export interface PriceServiceInput {
  id?: string
  name: string
  price: number
  pricing: ServicePricingMode
  quantity: number
}

export interface PriceInput {
  nightlyRate: number
  nights: number
  rooms: number
  adults: number
  /** One age per child. Children without a known age (older bookings) can be passed as `children`. */
  childAges: number[]
  children?: number
  rules: PricingRules
  services?: PriceServiceInput[]
}

export type ChildBand = 'infant' | 'child' | 'teen'

export interface PriceBreakdown {
  nightlyRate: number
  nights: number
  rooms: number
  adults: number
  children: number
  roomTotal: number
  childBands: { band: ChildBand; maxAge: number; count: number; feePerNight: number; total: number }[]
  childFees: number
  services: (PriceServiceInput & { total: number })[]
  servicesTotal: number
  subtotal: number
  taxRate: number
  taxTotal: number
  total: number
}

const cents = (amount: number) => Math.round(Number(amount) * 100)
const fromCents = (c: number) => c / 100

/** Which fee band a child of this age falls in. */
export function childBand(age: number, rules: Pick<PricingRules, 'infantMaxAge' | 'childMaxAge'>): ChildBand {
  if (age <= rules.infantMaxAge) return 'infant'
  if (age <= rules.childMaxAge) return 'child'
  return 'teen'
}

const MULTIPLIER: Record<ServicePricingMode, (nights: number, guests: number) => number> = {
  per_booking: () => 1,
  per_night: (n) => n,
  per_guest: (_, g) => g,
  per_guest_night: (n, g) => n * g,
}

/** One extra's line total: unit price × quantity × (1 | nights | guests | guests × nights). */
export function serviceLineTotal(price: number, pricing: ServicePricingMode, quantity: number, nights: number, guests: number) {
  return fromCents(cents(price) * quantity * MULTIPLIER[pricing](nights, guests))
}

export function priceStay(input: PriceInput): PriceBreakdown {
  const { nights, rooms, adults, rules } = input
  const children = Math.max(input.children ?? 0, input.childAges.length)
  const guests = adults + children

  const counts = { infant: 0, child: children - input.childAges.length, teen: 0 }
  for (const age of input.childAges) counts[childBand(age, rules)]++
  const fee: Record<ChildBand, number> = { infant: cents(rules.infantFee), child: cents(rules.childFee), teen: cents(rules.teenFee) }
  const maxAge: Record<ChildBand, number> = { infant: rules.infantMaxAge, child: rules.childMaxAge, teen: 17 }
  const childBands = (['infant', 'child', 'teen'] as const).map((band) => ({
    band, maxAge: maxAge[band], count: counts[band], feePerNight: fromCents(fee[band]), total: fromCents(counts[band] * fee[band] * nights),
  }))

  const roomC = cents(input.nightlyRate) * nights * rooms
  const childC = (counts.infant * fee.infant + counts.child * fee.child + counts.teen * fee.teen) * nights
  const services = (input.services ?? []).map((s) => ({ ...s, total: serviceLineTotal(s.price, s.pricing, s.quantity, nights, guests) }))
  const servicesC = services.reduce((sum, s) => sum + cents(s.total), 0)
  const subtotalC = roomC + childC + servicesC
  // tax = subtotal × rate / 100, in cents, rounded half up. Rate has at most 2 decimals → basis points.
  const taxC = Math.floor((subtotalC * Math.round(rules.taxRate * 100) + 5000) / 10000)

  return {
    nightlyRate: Number(input.nightlyRate), nights, rooms, adults, children,
    roomTotal: fromCents(roomC), childBands, childFees: fromCents(childC),
    services, servicesTotal: fromCents(servicesC),
    subtotal: fromCents(subtotalC), taxRate: Number(rules.taxRate), taxTotal: fromCents(taxC), total: fromCents(subtotalC + taxC),
  }
}

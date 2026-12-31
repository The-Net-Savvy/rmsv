/**
 * Time-limited holds (Stage 8). Reserving puts a status-1 hold on each requested room until the
 * server's `hold_minutes` run out; expired holds stop blocking by themselves. One hold per browser:
 * the browser id below goes with every call, and a new hold releases this browser's old one.
 * Same pattern as api.ts: the Edge Function, or a demo backend over localStorage.
 */
import { logDemoStatus, readDemoSettings } from './demo-admin'
import { latency, localDb } from './api'
import { customerAuth, staffAuth } from './auth'
import { demoHoldIsLive, demoHoldMinutes, readDemoHolds, setDemoHoldMinutes, writeDemoHolds, type DemoHold } from './demo-holds'
import { ApiRequestError, fetchAPI } from './http'
import { privateSite, publicApi } from './public-api'
import type { StaySearch } from './search'
import { isSupabaseConfigured } from './supabase'
import { toast } from './toast'
import { demoCatalog } from './content-api'
import { saveDemoCard } from './demo-cards'
import { demoNotifyGuest, demoNotifyStaff, moneyLabel, stayLabel } from './demo-notifications'
import type {
  BookingConfirmation, CancellationTerms, RefundLine, CheckoutRequest, Guest, Hold, HoldRequest, OnlinePaymentMode, PaymentMethod, PaymentOutcome, PaymentResult,
  PaymentStart, ReleasedHold, SentEmail, SentEmailKind, Transaction,
} from './types'
import { confirmDeadline, nightsBetween, PAY_LATER, PAYSTACK_CURRENCIES, todayISO, uid } from './utils'

const CLIENT_KEY = 'roomsville:client-id'
const LAST_HOLD_KEY = 'roomsville:hold'

/** This browser's id (kept in localStorage). The server only accepts 8–64 of [A-Za-z0-9_-]. */
export function browserClientId(): string {
  try {
    const known = localStorage.getItem(CLIENT_KEY)
    if (known && /^[A-Za-z0-9_-]{8,64}$/.test(known)) return known
    const id = uid().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64).padEnd(8, '0')
    localStorage.setItem(CLIENT_KEY, id)
    return id
  } catch {
    return 'no-storage-browser' // storage blocked: holds still work, just not across reloads
  }
}

/** Where a hold came from, so an expired hold can send the guest back to the same room and stay. */
export interface HoldOrigin { holdGroup: string; roomTypeId: string; search: StaySearch }

export function rememberHold(origin: HoldOrigin) {
  try { localStorage.setItem(LAST_HOLD_KEY, JSON.stringify(origin)) } catch { /* ignore */ }
}
export function holdOrigin(group: string): HoldOrigin | null {
  try {
    const o = JSON.parse(localStorage.getItem(LAST_HOLD_KEY) ?? 'null') as HoldOrigin | null
    return o?.holdGroup === group ? o : null
  } catch { return null }
}

/** One toast per released hold, in the words guests see everywhere. */
export function announceReleased(released: ReleasedHold[]) {
  for (const r of released) toast.info(`${r.reference} at ${r.hotelName} is now cancelled for holding and opened for booking`)
}

export interface HoldApi {
  /** Hold rooms; releases this browser's previous hold (listed in `released`). 409 names how many rooms are left. */
  create(req: HoldRequest): Promise<Hold & { released: ReleasedHold[] }>
  /** A live hold of this browser or guest. 404 if it isn't theirs, 410 once expired or released. */
  get(group: string): Promise<Hold>
  /** Release a hold. Safe to repeat: an already released hold releases nothing. */
  release(group: string): Promise<ReleasedHold[]>
  /**
   * Pay at the property: reserve a live hold with the guest's details and extras. It waits (pending) for the hotel's call.
   * 409 past the limits (PAY_LATER).
   * A repeated submit returns the same booking with alreadyConfirmed: true.
   */
  checkout(group: string, req: CheckoutRequest): Promise<BookingConfirmation>
  /** How online payment works on this backend (demo: a simulated Paystack popup). */
  paymentMode(): Promise<OnlinePaymentMode>
  /**
   * Pay now, step 1: save the guest's details and extras and open a payment for the hold's own total.
   * Asking again with the same total returns the same payment. A hold that is already booked comes
   * back as { alreadyConfirmed, booking }.
   */
  startPayment(group: string, req: CheckoutRequest): Promise<PaymentStart | { alreadyConfirmed: true; booking: BookingConfirmation }>
  /**
   * Pay now, step 2, after the popup: has it been paid? 402 when declined, 409 when paid but the rooms
   * were taken in the meantime (refund due). `outcome` only matters for simulated payments.
   */
  verifyPayment(reference: string, outcome?: PaymentOutcome): Promise<PaymentResult>
  /** Reopen a confirmation by reference + email, or (signed in) by reference alone. */
  findBooking(reference: string, email?: string | null): Promise<BookingConfirmation>
  /**
   * The guest cancels every room booked together. Paid online: refunded by the hotel's policy. Repeat-safe
   * (alreadyCancelled). 409 once checked in or after check-in time.
   */
  cancelBooking(reference: string, email?: string | null): Promise<BookingConfirmation>
  /** Stage 18.7: the booking a "manage my booking" link opens. 404 not a link, 410 expired. */
  openBookingLink(token: string): Promise<BookingConfirmation>
  /** Stage 18.7: the guest cancels from their link (same rules as cancelBooking). */
  cancelBookingByLink(token: string): Promise<BookingConfirmation>
  holdMinutes(): Promise<number>
  /** Main admin only. */
  setHoldMinutes(minutes: number): Promise<number>
}

/* ---------------------------------------------------------------- demo (browser) */

const pad = (n: number) => String(n).padStart(2, '0')
const sum = (rows: DemoHold[], k: 'roomTotal' | 'childFees' | 'servicesTotal' | 'taxTotal' | 'total') =>
  Math.round(rows.reduce((s, r) => s + r[k] * 100, 0)) / 100

function demoMine(h: DemoHold) {
  const user = customerAuth.user
  return h.clientId === browserClientId() || (!!user && h.userId === user.id)
}

function demoHoldJson(rows: DemoHold[]): Hold {
  const first = rows[0]!
  const now = Date.now()
  const expiresAt = rows.map((r) => r.expiresAt).sort()[0]!
  return {
    holdGroup: first.group,
    status: rows.every((r) => demoHoldIsLive(r, now)) ? 'held'
      : rows.some((r) => !r.released && Date.parse(r.expiresAt) <= now) ? 'expired'
      : rows.every((r) => r.released) ? 'released' : 'changed',
    expiresAt,
    secondsLeft: Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000)),
    holdMinutes: demoHoldMinutes(),
    references: rows.map((r) => r.reference),
    hotel: first.hotel,
    roomType: first.roomType,
    checkIn: first.checkIn,
    checkOut: first.checkOut,
    rooms: rows.length,
    adults: rows.reduce((s, r) => s + r.adults, 0),
    children: rows.reduce((s, r) => s + r.childAges.length, 0),
    childAges: rows.flatMap((r) => r.childAges),
    roomTotal: sum(rows, 'roomTotal'), childFees: sum(rows, 'childFees'), servicesTotal: sum(rows, 'servicesTotal'),
    taxTotal: sum(rows, 'taxTotal'), total: sum(rows, 'total'),
    currency: first.hotel.currency ?? 'USD',
    paymentOptions: demoPaymentOptions(first.hotel.id),
  }
}

/** The demo hotel's payment settings, read live (as hold_json does). */
function demoPaymentOptions(hotelId: string) {
  const cat = demoCatalog()
  const s = cat.settings[hotelId]
  const currency = cat.hotels.find((h) => h.id === hotelId)?.currency ?? 'USD'
  return {
    payAtHotel: s?.acceptPayAtHotel ?? true,
    online: (s?.acceptOnlinePayment ?? true) && (PAYSTACK_CURRENCIES as readonly string[]).includes(currency),
  }
}

function demoRelease(all: DemoHold[], group?: string): { all: DemoHold[]; released: ReleasedHold[] } {
  const released: ReleasedHold[] = []
  const next = all.map((h) => {
    if (!demoHoldIsLive(h) || !demoMine(h) || (group && h.group !== group)) return h
    released.push({ reference: h.reference, hotelName: h.hotel.name, holdGroup: h.group })
    return { ...h, released: true }
  })
  return { all: next, released }
}

interface DemoConfirmation { group: string; userId: string | null; data: BookingConfirmation }
const CONFIRMATIONS_KEY = 'roomsville:demo-confirmations'
function readDemoConfirmations(): DemoConfirmation[] {
  try { return JSON.parse(localStorage.getItem(CONFIRMATIONS_KEY) ?? '[]') as DemoConfirmation[] } catch { return [] }
}
function writeDemoConfirmations(list: DemoConfirmation[]) {
  try { localStorage.setItem(CONFIRMATIONS_KEY, JSON.stringify(list.slice(-50))) } catch { /* storage full or blocked */ }
}

const demoDone = (group: string) => readDemoConfirmations().find((c) => c.group === group)

/**
 * Stage 18.7: demo "manage my booking" links. The server keeps only a hash; demo mode's "inbox" is this same
 * browser storage (the logged email holds the link), so it stores the token itself. Same expiry rule:
 * 30 days after check-out, at least 7 days after the email.
 */
const LINKS_KEY = 'roomsville:demo-booking-links'
interface DemoLink { token: string; reference: string; expiresAt: string }
function readDemoLinks(): DemoLink[] {
  try { return JSON.parse(localStorage.getItem(LINKS_KEY) ?? '[]') as DemoLink[] } catch { return [] }
}
function demoIssueLink(reference: string): string | null {
  const c = readDemoConfirmations().find((x) => x.data.references.includes(reference))
  if (!c) return null
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  const expires = Math.max(Date.parse(`${c.data.checkOut}T00:00:00Z`) + 30 * 86_400_000, Date.now() + 7 * 86_400_000)
  try { localStorage.setItem(LINKS_KEY, JSON.stringify([...readDemoLinks(), { token, reference: c.data.reference, expiresAt: new Date(expires).toISOString() }].slice(-50))) } catch { /* storage full */ }
  return token
}
const LINK_INVALID = "This booking link isn't valid. Check you copied all of it, or find your booking with its reference and email."
function demoLinkConfirmation(token: string): DemoConfirmation {
  const t = token.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(t)) throw new ApiRequestError(400, "This booking link isn't complete: copy the whole link from your email")
  const link = readDemoLinks().find((l) => l.token === t)
  if (!link) throw new ApiRequestError(404, LINK_INVALID)
  if (Date.parse(link.expiresAt) <= Date.now()) throw new ApiRequestError(410, 'This booking link has expired. Find your booking with its reference and email instead.')
  const c = readDemoConfirmations().find((x) => x.data.references.includes(link.reference))
  if (!c) throw new ApiRequestError(404, LINK_INVALID)
  return c
}

/** Demo mode sends no email: each one is logged (console + localStorage), as the server does without RESEND_API_KEY. */
const EMAILS_KEY = 'roomsville:demo-emails'
/** What the email was about (Stage 11 lists them on the guest's Notifications page). */
interface DemoEmailMeta { kind: SentEmailKind; bookingReference: string; hotel: { id: string; slug: string; name: string }; amount?: number; currency?: string }
export interface DemoEmail extends Partial<DemoEmailMeta> { to: string; subject: string; text: string; at: string }
export function readDemoEmails(): DemoEmail[] {
  try { return JSON.parse(localStorage.getItem(EMAILS_KEY) ?? '[]') as DemoEmail[] } catch { return [] }
}
export function logDemoEmail(to: string, subject: string, lines: string[], meta?: DemoEmailMeta) {
  // Booking emails end with a link to the booking; others (a staff invite) carry their own.
  const ref = subject.match(/RV-[0-9A-F]{8}/)?.[0]
  const token = ref ? demoIssueLink(ref) : null
  const link = token ? ['', `View or cancel your booking: ${location.origin}/manage#k=${token}`, "This private link is just for you: don't share it."]
    : ref ? ['', `Open your booking: ${location.origin}/booking/${ref}`] : []
  const mail: DemoEmail = { to, subject, text: [...lines, ...link].join('\n'), at: new Date().toISOString(), ...meta }
  console.info(`[email:logged] to=${to} subject="${subject}"\n${mail.text}`)
  try { localStorage.setItem(EMAILS_KEY, JSON.stringify([...readDemoEmails(), mail].slice(-30))) } catch { /* storage full or blocked */ }
}

/** The hotel's cancellation terms for a stay, as Postgres computes them (UTC). */
function demoTerms(data: BookingConfirmation): CancellationTerms {
  const s = demoCatalog().settings[data.hotel.id]
  const checkInAt = new Date(`${data.checkIn}T${s?.checkInTime ?? data.hotel.checkInTime ?? '15:00'}:00Z`)
  const hours = s?.freeCancellationHours ?? 24
  const late = s?.lateCancellationRefundPercent ?? 0
  const freeUntil = new Date(checkInAt.getTime() - hours * 3_600_000)
  const now = Date.now()
  const pct = now < freeUntil.getTime() ? 100 : now < checkInAt.getTime() ? late : null
  const paid = data.paymentMethod === 'online' && data.paymentStatus === 'paid'
  return {
    checkInAt: checkInAt.toISOString(), freeUntil: freeUntil.toISOString(), freeCancellationHours: hours, lateRefundPercent: late,
    canCancel: (data.status === 'confirmed' || data.status === 'pending') && pct !== null, refundPercentNow: pct,
    refundAmountNow: paid && data.status === 'confirmed' ? Math.round(data.total * (pct ?? 0)) / 100 : 0,
  }
}

/** A stored confirmation as the guest sees it now: desk changes (cancelled at the desk) and fresh terms. */
function demoView(c: DemoConfirmation): BookingConfirmation {
  const desk = localDb.load().bookings.filter((b) => !!b.reference && c.data.references.includes(b.reference))
  let data = c.data
  if (data.status === 'confirmed' && desk.length && desk.every((b) => b.status === 'cancelled')) {
    data = { ...data, status: 'cancelled', cancelledBy: 'staff', cancelledAt: data.cancelledAt ?? new Date().toISOString(), paymentStatus: desk[0]!.paymentStatus ?? data.paymentStatus }
  } else if (data.status === 'confirmed' && desk.some((b) => b.status === 'checked_out')) {
    data = { ...data, status: 'completed' }
  }
  return { ...data, refunds: data.refunds ?? [], cancellation: demoTerms(data) }
}

/** Pending demo payments (the simulated Paystack popup), kept with the holds in localStorage. */
interface DemoPayment {
  reference: string; group: string; clientId: string; userId: string | null; amount: number; currency: string; email: string
  req: CheckoutRequest; status: 'initialized' | 'success' | 'failed' | 'abandoned'
}
const PAYMENTS_KEY = 'roomsville:demo-payments'
function readDemoPayments(): DemoPayment[] {
  try { return JSON.parse(localStorage.getItem(PAYMENTS_KEY) ?? '[]') as DemoPayment[] } catch { return [] }
}
function writeDemoPayments(list: DemoPayment[]) {
  try { localStorage.setItem(PAYMENTS_KEY, JSON.stringify(list.slice(-30))) } catch { /* storage full or blocked */ }
}
const demoPaymentStart = (p: DemoPayment, expiresAt: string): PaymentStart => ({
  reference: p.reference, amount: p.amount, currency: p.currency, email: p.email, provider: 'simulated', accessCode: null, expiresAt, reused: false,
})

/** Every check checkout makes, without booking anything yet. `allowEnded`: the hold may have run out (paid meanwhile). */
async function demoPrepare(group: string, req: CheckoutRequest, allowEnded = false) {
  const rows = readDemoHolds().filter((h) => h.group === group)
  if (!rows.length || !rows.some(demoMine)) throw new ApiRequestError(404, 'Hold not found')
  const hold = demoHoldJson(rows)
  if (!allowEnded && hold.status === 'expired') throw new ApiRequestError(410, 'This hold expired before checkout finished: choose your room and dates again')
  if (!allowEnded && hold.status !== 'held') throw new ApiRequestError(410, 'This hold was released: choose your room and dates again')

  // The hotel may have been switched off while the guest was filling in the form.
  const room = await publicApi.getRoomType(hold.roomType.id).catch((err: unknown) => {
    if (err instanceof ApiRequestError && err.status === 404) throw new ApiRequestError(409, `${hold.hotel.name} is not taking bookings right now (it is inactive)`)
    throw err
  })

  const user = customerAuth.user
  const profile = user?.role === 'user' ? user.profile : null
  const name = req.guest.fullName?.trim() || profile?.fullName?.trim() || ''
  const email = (req.guest.email?.trim() || (profile ? user?.email : '') || '').toLowerCase()
  const phone = req.guest.phone?.trim() || profile?.phone?.trim() || ''
  if (!name || name.length > 120) throw new ApiRequestError(400, "Enter the guest's full name (up to 120 characters)")
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ApiRequestError(400, 'Enter a valid email address for the confirmation')
  if (phone.replace(/\D/g, '').length < 7) throw new ApiRequestError(400, 'Enter a phone number with at least 7 digits so the property can reach you')
  const requests = req.specialRequests?.trim() || null
  if (requests && requests.length > 1000) throw new ApiRequestError(400, 'Special requests can be at most 1000 characters')

  // Same checks and maths as the quote (extras must be this hotel's, 1–20 each, once).
  const price = await publicApi.quote({
    roomTypeId: hold.roomType.id, checkIn: hold.checkIn, checkOut: hold.checkOut, rooms: hold.rooms, adults: hold.adults,
    childAges: hold.childAges, services: req.services,
  })
  return { rows, hold, room, user, name, email, phone, requests, price }
}

/**
 * The hold becomes desk bookings: confirmed when paid online; pending (rooms kept) to pay at the property, until staff have
 * called the guest and confirm it (demoDeskConfirmed) or confirmBy passes, as complete_checkout does.
 */
function demoFinalize(group: string, prep: Awaited<ReturnType<typeof demoPrepare>>, method: PaymentMethod): BookingConfirmation {
  const { rows, hold, room, user, name, email, phone, requests, price } = prep
  const settings = room.hotel.settings
  const paid = method === 'online'
  const request = method === 'pay_at_hotel'
  const confirmBy = request ? confirmDeadline(hold.checkIn) : null
  const data: BookingConfirmation = {
    reference: hold.references[0]!, references: hold.references, status: request ? 'pending' : 'confirmed', paymentStatus: paid ? 'paid' : 'unpaid', paymentMethod: method,
    confirmedAt: request ? null : new Date().toISOString(), confirmBy,
    hotel: {
      id: room.hotel.id, slug: room.hotel.slug, name: room.hotel.name, address: '', city: room.hotel.city, country: room.hotel.country,
      coverImage: room.hotel.coverImage, checkInTime: settings?.checkInTime ?? null, checkOutTime: settings?.checkOutTime ?? null,
      cancellationPolicy: settings?.cancellationPolicy ?? '', phone: null,
    },
    roomType: { id: room.id, name: room.name },
    checkIn: hold.checkIn, checkOut: hold.checkOut, rooms: hold.rooms, adults: hold.adults, children: hold.children, childAges: hold.childAges,
    guest: { name, email, phone }, specialRequests: requests,
    services: price.services.map((l) => ({ serviceId: l.id ?? '', name: l.name, pricing: l.pricing, quantity: l.quantity, unitPrice: l.price, total: l.total })),
    roomTotal: price.roomTotal, childFees: price.childFees, servicesTotal: price.servicesTotal, taxTotal: price.taxTotal, total: price.total,
    currency: price.currency, alreadyConfirmed: false,
  }

  // The hold becomes a desk booking: it keeps the room from now on, and the dashboard lists it.
  const db = localDb.load()
  let guest = db.guests.find((g) => g.email.toLowerCase() === email)
  if (!guest) {
    guest = { id: uid(), fullName: name, email, phone, tier: 'member', createdAt: new Date().toISOString(), registered: false } satisfies Guest
    db.guests.push(guest)
  }
  for (const r of rows) {
    const bookingId = uid()
    logDemoStatus(bookingId, null, request ? 'pending' : 'confirmed', 'guest', null)
    db.bookings.push({
      id: bookingId, reference: r.reference, roomId: r.roomId, guestId: guest.id, checkIn: r.checkIn, checkOut: r.checkOut, status: request ? 'pending' : 'confirmed',
      total: price.total / rows.length, currency: price.currency, paymentStatus: data.paymentStatus, paymentMethod: method, confirmBy,
      notes: [paid ? 'Paid online' : 'Booked online, pay at the property', requests].filter(Boolean).join(' · '), createdAt: new Date().toISOString(),
    })
  }
  localDb.save(db)
  writeDemoHolds(readDemoHolds().map((h) => (h.group === group ? { ...h, released: true } : h)))
  writeDemoConfirmations([...readDemoConfirmations(), { group, userId: user?.id ?? null, data }])
  const stay = stayLabel(data.checkIn, data.checkOut)
  if (request) {
    const pending = { kind: 'booking_pending' as const, hotelId: data.hotel.id, bookingReference: data.reference, source: 'db:bookings.pending', dedupeKey: `booking_pending:${group}` }
    demoNotifyGuest(user?.id, { ...pending, title: 'Booking received', body: `${data.hotel.name}, ${stay} (${data.reference}): your room is reserved. The property will call you to confirm.`, link: `/booking/${data.reference}`, suppressToast: true })
    demoNotifyStaff({ ...pending, title: 'Call to confirm', link: '/dashboard/bookings?show=to_confirm',
      body: `${name} reserved ${rows.length} room${rows.length === 1 ? '' : 's'} at ${data.hotel.name}, ${stay} (${data.reference}), to pay at the property. Call ${phone}, then confirm or release the room.` })
    logDemoEmail(email, `Room reserved: ${data.reference} at ${data.hotel.name}`, [
      `Hi ${name},`, `Your room at ${data.hotel.name} is reserved. The property will call you on ${phone} to confirm.`, `Reference: ${data.references.join(', ')}`,
      `To pay at the property: ${data.total} ${data.currency}.`,
    ], { kind: 'booking_received', bookingReference: data.reference, hotel: emailHotel(data) })
    return { ...data, refunds: [], cancellation: demoTerms(data) }
  }
  const confirmed = { kind: 'booking_confirmed' as const, hotelId: data.hotel.id, bookingReference: data.reference, source: 'db:bookings.confirmed', dedupeKey: `booking_confirmed:${group}` }
  // The checkout page already shows the confirmation: no toast for the guest.
  demoNotifyGuest(user?.id, { ...confirmed, title: 'Booking confirmed', body: `${data.hotel.name}, ${stay} (${data.reference}).`, link: `/booking/${data.reference}`, suppressToast: true })
  demoNotifyStaff({ ...confirmed, title: 'New booking', link: '/dashboard/bookings',
    body: `${name} booked ${rows.length} room${rows.length === 1 ? '' : 's'} at ${data.hotel.name}, ${stay} (${data.reference}, paid online).` })
  logDemoEmail(email, `Booking confirmed: ${data.reference} at ${data.hotel.name}`, [
    `Hi ${name},`, `Your stay at ${data.hotel.name} is confirmed.`, `Reference: ${data.references.join(', ')}`,
    `Paid online: ${data.total} ${data.currency}.`,
  ], { kind: 'booking_confirmed', bookingReference: data.reference, hotel: emailHotel(data) })
  return { ...data, refunds: [], cancellation: demoTerms(data) }
}

/** The same limits as complete_checkout (RVQ01): nothing is paid, so a request stays small. */
function demoPayLaterLimits(prep: Awaited<ReturnType<typeof demoPrepare>>) {
  const { hold, email, phone, user } = prep
  const hotel = hold.hotel.name
  if (hold.rooms > PAY_LATER.rooms) throw new ApiRequestError(409, `You can reserve up to ${PAY_LATER.rooms} rooms without paying now. Choose fewer rooms, pay online, or call ${hotel}.`)
  if (nightsBetween(hold.checkIn, hold.checkOut) > PAY_LATER.nights) {
    throw new ApiRequestError(409, `You can reserve up to ${PAY_LATER.nights} nights without paying now. Choose a shorter stay, pay online, or call ${hotel}.`)
  }
  const phoneKey = (p: string | null) => (p ?? '').replace(/\D/g, '').slice(-10)
  const mine = new Set(readDemoHolds().filter(demoMine).map((h) => h.group))
  const open = readDemoConfirmations().filter(({ group, userId, data: d }) => d.hotel.id === hold.hotel.id && d.paymentMethod === 'pay_at_hotel'
    && (d.status === 'pending' || d.status === 'confirmed') && d.paymentStatus === 'unpaid' && d.checkOut > todayISO()
    && (d.guest.email === email || phoneKey(d.guest.phone) === phoneKey(phone) || mine.has(group) || (!!user && userId === user.id)))
  if (open.length >= PAY_LATER.open) throw new ApiRequestError(409, `You already have ${PAY_LATER.open} unpaid bookings at ${hotel}. Pay online for this one, or call the property.`)
}

/** Requests nobody confirmed in time (demo of release_unconfirmed_bookings): rooms released, both sides told. */
export function demoReleaseUnconfirmed() {
  for (const c of readDemoConfirmations()) {
    if (c.data.status === 'pending' && c.data.confirmBy && Date.parse(c.data.confirmBy) <= Date.now()) demoDeskCancelled(c.data.reference, 'system')
  }
}

/** Staff confirmed a waiting booking at the desk (demo): the guest's page, notifications and every room booked with it follow. */
export function demoDeskConfirmed(reference: string) {
  const found = readDemoConfirmations().find((c) => c.data.references.includes(reference) && c.data.status === 'pending')
  if (!found) return
  // An old bank transfer is confirmed once the money arrived, so it is paid; a request is paid at the property.
  const transfer = found.data.paymentMethod === 'bank_transfer'
  const data: BookingConfirmation = { ...found.data, status: 'confirmed', paymentStatus: transfer ? 'paid' : found.data.paymentStatus, confirmBy: null, confirmedAt: new Date().toISOString() }
  writeDemoConfirmations(readDemoConfirmations().map((c) => (c.group === found.group ? { ...c, data } : c)))
  const db = localDb.load()
  for (const b of db.bookings) {
    if (!b.reference || !data.references.includes(b.reference)) continue
    if (transfer) b.paymentStatus = 'paid'
    if (b.status === 'pending') { logDemoStatus(b.id, 'pending', 'confirmed', 'staff', staffAuth.user?.name ?? 'Demo Manager'); b.status = 'confirmed' }
  }
  localDb.save(db)
  const stay = stayLabel(data.checkIn, data.checkOut)
  demoNotifyGuest(found.userId ?? undefined, { kind: 'booking_confirmed', hotelId: data.hotel.id, bookingReference: data.reference, source: 'db:bookings.confirmed',
    dedupeKey: `booking_confirmed:${found.group}`, title: 'Booking confirmed',
    body: `${data.hotel.name}, ${stay} (${data.reference}).${transfer ? ' Your transfer was received: your receipt is in your email.' : ' You pay at the property.'}`, link: `/booking/${data.reference}` })
  logDemoEmail(data.guest.email, transfer ? `Booking confirmed and paid: ${data.reference} at ${data.hotel.name} (receipt)` : `Booking confirmed: ${data.reference} at ${data.hotel.name}`, [
    `Hi ${data.guest.name},`, `Your stay at ${data.hotel.name} is confirmed.`, `Reference: ${data.references.join(', ')}`,
    ...(transfer ? [`Receipt from ${data.hotel.name}`, `Total paid: ${data.total} ${data.currency} (bank transfer)`] : [`Total ${data.total} ${data.currency}, paid at the property.`]),
  ], { kind: 'booking_confirmed', bookingReference: data.reference, hotel: emailHotel(data) })
}

const DESK_WORDS: Record<string, string> = { pending: 'pending', confirmed: 'confirmed', checked_in: 'checked in', checked_out: 'checked out' }
/** Any other desk move (demo): the guest hears the new status; a check-out thanks them and asks for a review. */
export function demoDeskStatusChanged(reference: string, status: string) {
  const found = readDemoConfirmations().find((c) => c.data.references.includes(reference))
  if (!found) return
  const d = found.data
  // A released request the desk reopened: the guest's page follows.
  if (d.status === 'cancelled' && !d.refunds?.length && (status === 'pending' || status === 'confirmed')) {
    const data: BookingConfirmation = { ...d, status, cancelledAt: null, cancelledBy: null, confirmBy: status === 'pending' ? confirmDeadline(d.checkIn) : null,
      confirmedAt: status === 'confirmed' ? d.confirmedAt || new Date().toISOString() : d.confirmedAt }
    writeDemoConfirmations(readDemoConfirmations().map((c) => (c.group === found.group ? { ...c, data } : c)))
  }
  const stay = stayLabel(d.checkIn, d.checkOut)
  const base = { hotelId: d.hotel.id, bookingReference: d.reference }
  if (status === 'checked_out') {
    demoNotifyGuest(found.userId ?? undefined, { ...base, kind: 'stay_completed', source: 'db:bookings.completed', dedupeKey: `stay_completed:${found.group}`,
      title: 'Thanks for staying', body: `Your stay at ${d.hotel.name}, ${stay} (${d.reference}), is complete. How was your room? Leave a review.`, link: '/account/bookings?tab=past' })
    return
  }
  demoNotifyGuest(found.userId ?? undefined, { ...base, kind: 'booking_updated', source: 'db:bookings.updated', dedupeKey: `booking_updated:${found.group}:${status}:${Date.now()}`,
    title: status === 'checked_in' ? "You're checked in" : `Booking ${DESK_WORDS[status] ?? status}`,
    body: `${d.hotel.name}, ${stay} (${d.reference}) is now ${DESK_WORDS[status] ?? status}.`, link: `/booking/${d.reference}` })
}

/** Confirmed stays whose check-out day has passed are checked out (demo of complete_past_stays), with a thank-you. */
function demoCompletePastStays(userId: string) {
  const today = new Date().toISOString().slice(0, 10)
  const db = localDb.load()
  let changed = false
  for (const c of readDemoConfirmations().filter((x) => x.userId === userId && x.data.status === 'confirmed' && x.data.checkOut < today)) {
    const desk = db.bookings.filter((b) => !!b.reference && c.data.references.includes(b.reference) && b.status !== 'cancelled' && b.status !== 'checked_out')
    if (!desk.length) continue
    for (const b of desk) b.status = 'checked_out'
    changed = true
    demoDeskStatusChanged(c.data.reference, 'checked_out')
  }
  if (changed) localDb.save(db)
}

/** The guest cancels (demo): whole group, refund by the hotel's policy, as app.guest_cancel does. */
async function demoGuestCancel(found: DemoConfirmation, ref: string): Promise<BookingConfirmation> {
  const now = demoView(found)
  if (now.status === 'cancelled') return latency({ ...now, alreadyCancelled: true })
  const db = localDb.load()
  const desk = db.bookings.filter((b) => !!b.reference && now.references.includes(b.reference))
  if (now.status === 'completed' || desk.some((b) => b.status === 'checked_in' || b.status === 'checked_out')) {
    throw new ApiRequestError(409, `Booking ${ref} has already started (checked in), so it can't be cancelled online: contact the property`)
  }
  const terms = now.cancellation!
  if (terms.refundPercentNow === null) throw new ApiRequestError(409, `Check-in time for ${ref} has passed, so it can't be cancelled online: contact the property`)
  const pct = terms.refundPercentNow
  const paid = now.paymentMethod === 'online' && now.paymentStatus === 'paid'
  // One refund per room, as in the database; simulated payments are refunded at once.
  const refunds: RefundLine[] = []
  if (paid && pct > 0) {
    const share = Math.round(now.total * pct) / 100
    let left = share
    now.references.forEach((r, i) => {
      const amount = i === now.references.length - 1 ? Math.round(left * 100) / 100 : Math.round((share / now.references.length) * 100) / 100
      left -= amount
      refunds.push({ reference: `RVR-${Array.from({ length: 20 }, () => '0123456789ABCDEF'[Math.floor(Math.random() * 16)]).join('')}`,
        bookingReference: r, amount, currency: now.currency, status: 'processed', processedAt: new Date().toISOString() })
    })
  }
  const paymentStatus = paid && pct > 0 ? (pct === 100 ? 'refunded' : 'partially_refunded') : now.paymentStatus
  for (const b of desk) { b.status = 'cancelled'; b.paymentStatus = paymentStatus }
  localDb.save(db)
  const data: BookingConfirmation = { ...found.data, status: 'cancelled', paymentStatus, cancelledAt: new Date().toISOString(), cancelledBy: 'guest', confirmBy: null, refunds }
  writeDemoConfirmations(readDemoConfirmations().map((c) => (c.group === found.group ? { ...c, data } : c)))
  logDemoEmail(now.guest.email, `Booking cancelled: ${ref} at ${now.hotel.name}`, [
    `Hi ${now.guest.name},`, `Booking ${now.references.join(', ')} at ${now.hotel.name} was cancelled as you asked.`,
    paid ? 'Any refund due is on its way; we will email you when it is done.' : 'Nothing was charged.',
  ], { kind: 'booking_cancelled', bookingReference: ref, hotel: emailHotel(now) })
  demoCancelledNotices({ ...found, data }, 'guest')
  const back = refunds.reduce((s, r) => s + r.amount, 0)
  if (back > 0) {
    logDemoEmail(now.guest.email, `Refund of ${back} ${now.currency} for ${ref}`, [
      `Hi ${now.guest.name},`, `We have refunded ${back} ${now.currency} for booking ${now.references.join(', ')} at ${now.hotel.name} (simulated).`],
      { kind: 'refund_processed', bookingReference: ref, hotel: emailHotel(now), amount: back, currency: now.currency })
  }
  return latency({ ...demoView({ ...found, data }), alreadyCancelled: false })
}

const localHolds: HoldApi = {
  async create(req) {
    const before = readDemoHolds()
    // As in the database: release the old hold first, and put it back if the new one can't be placed.
    const { all, released } = demoRelease(before)
    writeDemoHolds(all)
    try {
      const stay = { checkIn: req.checkIn, checkOut: req.checkOut, rooms: req.rooms, adults: req.adults, children: req.childAges.length, childAges: req.childAges }
      const room = await publicApi.getRoomType(req.roomTypeId, stay) // checks the stay; 404 for unknown rooms
      if (room.fitsParty === false) {
        throw new ApiRequestError(400, `${room.name} sleeps ${room.maxAdults} adults${room.maxChildren > 0 ? ` + ${room.maxChildren} children` : ''} per room: add rooms or pick a bigger room type`)
      }
      const free = room.availableRooms ?? 0
      if (free < req.rooms) {
        throw new ApiRequestError(409, free === 0 ? `No ${room.name} is left for those dates`
          : `Only ${free} ${room.name} ${free === 1 ? 'is' : 'are'} left for those dates (you asked for ${req.rooms}); nothing was held`)
      }
      const price = await publicApi.quote({ ...req, services: [] })
      const group = uid()
      const row: DemoHold = {
        group, clientId: browserClientId(), userId: customerAuth.user?.id ?? null, roomId: room.id,
        reference: `RV-${uid().replace(/[^a-f0-9]/gi, '').slice(0, 8).toUpperCase()}`,
        hotel: { id: room.hotel.id, slug: room.hotel.slug, name: room.hotel.name, city: room.hotel.city, currency: room.hotel.currency },
        roomType: { id: room.id, name: room.name, basePrice: Number(room.basePrice) },
        checkIn: req.checkIn, checkOut: req.checkOut, adults: req.adults, childAges: req.childAges,
        expiresAt: new Date(Date.now() + demoHoldMinutes() * 60_000).toISOString(), released: false,
        roomTotal: price.roomTotal, childFees: price.childFees, servicesTotal: price.servicesTotal, taxTotal: price.taxTotal, total: price.total,
      }
      writeDemoHolds([...readDemoHolds(), row])
      return { ...demoHoldJson([row]), released }
    } catch (err) {
      writeDemoHolds(before)
      throw err
    }
  },

  async get(group) {
    const rows = readDemoHolds().filter((h) => h.group === group)
    if (!rows.length || !rows.some(demoMine)) throw new ApiRequestError(404, 'Hold not found')
    const hold = demoHoldJson(rows)
    if (hold.status === 'expired') {
      const at = new Date(hold.expiresAt)
      throw new ApiRequestError(410, `This hold expired at ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())} UTC: choose your room and dates again`)
    }
    if (hold.status !== 'held') throw new ApiRequestError(410, 'This hold was released: choose your room and dates again')
    return hold
  },

  async release(group) {
    const { all, released } = demoRelease(readDemoHolds(), group)
    writeDemoHolds(all)
    return released
  },

  async checkout(group, req) {
    const done = demoDone(group)
    if (done) return { ...done.data, alreadyConfirmed: true }
    const prep = await demoPrepare(group, req)
    if (!demoPaymentOptions(prep.hold.hotel.id).payAtHotel) {
      throw new ApiRequestError(409, `${prep.hold.hotel.name} takes online payment only: choose Pay now`)
    }
    demoPayLaterLimits(prep)
    return demoFinalize(group, prep, 'pay_at_hotel')
  },

  // The main admin can switch Pay now off for the whole platform (Settings).
  async paymentMode() { return readDemoSettings().onlinePayments === 'off' ? null : 'simulated' },

  async startPayment(group, req) {
    const done = demoDone(group)
    if (done) return { alreadyConfirmed: true, booking: done.data }
    if (readDemoSettings().onlinePayments === 'off') throw new ApiRequestError(409, 'Online payment is switched off for now: choose Pay at the property')
    const prep = await demoPrepare(group, req)
    const { hotel } = prep.hold
    if (!demoPaymentOptions(hotel.id).online) {
      const currency = hotel.currency ?? 'USD'
      throw new ApiRequestError(409, (PAYSTACK_CURRENCIES as readonly string[]).includes(currency)
        ? `${hotel.name} isn't taking online payment right now: choose Pay at the property`
        : `${hotel.name} can't be paid online in ${currency}: choose Pay at the property`)
    }
    const payments = readDemoPayments()
    const open = payments.find((p) => p.group === group && p.status === 'initialized')
    const amount = prep.price.total
    const currency = prep.hold.currency
    if (open && open.amount === amount && open.email === prep.email) {
      return { ...demoPaymentStart(open, prep.hold.expiresAt), reused: true }
    }
    if (open) open.status = 'abandoned'
    const p: DemoPayment = {
      reference: `RVP-${Array.from({ length: 20 }, () => '0123456789ABCDEF'[Math.floor(Math.random() * 16)]).join('')}`,
      group, clientId: browserClientId(), userId: customerAuth.user?.id ?? null, amount, currency, email: prep.email, req, status: 'initialized',
    }
    writeDemoPayments([...payments, p])
    return demoPaymentStart(p, prep.hold.expiresAt)
  },

  async verifyPayment(reference, outcome) {
    const payments = readDemoPayments()
    const p = payments.find((x) => x.reference === reference.toUpperCase())
    const user = customerAuth.user
    if (!p || !(p.clientId === browserClientId() || (!!user && p.userId === user.id))) throw new ApiRequestError(404, 'Payment not found')
    const done = demoDone(p.group)
    if (p.status === 'success' && done) return { status: 'paid', booking: done.data, alreadyConfirmed: true }
    if (outcome === 'failed') {
      if (p.status === 'initialized') {
        p.status = 'failed'
        writeDemoPayments(payments)
        const h = readDemoHolds().find((x) => x.group === p.group)
        const failed = { kind: 'payment_failed' as const, hotelId: h?.hotel.id ?? null, bookingReference: h?.reference ?? null, title: 'Payment failed',
          source: 'db:payment_attempts.failed', dedupeKey: `payment_failed:${p.reference}` }
        demoNotifyGuest(p.userId, { ...failed, link: null, suppressToast: true,
          body: `Your payment of ${moneyLabel(p.amount, p.currency)} for ${h?.hotel.name ?? 'your stay'} did not go through: declined (simulated). Your rooms stay held until the hold runs out.` })
        demoNotifyStaff({ ...failed, link: '/dashboard/bookings',
          body: `${moneyLabel(p.amount, p.currency)} for ${h?.reference ?? 'a hold'} at ${h?.hotel.name ?? 'a property'} (${p.reference}): declined (simulated).` })
      }
      throw new ApiRequestError(402, 'The card was declined (simulated). Nothing was charged and your rooms are still held: try again or pay at the property.')
    }
    if (outcome !== 'success') return { status: 'pending' }
    p.status = 'success'
    writeDemoPayments(payments)
    // As the server does after a verified payment: keep the (test) card on the payer's account.
    if (p.userId && user?.id === p.userId) saveDemoCard(p.userId)
    // The money is in. If the hold ran out meanwhile, the rooms are re-taken when they are still free.
    const prep = await demoPrepare(p.group, p.req, true)
    if (prep.hold.status !== 'held') {
      const room = await publicApi.getRoomType(prep.hold.roomType.id, {
        checkIn: prep.hold.checkIn, checkOut: prep.hold.checkOut, rooms: prep.hold.rooms, adults: prep.hold.adults,
        children: prep.hold.children, childAges: prep.hold.childAges,
      }).catch(() => null)
      if (!room || (room.availableRooms ?? 0) < prep.hold.rooms) {
        throw new ApiRequestError(409, 'Your payment went through, but we could not book the rooms: the hold ended during payment and its rooms ' +
          `were booked by someone else. You are owed a full refund; quote payment ${p.reference} if you contact us.`)
      }
    }
    return { status: 'paid', booking: demoFinalize(p.group, prep, 'online'), alreadyConfirmed: false }
  },

  async findBooking(reference, email) {
    const ref = reference.trim().toUpperCase()
    if (!/^RV-[0-9A-F]{8}$/.test(ref)) throw new ApiRequestError(400, 'Booking references look like RV-1A2B3C4D')
    const user = customerAuth.user
    if (!email?.trim() && !user) throw new ApiRequestError(400, 'Enter the email address the booking was made with')
    const found = readDemoConfirmations().find((c) => c.data.references.includes(ref)
      && ((email && c.data.guest.email === email.trim().toLowerCase()) || (!!user && c.userId === user.id)))
    if (!found) throw new ApiRequestError(404, 'No booking matches that reference and email')
    demoReleaseUnconfirmed()
    return latency(demoView(readDemoConfirmations().find((c) => c.group === found.group) ?? found))
  },

  async cancelBooking(reference, email) {
    const ref = reference.trim().toUpperCase()
    if (!/^RV-[0-9A-F]{8}$/.test(ref)) throw new ApiRequestError(400, 'Booking references look like RV-1A2B3C4D')
    const user = customerAuth.user
    if (!email?.trim() && !user) throw new ApiRequestError(400, 'Enter the email address the booking was made with')
    const found = readDemoConfirmations().find((c) => c.data.references.includes(ref)
      && ((email && c.data.guest.email === email.trim().toLowerCase()) || (!!user && c.userId === user.id)))
    if (!found) throw new ApiRequestError(404, 'No booking matches that reference and email')
    return demoGuestCancel(found, ref)
  },

  async openBookingLink(token) {
    return latency(demoView(demoLinkConfirmation(token)))
  },
  async cancelBookingByLink(token) {
    const found = demoLinkConfirmation(token)
    return demoGuestCancel(found, found.data.reference)
  },

  async holdMinutes() { return demoHoldMinutes() },
  async setHoldMinutes(minutes) {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) throw new ApiRequestError(400, '"holdMinutes" must be a whole number from 1 to 60')
    setDemoHoldMinutes(minutes)
    return minutes
  },
}

/* ---------------------------------------------------------------- demo: the guest's own lists (Stage 11) */

const emailHotel = (b: BookingConfirmation) => ({ id: b.hotel.id, slug: b.hotel.slug, name: b.hotel.name })

/** Bookings made on this account (never matched by email), newest stay first. */
export function demoMyBookings(userId: string): BookingConfirmation[] {
  demoCompletePastStays(userId)
  return readDemoConfirmations().filter((c) => c.userId === userId).map(demoView)
    .sort((a, b) => b.checkIn.localeCompare(a.checkIn) || a.reference.localeCompare(b.reference))
}

/** Payments and refunds for those bookings, newest first (what the ledger holds on the server). */
export function demoMyTransactions(userId: string): Transaction[] {
  const payments = readDemoPayments()
  const rows: Transaction[] = []
  for (const c of readDemoConfirmations().filter((x) => x.userId === userId && x.data.paymentMethod === 'online')) {
    const pay = payments.find((p) => p.group === c.group && p.status === 'success')
    const base = { currency: c.data.currency, provider: 'simulated' as const, paymentReference: pay?.reference ?? '', hotel: emailHotel(c.data) }
    rows.push({ ...base, id: `pay-${c.group}`, kind: 'payment', amount: c.data.total, bookingReference: c.data.reference, refundReference: null, createdAt: c.data.confirmedAt ?? '' })
    for (const r of c.data.refunds ?? []) {
      if (r.status !== 'processed') continue
      rows.push({ ...base, id: r.reference, kind: 'refund', amount: -r.amount, bookingReference: r.bookingReference, refundReference: r.reference, createdAt: r.processedAt ?? c.data.cancelledAt ?? c.data.confirmedAt ?? '' })
    }
  }
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** The logged emails about those bookings, newest first. */
export function demoMyEmails(userId: string): SentEmail[] {
  const mine = readDemoConfirmations().filter((c) => c.userId === userId)
  const refs = new Map(mine.flatMap((c) => c.data.references.map((r) => [r, c.data] as const)))
  return readDemoEmails().flatMap((m, i) => {
    const ref = m.bookingReference ?? m.subject.match(/RV-[0-9A-F]{8}/)?.[0] ?? ''
    const b = refs.get(ref)
    if (!b) return []
    const kind: SentEmailKind = m.kind ?? (m.subject.startsWith('Refund') ? 'refund_processed' : m.subject.startsWith('Booking cancelled') ? 'booking_cancelled' : 'booking_confirmed')
    return [{ id: `demo-email-${i}-${m.at}`, kind, status: 'logged' as const, bookingReference: ref, toEmail: m.to, hotel: m.hotel ?? emailHotel(b),
      amount: m.amount ?? null, currency: m.currency ?? null, createdAt: m.at, sentAt: m.at }]
  }).reverse()
}

/** Cancelled (by the guest or at the desk): the guest and staff hear about it, and about each refund. */
function demoCancelledNotices(c: DemoConfirmation, by: 'guest' | 'staff' | 'system') {
  const d = c.data
  const stay = stayLabel(d.checkIn, d.checkOut)
  const base = { kind: 'booking_cancelled' as const, hotelId: d.hotel.id, bookingReference: d.reference, title: 'Booking cancelled',
    source: 'db:bookings.cancelled', dedupeKey: `booking_cancelled:${c.group}:${d.cancelledAt ?? ''}` }
  if (by === 'system') {
    demoNotifyGuest(c.userId, { ...base, title: 'Booking not confirmed', source: 'job:requests.released', link: `/booking/${d.reference}`,
      body: `${d.hotel.name}, ${stay} (${d.reference}) wasn't confirmed in time, so the room was released. Nothing was charged.` })
    demoNotifyStaff({ ...base, title: 'Room released', source: 'job:requests.released', link: '/dashboard/bookings',
      body: `${d.reference} (${d.guest.name}) at ${d.hotel.name}, ${stay}, wasn't confirmed in time: the room is back on sale.` })
    return
  }
  const refunded = (d.refunds ?? []).filter((r) => r.status === 'processed')
  demoNotifyGuest(c.userId, { ...base, link: `/booking/${d.reference}`,
    body: `${d.hotel.name}, ${stay} (${d.reference}) was cancelled by ${by === 'guest' ? 'you' : 'the property'}.${refunded.length ? ' A refund is on its way.' : ''}` })
  demoNotifyStaff({ ...base, link: '/dashboard/bookings',
    body: `${d.reference} (${d.guest.name}) at ${d.hotel.name}, ${stay}, cancelled by ${by === 'guest' ? 'the guest' : 'the property'}.` })
  for (const r of refunded) {
    const refund = { kind: 'refund_processed' as const, hotelId: d.hotel.id, bookingReference: r.bookingReference, title: 'Refund sent',
      source: 'db:refunds.processed', dedupeKey: `refund_processed:${r.reference}` }
    demoNotifyGuest(c.userId, { ...refund, link: '/account/transactions',
      body: `${moneyLabel(r.amount, r.currency)} for ${r.bookingReference} at ${d.hotel.name} is on its way back to your card (${r.reference}, simulated).` })
    demoNotifyStaff({ ...refund, link: '/dashboard/bookings', body: `${moneyLabel(r.amount, r.currency)} refunded for ${r.bookingReference} at ${d.hotel.name} (${r.reference}).` })
  }
}

/**
 * The desk cancelled a demo booking (api.ts): mark the online confirmation cancelled with a full
 * refund when it was paid online, as the bookings trigger does, and send the notices.
 */
export function demoDeskCancelled(reference: string, by: 'staff' | 'system' = 'staff') {
  const all = readDemoConfirmations()
  const found = all.find((c) => c.data.references.includes(reference))
  if (!found || found.data.status === 'cancelled') return
  const paid = found.data.paymentMethod === 'online' && found.data.paymentStatus === 'paid'
  const refunds: RefundLine[] = paid ? [{ reference: `RVR-${Array.from({ length: 20 }, () => '0123456789ABCDEF'[Math.floor(Math.random() * 16)]).join('')}`,
    bookingReference: found.data.reference, amount: found.data.total, currency: found.data.currency, status: 'processed', processedAt: new Date().toISOString() }] : []
  const data: BookingConfirmation = { ...found.data, status: 'cancelled', paymentStatus: paid ? 'refunded' : found.data.paymentStatus,
    confirmBy: null, cancelledAt: new Date().toISOString(), cancelledBy: by, refunds: [...(found.data.refunds ?? []), ...refunds] }
  writeDemoConfirmations(all.map((c) => (c === found ? { ...c, data } : c)))
  // Rooms requested together are released together.
  if (found.data.status === 'pending') {
    const db = localDb.load()
    for (const b of db.bookings) {
      if (b.status !== 'pending' || !b.reference || !data.references.includes(b.reference)) continue
      logDemoStatus(b.id, 'pending', 'cancelled', by, by === 'staff' ? staffAuth.user?.name ?? 'Demo Manager' : null)
      b.status = 'cancelled'
    }
    localDb.save(db)
    logDemoEmail(data.guest.email, `Booking not confirmed: ${data.reference} at ${data.hotel.name}`, [
      `Hi ${data.guest.name},`, `${data.hotel.name} couldn't confirm booking ${data.references.join(', ')}${by === 'system' ? ' in time' : ''}, so the room was released.`, 'Nothing was charged.',
    ], { kind: 'booking_cancelled', bookingReference: data.reference, hotel: emailHotel(data) })
  }
  demoCancelledNotices({ ...found, data }, by)
}

/** Holds that ran out after the guest opened Pay now (the demo twin of sweep_expired_holds). */
export function demoSweepExpiredHolds() {
  const now = Date.now()
  const payments = readDemoPayments()
  const groups = new Map<string, DemoHold[]>()
  for (const h of readDemoHolds()) groups.set(h.group, [...(groups.get(h.group) ?? []), h])
  for (const [group, rows] of groups) {
    const h = rows[0]!
    if (rows.some((r) => r.released) || rows.some((r) => Date.parse(r.expiresAt) > now)) continue
    if (now - Date.parse(h.expiresAt) > 7 * 864e5) continue
    const tried = payments.filter((p) => p.group === group)
    if (!tried.length || tried.some((p) => p.status === 'success')) continue
    const stay = stayLabel(h.checkIn, h.checkOut)
    const base = { kind: 'hold_expired' as const, hotelId: h.hotel.id, bookingReference: h.reference, source: 'job:holds.sweep', dedupeKey: `hold_expired:${group}` }
    demoNotifyGuest(tried[0]!.userId ?? h.userId, { ...base, title: 'Hold expired', link: '/hotels',
      body: `Your hold at ${h.hotel.name} for ${stay} ran out before payment finished. Nothing was charged; book again to choose rooms.` })
    demoNotifyStaff({ ...base, title: 'Hold expired before payment', link: '/dashboard/bookings',
      body: `${h.reference} at ${h.hotel.name}, ${stay}: the guest started paying but the hold ran out.` })
  }
}

/** Deleting a demo account: its bookings stay (the desk still lists them), unlinked from the account. */
export function demoUnlinkBookings(userId: string) {
  writeDemoConfirmations(readDemoConfirmations().map((c) => (c.userId === userId ? { ...c, userId: null } : c)))
  writeDemoPayments(readDemoPayments().map((p) => (p.userId === userId ? { ...p, userId: null } : p)))
}

/* ---------------------------------------------------------------- supabase (via the Edge Function) */

type Numeric = number | string
/** Postgres numerics can arrive as strings; the UI works in numbers. */
function holdFromServer<T extends Hold>(h: T): T {
  const n = (v: Numeric) => Number(v)
  return {
    ...h, roomTotal: n(h.roomTotal), childFees: n(h.childFees), servicesTotal: n(h.servicesTotal), taxTotal: n(h.taxTotal), total: n(h.total),
    roomType: { ...h.roomType, basePrice: n(h.roomType.basePrice) },
  }
}

export function confirmationFromServer(b: BookingConfirmation): BookingConfirmation {
  const n = (v: unknown) => Number(v)
  return {
    ...b, roomTotal: n(b.roomTotal), childFees: n(b.childFees), servicesTotal: n(b.servicesTotal), taxTotal: n(b.taxTotal), total: n(b.total),
    services: b.services.map((l) => ({ ...l, unitPrice: n(l.unitPrice), total: n(l.total) })),
    refunds: (b.refunds ?? []).map((r) => ({ ...r, amount: n(r.amount) })),
    cancellation: b.cancellation && { ...b.cancellation, refundAmountNow: n(b.cancellation.refundAmountNow) },
  }
}

const clientQuery = () => `clientId=${encodeURIComponent(browserClientId())}`

const supabaseHolds: HoldApi = {
  async create(req) {
    const hold = await fetchAPI<Hold & { released: ReleasedHold[] }>('/holds', {
      method: 'POST', body: { ...req, clientId: browserClientId() }, token: await customerAuth.token(),
    })
    return holdFromServer(hold)
  },
  async get(group) {
    return holdFromServer(await fetchAPI<Hold>(`/holds/${group}?${clientQuery()}`, { token: await customerAuth.token() }))
  },
  async release(group) {
    return (await fetchAPI<{ released: ReleasedHold[] }>(`/holds/${group}?${clientQuery()}`, { method: 'DELETE', token: await customerAuth.token() })).released
  },
  async checkout(group, req) {
    // The browser id goes along even when signed in, so a hold made before signing in is found.
    return confirmationFromServer(await fetchAPI<BookingConfirmation>(`/holds/${group}/checkout`, {
      method: 'POST', body: { ...req, clientId: browserClientId() }, token: await customerAuth.token(),
    }))
  },
  async paymentMode() {
    return (await fetchAPI<{ onlinePayment?: OnlinePaymentMode }>('/config')).onlinePayment ?? null
  },
  async startPayment(group, req) {
    const res = await fetchAPI<PaymentStart | { alreadyConfirmed: true; booking: BookingConfirmation }>(`/holds/${group}/payments`, {
      method: 'POST', body: { ...req, clientId: browserClientId() }, token: await customerAuth.token(),
    })
    if ('alreadyConfirmed' in res && res.alreadyConfirmed) return { alreadyConfirmed: true, booking: confirmationFromServer(res.booking) }
    const { alreadyConfirmed: _, ...p } = res as PaymentStart & { alreadyConfirmed?: boolean }
    return { ...p, amount: Number(p.amount) }
  },
  async verifyPayment(reference, outcome) {
    const res = await fetchAPI<PaymentResult>(`/payments/${encodeURIComponent(reference)}/verify`, {
      method: 'POST', body: { clientId: browserClientId(), ...(outcome ? { outcome } : {}) }, token: await customerAuth.token(),
    })
    return res.status === 'paid' ? { ...res, booking: confirmationFromServer(res.booking) } : res
  },
  async findBooking(reference, email) {
    // The email goes in the body, never in a URL.
    return confirmationFromServer(await fetchAPI<BookingConfirmation>('/bookings/lookup', {
      method: 'POST', readOnly: true, body: { reference: reference.trim(), ...(email?.trim() ? { email: email.trim() } : {}) }, token: await customerAuth.token(),
    }))
  },
  async cancelBooking(reference, email) {
    // The email goes in the body, never in a URL.
    return confirmationFromServer(await fetchAPI<BookingConfirmation>(`/bookings/${encodeURIComponent(reference.trim().toUpperCase())}/cancel`, {
      method: 'POST', body: email?.trim() ? { email: email.trim() } : {}, token: await customerAuth.token(),
    }))
  },
  // The token goes in the body, never in a URL (it came to the page in the fragment).
  async openBookingLink(token) {
    return confirmationFromServer(await fetchAPI<BookingConfirmation>('/bookings/manage', { method: 'POST', readOnly: true, body: { token } }))
  },
  async cancelBookingByLink(token) {
    return confirmationFromServer(await fetchAPI<BookingConfirmation>('/bookings/manage/cancel', { method: 'POST', body: { token } }))
  },
  async holdMinutes() {
    return (await fetchAPI<{ holdMinutes: number }>('/config')).holdMinutes
  },
  async setHoldMinutes(minutes) {
    const token = await staffAuth.token()
    if (!token) throw new ApiRequestError(401, 'Your staff session has expired. Sign in again to change settings.')
    return (await fetchAPI<{ holdMinutes: number }>('/admin/config', { method: 'PATCH', body: { holdMinutes: minutes }, token })).holdMinutes
  },
}

const backend: HoldApi = isSupabaseConfigured ? supabaseHolds : localHolds

/* A hotel seen through its private link: Reserve opens the booking page with both payment choices off, so it can't be
 * finished. The "hold" is only this tab's note of the dates; nothing reaches the server and no room is taken. */
const PRIVATE_HOLD_KEY = 'roomsville:private-hold'
const PRIVATE_MINUTES = 15
interface PrivateHold { group: string; until: number; req: HoldRequest }

function readPrivateHold(group: string): PrivateHold | null {
  try {
    const h = JSON.parse(sessionStorage.getItem(PRIVATE_HOLD_KEY) ?? 'null') as PrivateHold | null
    return h?.group === group ? h : null
  } catch { return null }
}

async function privateHold({ group, until, req }: PrivateHold): Promise<Hold | null> {
  const hotel = (await privateSite())?.hotel
  const type = hotel?.roomTypes.find((t) => t.id === req.roomTypeId)
  if (!hotel || !type) return null
  const secondsLeft = Math.floor((until - Date.now()) / 1000)
  if (secondsLeft <= 0) throw new ApiRequestError(410, 'This hold has expired')
  const price = await publicApi.quote({ ...req, services: [] })
  return {
    holdGroup: group, status: 'held', expiresAt: new Date(until).toISOString(), secondsLeft, holdMinutes: PRIVATE_MINUTES, references: ['EXAMPLE'],
    hotel: { id: hotel.id, slug: hotel.slug, name: hotel.name, city: hotel.city, currency: hotel.currency },
    roomType: { id: type.id, name: type.name, basePrice: Number(type.basePrice) },
    checkIn: req.checkIn, checkOut: req.checkOut, rooms: req.rooms, adults: req.adults, children: req.childAges.length, childAges: req.childAges,
    roomTotal: price.roomTotal, childFees: price.childFees, servicesTotal: 0, taxTotal: price.taxTotal, total: price.total,
    currency: hotel.currency, paymentOptions: { payAtHotel: false, online: false },
  }
}

export const holdApi: HoldApi = {
  ...backend,
  async create(req) {
    const note: PrivateHold = { group: crypto.randomUUID(), until: Date.now() + PRIVATE_MINUTES * 60_000, req }
    const hold = await privateHold(note)
    if (!hold) return backend.create(req)
    sessionStorage.setItem(PRIVATE_HOLD_KEY, JSON.stringify(note))
    return { ...hold, released: [] }
  },
  async get(group) {
    const note = readPrivateHold(group)
    return (note && await privateHold(note)) ?? backend.get(group)
  },
  async release(group) {
    if (!readPrivateHold(group)) return backend.release(group)
    sessionStorage.removeItem(PRIVATE_HOLD_KEY)
    return []
  },
}

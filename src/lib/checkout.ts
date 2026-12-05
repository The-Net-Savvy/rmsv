/**
 * Checkout state that lives in this tab (sessionStorage): the half-filled form for each hold, the
 * email a confirmation was booked with (so it opens without asking), and which holds are booked.
 */
import type { CheckoutGuest } from './types'

export interface CheckoutDraft {
  guest: CheckoutGuest
  extras: Record<string, number> // serviceId → quantity
  specialRequests: string
}

const draftKey = (group: string) => `roomsville:checkout:${group}`
const emailKey = (reference: string) => `roomsville:booking-email:${reference.toUpperCase()}`
const bookedKey = (group: string) => `roomsville:booked:${group}`

function read<T>(key: string): T | null {
  try { return JSON.parse(sessionStorage.getItem(key) ?? 'null') as T | null } catch { return null }
}
function write(key: string, value: unknown) {
  try { sessionStorage.setItem(key, JSON.stringify(value)) } catch { /* storage full or blocked: the form still works */ }
}

export const loadDraft = (group: string) => read<CheckoutDraft>(draftKey(group))
export const saveDraft = (group: string, draft: CheckoutDraft) => write(draftKey(group), draft)
export function clearDraft(group: string) {
  try { sessionStorage.removeItem(draftKey(group)) } catch { /* ignore */ }
}

/** After checkout: remember the booking so its confirmation opens without asking for the email again. */
export function rememberBooking(group: string, reference: string, email: string) {
  write(emailKey(reference), email)
  write(bookedKey(group), reference)
}
export const bookingEmail = (reference: string) => read<string>(emailKey(reference))
/** The booking a hold turned into, if this tab checked it out. */
export const bookedReference = (group: string) => read<string>(bookedKey(group))

/** After a lookup by reference + email: open that confirmation again in this tab without asking. */
export const rememberBookingEmail = (reference: string, email: string) => write(emailKey(reference), email.trim().toLowerCase())

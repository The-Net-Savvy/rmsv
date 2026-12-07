/**
 * The guest's own area (Stage 11): their bookings, payments, saved cards, emails, and deleting the account.
 * Same pattern as api.ts: the Edge Function (as the guest, so RLS scopes everything), or demo mode over
 * localStorage. Only bookings made while signed in belong to the account; nothing is matched by email.
 */
import { queryOptions } from '@tanstack/react-query'
import { latency } from './api'
import { customerAuth } from './auth'
import { forgetDemoCards, readDemoCards, writeDemoCards } from './demo-cards'
import { confirmationFromServer, demoMyBookings, demoMyEmails, demoMyTransactions, demoUnlinkBookings } from './hold'
import { ApiRequestError, fetchAPI } from './http'
import { isSupabaseConfigured } from './supabase'
import type { BookingConfirmation, DeletionBlocker, Notifications, SavedCard, SavedCards, SentEmail, Transaction } from './types'

export interface AccountApi {
  bookings(): Promise<BookingConfirmation[]>
  transactions(): Promise<Transaction[]>
  notifications(): Promise<Notifications>
  cards(): Promise<SavedCards>
  setDefaultCard(id: string): Promise<SavedCards>
  removeCard(id: string): Promise<SavedCards>
  /** Upcoming or current stays: the account can't be deleted while there are any. */
  deletionBlockers(): Promise<DeletionBlocker[]>
  /** Deletes the login, profile, wishlist and saved cards; bookings stay with the hotels. Signs out. */
  deleteAccount(confirmEmail: string): Promise<void>
}

function signedIn() {
  const user = customerAuth.user
  if (!user || user.role !== 'user') throw new ApiRequestError(401, 'Your session has ended. Sign in again to see your account.')
  return user
}

async function token() {
  const t = await customerAuth.token()
  if (!t) throw new ApiRequestError(401, 'Your session has expired. Sign in again.')
  return t
}

const today = () => new Date().toISOString().slice(0, 10)

/* ---------------------------------------------------------------- demo */

const localAccount: AccountApi = {
  async bookings() { return latency(demoMyBookings(signedIn().id)) },
  async transactions() { return latency(demoMyTransactions(signedIn().id)) },
  async notifications() { return latency({ emails: demoMyEmails(signedIn().id), emailMode: 'log' as const }) },
  async cards() { return latency(readDemoCards(signedIn().id)) },
  async setDefaultCard(id) {
    const user = signedIn()
    const cards = readDemoCards(user.id)
    if (!cards.items.some((c) => c.id === id)) throw new ApiRequestError(404, 'That card is not saved on this account')
    const next = { ...cards, defaultId: id }
    writeDemoCards(user.id, next)
    return latency(next)
  },
  async removeCard(id) {
    const user = signedIn()
    const cards = readDemoCards(user.id)
    if (!cards.items.some((c) => c.id === id)) throw new ApiRequestError(404, 'Card not found (it may already have been removed)')
    const items = cards.items.filter((c) => c.id !== id)
    // As in Postgres: removing the default makes the most recently used remaining card the default.
    const defaultId = cards.defaultId === id ? ([...items].sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt))[0]?.id ?? null) : cards.defaultId
    writeDemoCards(user.id, { items, defaultId })
    return latency({ items, defaultId })
  },
  async deletionBlockers() {
    const user = signedIn()
    return latency(demoMyBookings(user.id)
      .filter((b) => b.status === 'confirmed' && b.checkOut > today())
      .map((b) => ({ reference: b.reference, hotelName: b.hotel.name, checkIn: b.checkIn, checkOut: b.checkOut })))
  },
  async deleteAccount(confirmEmail) {
    const user = signedIn()
    if (!confirmEmail.trim()) throw new ApiRequestError(400, 'Type your email address to confirm')
    if (confirmEmail.trim().toLowerCase() !== user.email.toLowerCase()) throw new ApiRequestError(400, "That isn't this account's email address, so nothing was deleted")
    const blockers = await localAccount.deletionBlockers()
    if (blockers.length) {
      const b = blockers[0]!
      throw new ApiRequestError(409, `This account has ${blockers.length === 1 ? 'an upcoming stay' : `${blockers.length} upcoming stays`} (${b.reference} at ${b.hotelName}): ` +
        'cancel it or wait until it ends before deleting the account')
    }
    demoUnlinkBookings(user.id)
    forgetDemoCards(user.id)
    try { localStorage.removeItem(`roomsville:wishlist:${user.id}`) } catch { /* storage blocked */ }
    await customerAuth.deleteAccount(confirmEmail)
  },
}

/* ---------------------------------------------------------------- supabase (via the Edge Function) */

const n = (v: unknown) => Number(v)

const supabaseAccount: AccountApi = {
  async bookings() {
    const res = await fetchAPI<{ items: BookingConfirmation[] }>('/me/bookings', { token: await token() })
    return res.items.map(confirmationFromServer)
  },
  async transactions() {
    const res = await fetchAPI<{ items: Transaction[] }>('/me/transactions', { token: await token() })
    return res.items.map((t) => ({ ...t, amount: n(t.amount) }))
  },
  async notifications() {
    const res = await fetchAPI<Notifications>('/me/notifications', { token: await token() })
    return { ...res, emails: res.emails.map((e: SentEmail) => ({ ...e, amount: e.amount == null ? null : n(e.amount) })) }
  },
  async cards() {
    return fetchAPI<SavedCards>('/me/payment-methods', { token: await token() })
  },
  async setDefaultCard(id) {
    await customerAuth.updateAccount({ defaultPaymentMethodId: id })
    return supabaseAccount.cards()
  },
  async removeCard(id) {
    const t = await token()
    await fetchAPI<{ removed: string; defaultId: string | null }>(`/me/payment-methods/${encodeURIComponent(id)}`, { method: 'DELETE', token: t })
    return supabaseAccount.cards()
  },
  async deletionBlockers() {
    return (await fetchAPI<{ blockers: DeletionBlocker[] }>('/me/deletion', { token: await token() })).blockers
  },
  async deleteAccount(confirmEmail) {
    await customerAuth.deleteAccount(confirmEmail)
  },
}

export const accountApi: AccountApi = isSupabaseConfigured ? supabaseAccount : localAccount

/* ---------------------------------------------------------------- queries */

/** Keyed by the account, so another guest signing in on this browser never sees the last one's data. */
export const accountKey = (userId: string | undefined) => ['account', userId ?? 'none'] as const

export const myBookingsQuery = (userId: string | undefined) => queryOptions({
  queryKey: [...accountKey(userId), 'bookings'], queryFn: () => accountApi.bookings(),
})
export const myTransactionsQuery = (userId: string | undefined) => queryOptions({
  queryKey: [...accountKey(userId), 'transactions'], queryFn: () => accountApi.transactions(),
})
export const myNotificationsQuery = (userId: string | undefined) => queryOptions({
  queryKey: [...accountKey(userId), 'notifications'], queryFn: () => accountApi.notifications(),
})
export const myCardsQuery = (userId: string | undefined) => queryOptions({
  queryKey: [...accountKey(userId), 'cards'], queryFn: () => accountApi.cards(),
})
export const deletionBlockersQuery = (userId: string | undefined) => queryOptions({
  queryKey: [...accountKey(userId), 'deletion'], queryFn: () => accountApi.deletionBlockers(),
})

export const cardLabel = (c: SavedCard) => `${c.brand.charAt(0).toUpperCase()}${c.brand.slice(1)} •••• ${c.last4}`
export const cardExpired = (c: SavedCard, now = new Date()) =>
  c.expYear < now.getUTCFullYear() || (c.expYear === now.getUTCFullYear() && c.expMonth < now.getUTCMonth() + 1)

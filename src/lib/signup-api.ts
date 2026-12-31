/**
 * Owner self-signup (Stage 18.4). With Supabase the Edge Function (`POST /signup/owner`) checks the details
 * and signs the owner up; Postgres then creates the organization, the pending property and the owner
 * membership in the same transaction, and Supabase Auth sends the confirmation email.
 * In demo mode the property is added (inactive) to the demo catalogue and the email is logged.
 */
import { latency } from './api'
import { readDemoSettings } from './demo-admin'
import { demoAddPendingHotel, demoCatalog } from './content-api'
import { demoRecordOrganization } from './platform-api'
import { logDemoEmail } from './hold'
import { ApiRequestError, fetchAPI } from './http'
import { isSupabaseConfigured } from './supabase'

import type { PropertyType } from './types'
import { RESERVED_SLUGS } from './tenant'
export { RESERVED_SLUGS }

export type SlugReason = 'invalid' | 'reserved' | 'taken'
export const SLUG_MESSAGE: Record<SlugReason, string> = {
  invalid: 'The address must be 3–63 lowercase letters, numbers and single hyphens',
  reserved: 'That address is reserved: choose another',
  taken: 'That address is already taken: choose another',
}

/** A property name as an address: "Sunrise Lekki!" → "sunrise-lekki". */
export const toSlug = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '')

/** The same shape rules as Postgres (app.slug_problem), without the "taken" check. */
export function slugShapeProblem(slug: string): SlugReason | null {
  if (slug.length < 3 || slug.length > 63 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return 'invalid'
  if (RESERVED_SLUGS.includes(slug)) return 'reserved'
  return null
}

export interface SlugCheck { slug: string; available: boolean; reason: SlugReason | null; message: string | null }

export async function checkSlug(slug: string, signal?: AbortSignal): Promise<SlugCheck> {
  const shape = slugShapeProblem(slug)
  if (shape) return { slug, available: false, reason: shape, message: SLUG_MESSAGE[shape] }
  if (isSupabaseConfigured) return fetchAPI<SlugCheck>(`/signup/slug/${encodeURIComponent(slug)}`, { signal, timeoutMs: 8000 })
  await latency(null)
  const taken = demoCatalog().hotels.some((h) => h.slug === slug)
  return { slug, available: !taken, reason: taken ? 'taken' : null, message: taken ? SLUG_MESSAGE.taken : null }
}

export interface OwnerSignupInput {
  fullName: string
  email: string
  password: string
  organizationName: string
  propertyName: string
  slug: string
  city: string
  country: string
  phone: string
  currency: string
  propertyType: PropertyType
}

/** The form's own checks, so the owner hears about a problem before anything is sent. */
export function validateOwnerSignup(f: OwnerSignupInput): string | null {
  if (!f.fullName.trim()) return 'Enter your name.'
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) return 'Enter a valid email address.'
  if (f.password.length < 8) return 'The password must be at least 8 characters.'
  if (f.password.length > 72) return 'The password must be at most 72 characters.'
  if (!f.propertyName.trim()) return 'Enter the property name.'
  const shape = slugShapeProblem(f.slug)
  if (shape) return `${SLUG_MESSAGE[shape]}.`
  if (!f.city.trim() || !f.country.trim()) return "Enter the property's city and country."
  if (!/^[A-Z]{3}$/.test(f.currency)) return 'Choose a currency.'
  return null
}

/** Stage 18.6: may owners sign up here? Off on a single hotel group's own site (platform setting owner_signup). */
export async function ownerSignupOpen(): Promise<boolean> {
  if (!isSupabaseConfigured) return readDemoSettings().ownerSignup !== 'off'
  return (await fetchAPI<{ ownerSignup?: boolean }>('/config', { timeoutMs: 8000 })).ownerSignup !== false
}

export interface OwnerSignupResult { email: string; slug: string; needsConfirmation: boolean }

export async function signUpOwner(f: OwnerSignupInput): Promise<OwnerSignupResult> {
  const body = {
    email: f.email.trim(), password: f.password, fullName: f.fullName.trim(), organizationName: f.organizationName.trim() || null,
    propertyName: f.propertyName.trim(), slug: f.slug, city: f.city.trim(), country: f.country.trim(),
    phone: f.phone.trim() || null, currency: f.currency, propertyType: f.propertyType,
  }
  if (isSupabaseConfigured) {
    try {
      return await fetchAPI<OwnerSignupResult>('/signup/owner', { method: 'POST', body, timeoutMs: 20000 })
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 0) throw new Error("Can't reach Roomsville. Check your connection and try again.")
      throw err
    }
  }
  await latency(null)
  if (readDemoSettings().ownerSignup === 'off') throw new ApiRequestError(403, 'Sign-ups are closed on this site')
  if (demoCatalog().hotels.some((h) => h.slug === body.slug)) throw new ApiRequestError(409, 'That address is already taken: choose another')
  const organizationId = demoRecordOrganization({ name: body.organizationName ?? body.propertyName, ownerName: body.fullName, ownerEmail: body.email })
  demoAddPendingHotel({ name: body.propertyName, slug: body.slug, city: body.city, country: body.country, currency: body.currency, propertyType: body.propertyType, organizationId })
  logDemoEmail(body.email, 'Confirm your email to finish signing up', [
    `Hi ${body.fullName},`, '',
    `Thanks for signing up ${body.propertyName} (${body.organizationName ?? body.propertyName}).`,
    'Confirm your email to sign in. Your property stays pending until Roomsville approves it.', '',
    `Sign in: ${location.origin}/admin/login?verified=1`,
  ])
  return { email: body.email, slug: body.slug, needsConfirmation: true }
}

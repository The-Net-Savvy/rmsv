/**
 * Stage 18.3: what the signed-in staff member may do, from their role at each hotel (GET /me). Used only to
 * show or hide controls: Postgres enforces every rule (app.manages_hotel, app.edits_hotel, admin_earnings).
 *
 *   main admin (super admin)  everything
 *   owner                     everything in their organization, including the team
 *   manager                   everything in their properties except the team
 *   front desk                bookings, check-in and out, desk bookings, payments and guests; no prices,
 *                             rooms, photos, settings, reviews or earnings
 *   website                   the property's own booking site (Website card) and nothing else
 */
import { useStaffAuth } from './auth'
import { isShortletPlan, orgHas, type PlanFeature } from './plans'
import { wordsFor, type PropertyWords } from './property-types'
import type { ContentHotel, OrgRole, SessionUser } from './types'

export const ORG_ROLE_LABEL: Record<OrgRole, string> = { owner: 'Owner', manager: 'Manager', front_desk: 'Front desk', website: 'Website manager' }
const EDITS: readonly OrgRole[] = ['owner', 'manager']
const SITE_EDITS: readonly OrgRole[] = ['owner', 'manager', 'website']

export interface StaffPermissions {
  isSuperAdmin: boolean
  /** Their role at this hotel (owner for the super admin), or null if they don't work there. */
  roleAt(hotelId: string): OrgRole | null
  /** May they change this hotel's details, rooms, prices, services, photos, settings and reviews? */
  canEditHotel(hotelId: string): boolean
  /** Owner or manager of at least one hotel. */
  canEditAnyHotel: boolean
  /** Earnings: owner or manager of every hotel they work on. */
  canSeeEarnings: boolean
  /** Owner of at least one organization, or the super admin. */
  canManageTeam: boolean
  /** May they change this hotel's own booking site (Website card)? Owners, managers and website managers. */
  canEditSite(hotelId: string): boolean
  /** Website manager at this hotel: they see only its Website card. */
  websiteOnlyAt(hotelId: string): boolean
  /** Everything they manage is a shortlet (never for the super admin): the dashboard then speaks of units. */
  shortlet: boolean
  words: PropertyWords
  /** Does their plan include this? With a hotel, that hotel's organization; without, any of theirs. Postgres enforces it (app.hotel_has). */
  has(feature: PlanFeature, hotel?: Pick<ContentHotel, 'organizationId'> | null): boolean
  /** Website manager everywhere they work: the dashboard shows only their hotels' websites. */
  websiteOnly: boolean
}

export function permissionsFor(user: SessionUser | null): StaffPermissions {
  const isSuperAdmin = user?.role === 'main_admin'
  // Older sessions (and demo staff) have no role map: hotel admins then count as managers of their hotels.
  const roles: Record<string, OrgRole> | null = isSuperAdmin ? null
    : user?.hotelRoles ?? Object.fromEntries((user?.hotelIds ?? []).map((id) => [id, 'manager' as OrgRole]))
  const roleAt = (hotelId: string): OrgRole | null => (roles === null ? 'owner' : roles[hotelId] ?? null)
  const list = roles === null ? [] : Object.values(roles)
  const orgs = user?.organizations ?? []
  const shortlet = !isSuperAdmin && orgs.length > 0 && orgs.every((o) => o.shortlet ?? isShortletPlan(o.plan))
  return {
    isSuperAdmin,
    roleAt,
    canEditHotel: (hotelId) => EDITS.includes(roleAt(hotelId) as OrgRole),
    canEditAnyHotel: isSuperAdmin || list.some((r) => EDITS.includes(r)),
    canSeeEarnings: isSuperAdmin || (list.length > 0 && list.every((r) => EDITS.includes(r))),
    canManageTeam: isSuperAdmin || (user?.organizations ?? []).some((o) => o.role === 'owner'),
    canEditSite: (hotelId) => SITE_EDITS.includes(roleAt(hotelId) as OrgRole),
    websiteOnlyAt: (hotelId) => roleAt(hotelId) === 'website',
    shortlet,
    words: wordsFor(shortlet ? 'shortlet' : 'hotel'),
    has: (feature, hotel) => {
      if (isSuperAdmin || !orgs.length) return true
      const own = orgs.find((o) => o.id === hotel?.organizationId)
      return own ? orgHas(own, feature) : orgs.some((o) => orgHas(o, feature))
    },
    websiteOnly: list.length > 0 && list.every((r) => r === 'website'),
  }
}

export const useStaffPermissions = () => permissionsFor(useStaffAuth().user)

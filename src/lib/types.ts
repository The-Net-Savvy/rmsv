import type { PriceBreakdown } from './pricing'
export type RoomCategory = 'suite' | 'deluxe' | 'standard' | 'villa'
export type RoomStatus = 'available' | 'maintenance'
export type BookingStatus = 'pending' | 'confirmed' | 'checked_in' | 'checked_out' | 'cancelled'
export type GuestTier = 'member' | 'superstar'

export interface Room {
  id: string
  name: string
  location: string
  category: RoomCategory
  price: number
  /** ISO code of the hotel's currency; missing = USD (demo rooms saved before Stage 10). */
  currency?: string
  rating: number
  capacity: number
  image: string
  gallery: string[]
  description: string
  facilities: string[]
  status: RoomStatus
  /** Under maintenance until this date (YYYY-MM-DD); null = no date set. */
  reopensOn?: string | null
  /** Supabase mode: the hotel and door number this physical room belongs to. */
  hotelName?: string
  roomNumber?: string
  /** The room type and hotel this unit belongs to (demo mode: the room is its own type). */
  roomTypeId?: string
  hotelId?: string
  floor?: number | null
  /** Stage 18.12: a sample room nobody has checked yet (demo mode: a sample room type). */
  isSample?: boolean
  /** false = switched off: not offered to guests or the desk. Missing = on. */
  isActive?: boolean
  bedrooms?: number | null
  bathrooms?: number | null
  /** Free-text bed layout, e.g. "1 king bed". Null → derived from capacity. */
  beds: string | null
  /** "HH:MM" (24h). Null → house default. */
  checkInTime: string | null
  checkOutTime: string | null
  createdAt: string
}

export const DEFAULT_CHECK_IN = '15:00'
export const DEFAULT_CHECK_OUT = '11:00'

export const BED_PRESETS = [
  '1 king bed',
  '1 queen bed',
  '2 single beds',
  '1 king + 1 single',
  '2 king beds',
  '2 king beds + 1 single',
]

export interface Guest {
  id: string
  fullName: string
  email: string
  phone: string | null
  tier: GuestTier
  createdAt: string
  /** false = contact details from a booking made without an account. */
  registered?: boolean
  addressLine?: string | null
  city?: string | null
  state?: string | null
  postalCode?: string | null
  country?: string | null
}

export interface Booking {
  id: string
  roomId: string
  guestId: string
  checkIn: string // YYYY-MM-DD
  checkOut: string // YYYY-MM-DD (exclusive)
  status: BookingStatus
  total: number
  /** The hotel's currency at booking time; missing = USD. */
  currency?: string
  paymentStatus?: PaymentStatus
  paymentMethod?: PaymentMethod | null
  /** Reserved online to pay at the property: the hotel confirms it by then, or its rooms are released. */
  confirmBy?: string | null
  notes: string | null
  createdAt: string
  /** Human-friendly reference, e.g. RV-1A2B3C4D (Supabase mode). */
  reference?: string
  /** Demo mode only: the price parts quoted when the booking was made (desk bookings). */
  priceParts?: { nightlyRate: number; roomTotal: number; childFees: number; servicesTotal: number; taxTotal: number; adults: number; childAges: number[] }
}

export interface BookingWithRelations extends Booking {
  room: Room
  guest: Guest
}

/* Desk lists (Stage 17): searched, counted and paged by the backend, never in the page. */

/** An amount per currency; currencies are never added together (show with moneyTotals). */
export interface CurrencyAmount { currency: string; amount: number }
/** `to_confirm`: reserved without paying (or an old bank transfer), waiting for the desk to call the guest. */
export type BookingFilter = 'to_confirm' | 'upcoming' | 'in_house' | 'past' | 'cancelled' | 'all'
export interface BookingSearch {
  /** `scheduled`: a room's stays from today on that aren't cancelled. */
  filter?: BookingFilter | 'scheduled'
  q?: string
  hotelId?: string
  roomId?: string
  from?: string
  to?: string
  page?: number
  pageSize?: number
}
export interface BookingPage {
  items: BookingWithRelations[]
  total: number
  page: number
  pageSize: number
  /** How many match on every tab. */
  counts: { all: number; toConfirm: number; upcoming: number; inHouse: number; past: number; cancelled: number }
  /** What the upcoming and in-house ones are worth. */
  booked: CurrencyAmount[]
  hotels: { id: string; name: string }[]
}
export interface GuestSearch { q?: string; page?: number; pageSize?: number }
export interface GuestWithStays extends Guest { stays: number; lastStay: string | null; spent: CurrencyAmount[] }
export interface GuestPage {
  items: GuestWithStays[]
  total: number
  page: number
  pageSize: number
  summary: { guests: number; superstars: number; inHouse: number; lifetime: CurrencyAmount[] }
}
export interface DeskOverview {
  inHouse: number
  arrivals: number
  departures: number
  /** The first 40 of each; the counts above are complete. */
  arriving: BookingWithRelations[]
  departing: BookingWithRelations[]
  recent: BookingWithRelations[]
  /** Booked value of stays that check in this month. */
  month: CurrencyAmount[]
  /** Rooms taken on each of the next 14 nights, today first. */
  occupancy: { date: string; rooms: number }[]
}

export type NewRoom = Omit<Room, 'id' | 'createdAt'>
export type NewGuest = Pick<Guest, 'fullName' | 'email' | 'phone' | 'tier'>
export interface NewBooking {
  roomId: string
  guestId: string
  checkIn: string
  checkOut: string
  notes?: string
}

export const CATEGORIES: { value: RoomCategory; label: string }[] = [
  { value: 'suite', label: 'Suites' },
  { value: 'deluxe', label: 'Deluxe' },
  { value: 'villa', label: 'Villas' },
  { value: 'standard', label: 'Standard' },
]

export const STATUS_LABEL: Record<BookingStatus, string> = {
  pending: 'Pending',
  confirmed: 'Confirmed',
  checked_in: 'Checked in',
  checked_out: 'Checked out',
  cancelled: 'Cancelled',
}

/* ------------------------------------------------------------------ accounts (Stage 4) */

export type Role = 'user' | 'main_admin' | 'hotel_admin'
export const isStaffRole = (r: Role | null | undefined) => r === 'main_admin' || r === 'hotel_admin'

/** A customer's profile (public.users), as the API returns it. */
export interface Profile {
  fullName: string
  email?: string
  phone: string | null
  addressLine: string | null
  city: string | null
  state: string | null
  postalCode: string | null
  country: string | null
  tier?: GuestTier
  /** Stage 11: saved on the account (users.settings). */
  settings?: UserSettings
  /** Stage 11: the default saved card (users.default_payment_method_id). */
  defaultPaymentMethodId?: string | null
}
export type ProfilePatch = Partial<Omit<Profile, 'email' | 'tier' | 'settings' | 'defaultPaymentMethodId'>>

/* ------------------------------------------------------------ guest area (Stage 11) */

export type ThemeSetting = 'system' | 'light' | 'dark'
export interface UserSettings {
  theme?: ThemeSetting
  marketingEmails?: boolean
  tripReminders?: boolean
}
export const DEFAULT_SETTINGS: Required<UserSettings> = { theme: 'system', marketingEmails: false, tripReminders: true }

/** A card kept after a successful online payment. Never the card number or Paystack's authorization code. */
export interface SavedCard {
  id: string
  provider: 'paystack' | 'simulated'
  brand: string
  last4: string
  expMonth: number
  expYear: number
  bank: string | null
  createdAt: string
  lastUsedAt: string
}
export interface SavedCards { items: SavedCard[]; defaultId: string | null }

/** One ledger row for the guest's bookings: a payment (positive) or a refund (negative). */
export interface Transaction {
  id: string
  kind: 'payment' | 'refund'
  amount: number
  currency: string
  provider: 'paystack' | 'simulated'
  bookingReference: string
  paymentReference: string
  refundReference: string | null
  hotel: { id: string; slug: string; name: string }
  createdAt: string
}

export type SentEmailKind = 'booking_received' | 'booking_confirmed' | 'booking_cancelled' | 'refund_processed'
export interface SentEmail {
  id: string
  kind: SentEmailKind
  status: 'pending' | 'sending' | 'sent' | 'logged' | 'failed'
  bookingReference: string
  toEmail: string
  hotel: { id: string; slug: string; name: string }
  amount: number | null
  currency: string | null
  createdAt: string
  sentAt: string | null
}
export interface Notifications { emails: SentEmail[]; emailMode: 'resend' | 'log' }

/** A stay that stops the account being deleted. */
export interface DeletionBlocker { reference: string; hotelName: string; checkIn: string; checkOut: string }

export interface SessionUser {
  id: string
  email: string
  name: string
  role: Role
  /** Customer profile; null for staff. */
  profile: Profile | null
  /** Staff only: the hotels a hotel admin manages (null = all, for the main admin). */
  hotelIds: string[] | null
  /** Staff only (Stage 18.3): their role at each hotel they work on (null = owner of every hotel, for the main admin). */
  hotelRoles?: Record<string, OrgRole> | null
  /** Staff only: the organizations they belong to, with their role in each and (Stage 18.10) their trial. */
  organizations?: StaffOrganization[]
  isDemo: boolean
}

export interface RegisterInput {
  fullName: string
  email: string
  password: string
  phone: string
  addressLine: string
  city: string
  state: string | null
  postalCode: string | null
  country: string
}

/** GET /me */
export interface MeResponse {
  user: { id: string; email: string | null }
  role: Role | null
  profile: (Profile & { role?: Role }) | null
  hotelIds: string[] | null
  hotelRoles?: { hotelId: string; role: OrgRole }[] | null
  organizations?: StaffOrganization[] | null
}

/** Stage 18.10: an organization on a free trial is locked once trialEndsAt has passed, until it subscribes. */
export type Subscription = 'trial' | 'active'
export type PlanName = 'starter' | 'group' | 'basic' | 'business' | 'scale' | 'enterprise'
/** hotels.property_type. */
export type PropertyType = 'hotel' | 'shortlet' | 'guest_house' | 'hostel'
export interface StaffOrganization {
  id: string
  name: string
  role: OrgRole
  subscription?: Subscription
  trialEndsAt?: string | null
  plan?: PlanName | null
  /** Billing: the end of the paid time (null = no end, or not paid online). */
  paidUntil?: string | null
  locked?: boolean
  /** Every property is a shortlet: the dashboard then speaks of units, and Billing offers the shortlet plans. */
  shortlet?: boolean
}

/* ------------------------------------------------------------ staff API shapes (Stage 4) */

export interface AdminRoom {
  id: string
  hotelId: string
  roomNumber: string
  floor: number | null
  status: RoomStatus
  reopensOn: string | null
  isActive: boolean
  isSample?: boolean
  createdAt: string
  hotel: {
    id: string; slug: string; name: string; city: string; country: string; coverImage: string | null; starRating: number | null
    rating: number | null; isActive: boolean; currency: string; settings: { checkInTime: string; checkOutTime: string } | null
  }
  roomType: {
    id: string; name: string; description: string; basePrice: number; maxAdults: number; maxChildren: number
    beds: string | null; sizeSqm: number | null; bedrooms?: number | null; bathrooms?: number | null; images: string[]; amenities: string[]; isActive?: boolean
  }
}
export interface AdminGuest {
  id: string
  fullName: string
  email: string
  phone: string | null
  tier: GuestTier
  createdAt: string
  registered: boolean
  addressLine?: string | null
  city?: string | null
  state?: string | null
  postalCode?: string | null
  country?: string | null
}
export interface AdminBooking {
  id: string
  reference: string
  roomId: string
  guestId: string
  checkIn: string
  checkOut: string
  status: BookingStatus
  total: number
  currency: string
  paymentStatus: PaymentStatus
  paymentMethod: PaymentMethod | null
  notes: string | null
  createdAt: string
  checkedInAt: string | null
  checkedOutAt: string | null
  room: AdminRoom
  guest: AdminGuest
}

/* ------------------------------------------------------------ hotel content (Stage 5) */

export type ServicePricing = 'per_booking' | 'per_night' | 'per_guest' | 'per_guest_night'
export const SERVICE_PRICING_LABEL: Record<ServicePricing, string> = {
  per_booking: 'per stay', per_night: 'per night', per_guest: 'per guest', per_guest_night: 'per guest per night',
}

/** Per-hotel config: arrival/departure times, child age rules and policies. */
export interface HotelSettings {
  checkInTime: string // "HH:MM"
  checkOutTime: string
  infantMaxAge: number
  childMaxAge: number
  minCheckInAge: number
  cancellationPolicy: string
  houseRules: string
  petsAllowed: boolean
  smokingAllowed: boolean
  /** Per child per night, by age band: infant (≤ infantMaxAge), child (≤ childMaxAge), teen (older). */
  infantFee: number
  childFee: number
  teenFee: number
  /** Percent added to rooms + child fees + extras. */
  taxRate: number
  taxLabel: string
  /** How guests may pay (at least one stays on). Online also needs a currency Paystack charges. */
  acceptPayAtHotel: boolean
  acceptOnlinePayment: boolean
  /** Full refund until this many hours before check-in (0–720). */
  freeCancellationHours: number
  /** Percent refunded after the free window, until check-in (0–100). */
  lateCancellationRefundPercent: number
  extra: Record<string, unknown>
  updatedAt?: string
}
export type HotelSettingsPatch = Partial<Omit<HotelSettings, 'updatedAt'>>

/** A hotel's phone and social pages (its own site's footer and "Call to confirm"). Social links are https. */
export interface HotelContact {
  phone?: string | null
  facebookUrl?: string | null
  instagramUrl?: string | null
  xUrl?: string | null
  tiktokUrl?: string | null
  youtubeUrl?: string | null
}
export const SOCIAL_FIELDS = [
  ['facebookUrl', 'Facebook'], ['instagramUrl', 'Instagram'], ['xUrl', 'X (Twitter)'], ['tiktokUrl', 'TikTok'], ['youtubeUrl', 'YouTube'],
] as const satisfies readonly (readonly [keyof HotelContact, string])[]

export interface ContentHotel extends HotelContact {
  id: string
  slug: string
  name: string
  description: string
  address: string
  city: string
  country: string
  starRating: number | null
  coverImage: string | null
  /** The hotel's own logo on its booking site (an https link or its uploaded file's address); null = its name. */
  logoUrl?: string | null
  /** The logo is an uploaded file (remove it with removeLogo) rather than a link. */
  logoUploaded?: boolean
  isActive: boolean
  isFeatured: boolean
  /** ISO 4217: every price at this hotel is in it. Only the main admin changes it. */
  currency: string
  latitude: number | null
  longitude: number | null
  placeId: string | null
  formattedAddress: string | null
  /** Stage 18.5: a new property's setup wizard (null = set up before 18.5, or added already live). */
  setup?: HotelSetup | null
  minPrice?: number | null
  rating?: number | null
  reviewCount?: number
  settings: HotelSettings | null
  unitCount: number
  propertyType?: PropertyType
  /** Listed on Roomsville's marketplace while it is live. */
  onMarketplace?: boolean
  organizationId?: string
  /** On the detail endpoint: the property's own web address, if it asked for one. */
  customDomain?: CustomDomain | null
}
/** A property's own domain, without www. Connected by hand by the super admin. */
export interface CustomDomain { domain: string; status: 'requested' | 'connected'; connectedAt?: string | null }
export type HotelPatch = Partial<Pick<ContentHotel,
  'name' | 'description' | 'address' | 'city' | 'country' | 'starRating' | 'coverImage' | 'logoUrl' |
  'latitude' | 'longitude' | 'placeId' | 'formattedAddress' | 'isActive' | 'isFeatured' | 'currency' | 'propertyType' | 'onMarketplace'> & HotelContact>

export interface RoomPhoto {
  id: string
  url: string
  alt: string
  sortOrder: number
  /** true = uploaded to the room-images bucket; false = an external URL. */
  stored: boolean
}

export interface ContentRoomType {
  id: string
  name: string
  basePrice: number
  roomCount: number
  images: string[]
  photos: RoomPhoto[]
  description?: string
  maxAdults?: number
  maxChildren?: number
  beds?: string | null
  sizeSqm?: number | null
  bedrooms?: number | null
  bathrooms?: number | null
  isActive?: boolean
  /** Stage 18.12: added as sample data and not yet checked. */
  isSample?: boolean
}

export interface HotelService {
  id: string
  hotelId: string
  name: string
  description: string
  price: number
  pricing: ServicePricing
  isActive: boolean
  /** Stage 18.12: added as sample data and not yet checked. */
  isSample?: boolean
}
export type ServiceInput = Pick<HotelService, 'name' | 'description' | 'price' | 'pricing' | 'isActive'>

export interface Amenity {
  id: string
  code: string
  name: string
  icon: string
  scope: 'hotel' | 'room' | 'both'
  sortOrder: number
}
export type AmenityInput = Partial<Omit<Amenity, 'id'>> & { name: string }

/** Wizard steps: 1 details · 2 room types · 3 rooms · 4 prices · 5 policies · 6 review. */
export type SetupStep = 1 | 2 | 3 | 4 | 5 | 6
export interface SetupProblem { step: SetupStep; message: string }
/** Stage 18.1: where a property stands. Only the super admin moves it (18.8). */
export type PropertyStatus = 'pending' | 'active' | 'suspended'

/** Stage 18.8: the super-admin panel (GET /admin/platform). */
export interface PlatformProperty {
  id: string
  name: string
  slug: string
  city: string
  country: string
  status: PropertyStatus
  createdAt: string
  submittedAt: string | null
  /** What still stops a pending property going live (0 = ready). */
  problems: number
  rooms: number
  bookings30d: number
  upcoming: number
  lastChange: { to: PropertyStatus; from: PropertyStatus | null; reason: string | null; at: string } | null
  propertyType?: PropertyType
  customDomain?: CustomDomain | null
}
export interface PlatformOrganization {
  id: string
  name: string
  status: 'active' | 'suspended'
  isDefault: boolean
  createdAt: string
  owner: { id: string; email: string; name: string | null } | null
  members: number
  properties: PlatformProperty[]
  /** Stage 18.10 */
  subscription: Subscription
  plan: PlanName | null
  trialEndsAt: string | null
  subscribedAt: string | null
  /** Billing: end of the paid time (null = no end date). */
  paidUntil?: string | null
  removalHeldAt: string | null
  locked: boolean
}
/** A demo call an owner asked for (after sign-up). The super admin confirms a time, marks it done or cancels it. */
export type DemoRequestStatus = 'requested' | 'confirmed' | 'completed' | 'cancelled'
export interface DemoRequest {
  id: string
  organizationId: string
  organizationName: string | null
  requestedBy: string | null
  contactName: string
  contactEmail: string
  phone: string
  preferredTimes: string
  notes: string
  status: DemoRequestStatus
  scheduledAt: string | null
  meetingLink: string | null
  message: string
  cancelledBy: 'owner' | 'admin' | null
  createdAt: string
  updatedAt: string
}

export interface SubscriptionResult { id: string; subscription: Subscription; plan: PlanName | null; trialEndsAt: string | null; subscribedAt: string | null; locked: boolean }
export interface PlatformOverview {
  totals: {
    organizations: number
    newOrganizations30d: number
    properties: number
    pending: number
    awaitingReview: number
    active: number
    suspended: number
    bookings30d: number
    staff: number
    onTrial: number
    trialEnded: number
  }
  organizations: PlatformOrganization[]
}
export interface PropertyStatusResult { hotelId: string; status: PropertyStatus; isActive: boolean; reason: string | null }

/** Stage 18.6: what a property address shows (GET /site/:slug). */
export interface SiteStatus {
  slug: string
  name: string
  status: 'pending' | 'active' | 'suspended'
  /** Stage 18.10: free trial over */
  locked?: boolean
  /** The hotel's own logo (https link) for its booking site; null = show its name. */
  logoUrl?: string | null
  /** The organization's live properties, by name (this one included once it is live): Hotels (several) or Rooms (one). */
  properties?: PropertyLink[]
  /** The hotel's own main colour on its site, light and dark mode; null = Roomsville's. */
  brandColor?: string | null
  brandColorDark?: string | null
  propertyType?: PropertyType
  /** false: its plan has no website (Basic), so its address opens its marketplace page. */
  website?: boolean
}
export interface PropertyLink { slug: string; name: string; logoUrl: string | null }

export interface HotelSetup {
  step: SetupStep
  submittedAt: string | null
  /** On the detail endpoint: the hotel's status and what still stops it going live (empty = ready). */
  status?: 'pending' | 'active' | 'suspended'
  problems?: SetupProblem[]
  /** Stage 18.12: what is still sample data (a new property starts with some). */
  samples?: SampleCounts
}
export interface SampleCounts { roomTypes: number; rooms: number; services: number; policy: boolean }
export interface SampleResolution { action: 'keep' | 'remove'; roomTypes: number; rooms: number; services: number; policy: boolean; setup: HotelSetup | null }

export interface ContentHotelDetail extends Omit<ContentHotel, 'unitCount'> {
  roomTypes: ContentRoomType[]
  services: HotelService[]
  amenities: Amenity[]
}

export interface LookupItem {
  id: string
  listCode: string
  code: string
  label: string
  sortOrder: number
  isActive: boolean
  meta: Record<string, unknown>
}
export type LookupItemInput = Partial<Pick<LookupItem, 'code' | 'label' | 'sortOrder' | 'isActive'>>

export interface LookupList {
  code: string
  name: string
  description: string | null
  isSystem: boolean
  items: LookupItem[]
}

/* ------------------------------------------------------------ public browsing (Stage 6) */

/** A stay the guest is searching for. Dates are YYYY-MM-DD; checkOut is exclusive. */
export interface Stay {
  checkIn: string
  checkOut: string
  rooms: number
  adults: number
  children: number
  /** Age of each child (0–17), in order; drives child fees from Stage 7. */
  childAges?: number[]
}

export interface AmenityRef { id: string; code: string; name: string; icon: string }

export interface PublicHotel extends HotelContact {
  id: string
  slug: string
  name: string
  description: string
  address: string
  city: string
  country: string
  starRating: number | null
  coverImage: string | null
  isFeatured: boolean
  currency: string
  latitude: number | null
  longitude: number | null
  formattedAddress: string | null
  rating: number | null
  reviewCount: number
  /** Approved reviews per star (hotels_full.rating_counts). */
  ratingCounts?: RatingCounts
  minPrice: number | null
  maxPrice: number | null
  /** With a stay: free rooms that fit the party, across room types. */
  availableRooms?: number
  propertyType?: PropertyType
}

export interface PublicRoomType {
  id: string
  hotelId: string
  name: string
  description: string
  basePrice: number
  maxAdults: number
  maxChildren: number
  beds: string | null
  sizeSqm: number | null
  bedrooms?: number | null
  bathrooms?: number | null
  images: string[]
  amenities: AmenityRef[]
  roomCount: number
  /** With a stay: rooms of this type free for every night of it. */
  availableRooms?: number
  /** With a stay: one room of this type sleeps the party's share. */
  fitsParty?: boolean
  /** Average of this room type's approved reviews; null = no reviews yet (shown as new, 5.0). */
  rating?: number | null
  reviewCount?: number
}

export interface Review {
  id: string; rating: number; title: string; body: string; createdAt: string; author: string
  /** The room type the guest stayed in. */
  roomType?: { id: string; name: string } | null
}

/**
 * The words and photos of a hotel's own booking site, set by its owner or manager on the dashboard's Website card.
 * Every field is optional: an empty one falls back to the site's own words or the hotel's photos.
 */
export interface HotelSiteContent {
  heroEyebrow?: string; heroSubtitle?: string; heroImages?: string[]
  howTitle?: string; howText?: string
  storyLine1?: string; storyLine2?: string; storyLine3?: string; storyAside?: string; storyText?: string; storyImages?: string[]
  aboutTitle?: string; aboutLead?: string; aboutStory?: string; aboutImage?: string
  aboutRoomsTitle?: string; aboutRoomsText?: string; aboutRoomsImage?: string
  aboutFacilitiesText?: string; aboutFacilitiesImage?: string
  supportLabel?: string; locationImage?: string
  /** The site's main colour (#rrggbb): light mode, and an optional one for dark mode. */
  brandColor?: string; brandColorDark?: string
}
export type HotelSiteContentKey = keyof HotelSiteContent

/* ---------------------------------------------------------------- reviews (Stage 12) */

/** New and edited reviews wait (pending) until staff of the hotel approve or hide them. */
export type ReviewStatus = 'pending' | 'approved' | 'hidden'
/** How many approved reviews gave each number of stars. */
export type RatingCounts = Record<'1' | '2' | '3' | '4' | '5', number>
export const NO_RATINGS: RatingCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }

export interface ReviewDraft { rating: number; title: string; body: string }

/** The guest's own review, any status, with the stay it belongs to (stayReference = the My bookings reference). */
export interface MyReview extends ReviewDraft {
  id: string
  status: ReviewStatus
  /** Staff's note to the guest when they approved or hid it. */
  moderationNote: string | null
  moderatedAt: string | null
  bookingReference: string
  stayReference: string
  hotel: { id: string; slug: string; name: string }
  checkIn: string
  checkOut: string
  createdAt: string
  updatedAt: string
}

/** A review as staff see it in the moderation queue. */
export interface StaffReview extends ReviewDraft {
  id: string
  status: ReviewStatus
  moderationNote: string | null
  moderatedAt: string | null
  createdAt: string
  updatedAt: string
  hotel: { id: string; slug: string; name: string; starRating?: number | null }
  roomType?: { id: string; name: string } | null
  booking: { reference: string; guestName: string; checkIn: string; checkOut: string } | null
  moderator: { fullName: string } | null
}
/** A room type's star average from approved reviews (null = none yet), and how many wait for a decision. */
export interface RoomTypeRating { id: string; name: string; hotelId: string; rating: number | null; count: number; pending: number }
export interface StaffReviews { items: StaffReview[]; counts: Record<ReviewStatus, number>; roomTypes?: RoomTypeRating[] }
export type ReviewStatusFilter = ReviewStatus | 'all'

export interface PublicService { id: string; name: string; description: string; price: number; pricing: ServicePricing }

export interface HotelPage extends PublicHotel {
  amenities: AmenityRef[]
  roomTypes: PublicRoomType[]
  services: PublicService[]
  settings: HotelSettings | null
  reviews: Review[]
  siteContent?: HotelSiteContent
}

export interface RoomTypePage extends PublicRoomType {
  hotel: Pick<PublicHotel, 'id' | 'slug' | 'name' | 'city' | 'country' | 'starRating' | 'coverImage' | 'currency'> & { settings: HotelSettings | null }
  /** Extras the hotel offers (to add to the stay). */
  services: PublicService[]
}

/** What the server (or the demo backend) charges for a stay: see src/lib/pricing.ts. */
export interface QuoteRequest {
  roomTypeId: string
  checkIn: string
  checkOut: string
  rooms: number
  adults: number
  childAges: number[]
  services: { serviceId: string; quantity: number }[]
}
export interface Quote extends PriceBreakdown {
  roomTypeId: string
  hotelId: string
  currency: string
  childAges: number[]
  taxLabel: string
}

export type HotelSort = 'name' | 'price_asc' | 'price_desc' | 'rating'

export interface HotelQuery {
  q?: string
  sort?: HotelSort
  page?: number
  pageSize?: number
  minPrice?: number
  maxPrice?: number
  /** The currency minPrice/maxPrice are in (default USD); hotels in other currencies drop out of a price filter. */
  currency?: string
  minStars?: number
  minRating?: number
  amenities?: string[]
  featured?: boolean
  type?: PropertyType
  /** Only what is listed on Roomsville's marketplace. */
  marketplace?: boolean
  stay?: Stay | null
}

export interface Paged<T> { items: T[]; page: number; pageSize: number; total: number }
export interface PlaceSuggestion { city: string; country: string; hotels: number }
export interface NightAvailability {
  night: string
  availableRooms: number
  /** Rooms of this type held for checkout that night; they open up again if the hold expires. */
  heldRooms?: number
}

/* ---------------------------------------------------------------- holds (Stage 8) */

export type HoldStatus = 'held' | 'expired' | 'released' | 'changed'

/** A hold this browser (or signed-in guest) released, e.g. because it chose other dates. */
export interface ReleasedHold { reference: string; hotelName: string; holdGroup: string }

/** Rooms held for one checkout: one booking per room, all status 1 until paid or expired. */
export interface Hold {
  holdGroup: string
  status: HoldStatus
  expiresAt: string
  /** From the server's clock, so the countdown doesn't depend on the browser's. */
  secondsLeft: number
  holdMinutes: number
  references: string[]
  hotel: { id: string; slug: string; name: string; city: string; currency: string }
  roomType: { id: string; name: string; basePrice: number }
  checkIn: string
  checkOut: string
  rooms: number
  adults: number
  children: number
  childAges: number[]
  roomTotal: number
  childFees: number
  servicesTotal: number
  taxTotal: number
  total: number
  currency: string
  /** How this hotel takes payment right now (online also needs a currency Paystack charges). */
  paymentOptions: { payAtHotel: boolean; online: boolean }
}

export interface HoldRequest {
  roomTypeId: string
  checkIn: string
  checkOut: string
  rooms: number
  adults: number
  childAges: number[]
}

/* ---------------------------------------------------------------- checkout (Stage 9) */

export interface CheckoutGuest { fullName: string; email: string; phone: string }

export interface CheckoutRequest {
  /** Signed-in guests may leave fields empty: their profile fills them. */
  guest: Partial<CheckoutGuest>
  services: { serviceId: string; quantity: number }[]
  specialRequests?: string
}

export interface BookingServiceLine { serviceId: string; name: string; pricing: string; quantity: number; unitPrice: number; total: number }

/** A confirmed booking: one room, or all the rooms booked together. */
export interface BookingConfirmation {
  reference: string
  references: string[]
  status: 'pending' | 'confirmed' | 'completed' | 'cancelled' | 'failed' | 'expired'
  paymentStatus: PaymentStatus
  paymentMethod: PaymentMethod | null
  /** null (or '' in demo mode) until the hotel confirms it. */
  confirmedAt: string | null
  /** While a pay-at-hotel request waits for the hotel's call: when its rooms are released if nobody confirms it. */
  confirmBy?: string | null
  hotel: {
    id: string; slug: string; name: string; address: string; city: string; country: string; coverImage: string | null
    checkInTime: string | null; checkOutTime: string | null; cancellationPolicy: string
    /** The hotel's phone, shown while the booking waits for the hotel to confirm it. */
    phone?: string | null
  }
  roomType: { id: string; name: string }
  checkIn: string
  checkOut: string
  rooms: number
  adults: number
  children: number
  childAges: number[]
  guest: { name: string; email: string; phone: string | null }
  specialRequests: string | null
  services: BookingServiceLine[]
  roomTotal: number
  childFees: number
  servicesTotal: number
  taxTotal: number
  total: number
  currency: string
  /** true when this was a repeated submit of a booking that was already confirmed. */
  alreadyConfirmed?: boolean
  cancelledAt?: string | null
  /** 'system': a request nobody confirmed in time. */
  cancelledBy?: 'guest' | 'staff' | 'system' | null
  /** What cancelling now would mean, from the hotel's policy (times in UTC). */
  cancellation?: CancellationTerms
  refunds?: RefundLine[]
  /** Answer to a repeated cancel. */
  alreadyCancelled?: boolean
}

export interface CancellationTerms {
  checkInAt: string
  freeUntil: string
  freeCancellationHours: number
  lateRefundPercent: number
  canCancel: boolean
  /** Share refunded if cancelled now; null once check-in time has passed. */
  refundPercentNow: number | null
  /** What a paid-online booking would get back now (0 when nothing was paid). */
  refundAmountNow: number
}

export interface RefundLine {
  reference: string
  bookingReference: string
  amount: number
  currency: string
  status: 'pending' | 'processing' | 'processed' | 'failed'
  processedAt: string | null
}

/* ---------------------------------------------------------------- payments (Stage 10) */

export type PaymentStatus = 'unpaid' | 'paid' | 'partially_refunded' | 'refunded'
export type PaymentMethod = 'pay_at_hotel' | 'online' | 'bank_transfer'
/** How this backend takes online payment: real Paystack, a simulated popup, or not at all. */
export type OnlinePaymentMode = 'paystack' | 'simulated' | null

/** A payment opened for a hold: the amount is the hold's own total, set by the server. */
export interface PaymentStart {
  reference: string
  amount: number
  currency: string
  email: string
  provider: 'paystack' | 'simulated'
  /** Paystack's checkout code (provider "paystack"): the popup resumes it. */
  accessCode: string | null
  expiresAt: string
  reused: boolean
}
/** What the guest did in the popup; only simulated payments send it, real ones are checked with Paystack. */
export type PaymentOutcome = 'success' | 'failed' | 'closed'
export type PaymentResult =
  | { status: 'paid'; booking: BookingConfirmation; alreadyConfirmed: boolean }
  | { status: 'pending' }

/* ---------------------------------------------------------------- notifications (Stage 13) */

export type NotificationKind = 'booking_confirmed' | 'booking_pending' | 'booking_updated' | 'stay_completed' | 'booking_cancelled' | 'payment_failed' | 'hold_expired'
  | 'refund_processed' | 'refund_failed' | 'review_pending' | 'review_published' | 'review_hidden' | 'enquiry_received'
  | 'property_submitted' | 'property_approved' | 'property_suspended' | 'property_reactivated'
  | 'trial_ending' | 'trial_ended' | 'trial_removal_held' | 'subscription_active'
  | 'demo_requested' | 'demo_confirmed' | 'demo_cancelled'
  | 'subscription_ending' | 'subscription_ended' | 'subscription_locked'
  | 'calendar_clash' | 'calendar_failed'
  | 'domain_requested' | 'domain_connected'
/** The events staff can be notified about (the main admin switches them per staff member). Property submissions
 * (18.5) always reach the super admin, and approvals and suspensions (18.8) always reach the owners, so they
 * aren't switchable. */
export type StaffNotificationKind = Exclude<NotificationKind, 'review_published' | 'review_hidden' | 'property_submitted' | 'booking_updated' | 'stay_completed'
  | 'property_approved' | 'property_suspended' | 'property_reactivated'
  | 'trial_ending' | 'trial_ended' | 'trial_removal_held' | 'subscription_active'
  | 'demo_requested' | 'demo_confirmed' | 'demo_cancelled' | 'subscription_ending' | 'subscription_ended' | 'subscription_locked' | 'domain_requested' | 'domain_connected'>
export const STAFF_NOTIFICATION_KINDS: StaffNotificationKind[] = [
  'booking_pending', 'booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending', 'enquiry_received',
  'calendar_clash', 'calendar_failed',
]

/** One in-app notification. Written only by the server (database triggers) or the demo backend. */
export interface AppNotification {
  id: string
  recipient: 'guest' | 'staff'
  kind: NotificationKind
  hotelId: string | null
  bookingReference: string | null
  title: string
  body: string
  /** An app path to open, e.g. /booking/RV-1A2B3C4D. */
  link: string | null
  /** What raised it, e.g. db:bookings.confirmed or job:holds.sweep. */
  source: string
  /** suppressToast: the recipient caused it or is on the page that already says so. */
  metadata: { suppressToast?: boolean } & Record<string, unknown>
  readAt: string | null
  createdAt: string
}
export interface NotificationInbox { items: AppNotification[]; unreadCount: number }

export interface StaffNotificationRow {
  id: string
  email: string
  fullName: string
  role: Role
  /** null = every hotel (main admin). */
  hotels: { id: string; name: string }[] | null
  events: Record<StaffNotificationKind, boolean>
}
export interface StaffNotificationSettings { kinds: StaffNotificationKind[]; canEdit: boolean; staff: StaffNotificationRow[] }

/* ------------------------------------------------------------ admin operations (Stage 14a) */

/** The desk's five states, plus checkouts that failed at payment or expired before it. */
export type DeskStatus = BookingStatus | 'failed' | 'expired'
export type ActorKind = 'staff' | 'guest' | 'system'
export interface StatusLogEntry {
  id: string | number
  /** null: the booking was made */
  fromStatus: DeskStatus | null
  toStatus: DeskStatus
  actorKind: ActorKind
  actorName: string | null
  createdAt: string
}
export type DeskPaymentMethod = 'cash' | 'card' | 'transfer'
export interface LedgerEntry {
  id: string
  kind: 'payment' | 'refund'
  amount: number
  currency: string
  provider: 'paystack' | 'simulated' | 'desk'
  method: DeskPaymentMethod | null
  recordedByName: string | null
  createdAt: string
}
export interface BookingRefundRow { reference: string; amount: number; currency: string; status: string; reason: string; createdAt: string }
export interface BookingDetail extends BookingWithRelations {
  checkedInAt?: string | null
  checkedOutAt?: string | null
  specialRequests?: string | null
  adults?: number
  children?: number
  childAges: number[]
  nightlyRate: number | null
  roomTotal: number | null
  childFees: number | null
  servicesTotal: number | null
  taxTotal: number | null
  services: { id: string; quantity: number; unitPrice: number; total: number; service: { name: string } | null }[]
  payments: LedgerEntry[]
  refunds: BookingRefundRow[]
  history: StatusLogEntry[]
  /** Net money held for the booking (payments minus refunds) and what is still to collect. */
  paid: number
  owed: number
}
export interface DeskBookingInput {
  roomId: string
  checkIn: string
  checkOut: string
  adults: number
  childAges: number[]
  guestName: string
  guestEmail: string
  guestPhone?: string | null
  /** A registered guest's account, so the booking shows in their account. */
  userId?: string | null
  specialRequests?: string | null
}
export type NightState = 'free' | 'booked' | 'held' | 'blocked' | 'external' | 'maintenance' | 'off'
export interface RoomNight { date: string; state: NightState; reference?: string; bookingId?: string; guestName?: string | null; blockId?: string; reason?: string }
export interface RoomBlock { id: string; startsOn: string; endsOn: string; reason: string; createdAt: string }
/** Calendar sync (iCal): nights taken on another site, as its calendar gives them. `endsOn` is the check-out day. */
export interface OutsideDates {
  id: string; feedId: string; startsOn: string; endsOn: string; kind: 'reserved' | 'closed'
  /** One of our own bookings on the same nights: a possible double booking. */
  clash: { bookingId: string; reference: string; checkIn: string; checkOut: string } | null
}
export interface CalendarFeed { id: string; name: string; host: string; lastSyncedAt: string | null; failingSince: string | null; lastError: string | null }
export interface CalendarSync {
  /** The room's own link for other sites; null until it is made, or for staff who can't share it. */
  link: { token: string; createdAt: string; lastReadAt: string | null } | null
  feeds: CalendarFeed[]
  events: OutsideDates[]
}
export interface RoomCalendar { from: string; to: string; nights: RoomNight[]; blocks: RoomBlock[] }
export interface RoomTypeInput {
  name: string
  description: string
  basePrice: number
  maxAdults: number
  maxChildren: number
  beds: string | null
  sizeSqm: number | null
  bedrooms?: number | null
  bathrooms?: number | null
  isActive: boolean
}
export interface UnitInput { roomNumber: string; floor: number | null }
export interface UnitPatch { roomNumber?: string; floor?: number | null; isActive?: boolean }
export type GuestPatch = Partial<Pick<Guest, 'fullName' | 'phone' | 'addressLine' | 'city' | 'state' | 'postalCode' | 'country'>>

/* ---------------------------------------------------------------- Stage 14b: team, money, settings */

export type StaffRole = 'main_admin' | 'hotel_admin'
/** Stage 18.3: a staff member's role inside an organization. */
export type OrgRole = 'owner' | 'manager' | 'front_desk' | 'website'
/** What the team form sets: a main admin (the super admin's team) or a role in an organization. */
export type TeamRole = 'main_admin' | OrgRole
export interface StaffMembership {
  organizationId: string
  organizationName: string
  role: OrgRole
  /** Every property of the organization, or only hotelIds. Owners always have every property. */
  allProperties: boolean
  hotelIds: string[]
}
export interface StaffMember {
  id: string
  email: string
  fullName: string
  role: StaffRole
  /** Hotels a hotel admin manages (as many as the caller may see); empty for a main admin. */
  hotelIds: string[]
  createdAt: string
  isMe: boolean
  lastSignInAt: string | null
  /** Invited but never signed in. */
  invitePending: boolean
  /** Their organizations (as many as the caller may see), with their role in each. */
  memberships: StaffMembership[]
}
export interface StaffInput {
  email: string
  fullName?: string
  role: TeamRole
  /** For organization roles: which organization (the caller's only one if left out). */
  organizationId?: string
  allProperties?: boolean
  hotelIds: string[]
}
export type StaffPatch = Partial<Pick<StaffInput, 'fullName' | 'role' | 'hotelIds' | 'organizationId' | 'allProperties'>>
export interface Team {
  items: StaffMember[]
  /** May the caller change the team (owner of an organization, or the super admin)? */
  canEdit: boolean
  canAddMainAdmins: boolean
  /** The organizations whose team the caller runs. */
  organizations: { id: string; name: string }[]
}

export interface EarningsTotals {
  currency: string
  bookings: number
  cancelled: number
  booked: number
  cancelledValue: number
  collected: number
  refunded: number
  net: number
  toCollect: number
}
export interface EarningsByHotel {
  hotelId: string
  hotelName: string
  currency: string
  bookings: number
  booked: number
  collected: number
  refunded: number
  net: number
  toCollect: number
}
export interface EarningsDay { day: string; currency: string; bookings: number; booked: number; collected: number }
export interface Earnings { from: string; to: string; totals: EarningsTotals[]; byHotel: EarningsByHotel[]; daily: EarningsDay[] }
export interface EarningsQuery { from: string; to: string; hotelId?: string | null }

export type LedgerProvider = 'paystack' | 'simulated' | 'desk'
export interface LedgerTransaction {
  id: string
  kind: 'payment' | 'refund'
  amount: number
  currency: string
  provider: LedgerProvider
  method: DeskPaymentMethod | null
  providerReference: string | null
  bookingReference: string
  hotelId: string
  hotel: { name: string } | null
  guestName: string | null
  recordedByName: string | null
  createdAt: string
}
export interface TransactionQuery extends EarningsQuery { kind?: 'payment' | 'refund' | ''; provider?: LedgerProvider | ''; page?: number; pageSize?: number }
export interface TransactionPage {
  items: LedgerTransaction[]
  total: number
  page: number
  pageSize: number
  totals: { currency: string; payments: number; refunds: number; net: number; count: number }[]
}

export interface ContactSettings { email: string; phone: string; address: string }
export interface PlatformSettings {
  holdMinutes: number
  onlinePayments: 'on' | 'off'
  /** Stage 18.6: may hotel owners sign up with a new property? Off for a single hotel group's own site. */
  ownerSignup: 'on' | 'off'
  contact: ContactSettings
  /** How this server takes Pay now when it is on: real Paystack, simulated (local/demo), or not set up. */
  paymentProvider: 'paystack' | 'simulated' | null
  emailMode: 'resend' | 'log'
  canEdit: boolean
}
export interface PlatformSettingsPatch { holdMinutes?: number; onlinePayments?: 'on' | 'off'; ownerSignup?: 'on' | 'off'; contactEmail?: string; contactPhone?: string; contactAddress?: string }

/* ---------------------------------------------------------------- brand and content (Stage 15) */

export type BrandSet = { primary: string; bg: string; surface: string; text: string }
export type Brand = { light: BrandSet; dark: BrandSet }
export interface SiteLink { label: string; href: string }
export interface Promo { enabled: boolean; message: string; linkLabel: string; linkHref: string; version: number }
export interface FooterColumn { title: string; links: SiteLink[] }
export interface Footer { about: string; columns: FooterColumn[]; bottomText: string; bottomLinks: SiteLink[] }
export interface PageSummary { slug: string; kind: 'page' | 'app'; title: string; subtitle: string }
/** Everything the public layout needs (GET /site): falls back to `SITE_DEFAULTS` when unreachable. */
export interface SiteContent {
  siteName: string
  tagline: string
  brand: Brand
  promo: Promo
  footer: Footer
  /** Uploaded logos; null = the built-in logo. */
  logos: { light: string | null; dark: string | null }
  contact: ContactSettings
  pages: PageSummary[]
  updatedAt: string
}
export type SitePatch = Partial<Pick<SiteContent, 'siteName' | 'tagline' | 'brand' | 'promo' | 'footer'>>

export const FEATURE_ICONS = ['sparkles', 'shield', 'heart', 'map', 'clock', 'star', 'users', 'bed', 'card', 'mail', 'phone', 'globe',
  'leaf', 'sun', 'coffee', 'help'] as const
export type FeatureIcon = (typeof FEATURE_ICONS)[number]
/** A stored image is a brand-assets path or an https URL; the server adds `imageUrl` for display. */
export type PageBlock =
  | { type: 'rich_text'; html: string }
  | { type: 'features'; title?: string; items: { icon?: FeatureIcon; title: string; text?: string }[] }
  | { type: 'faq'; title?: string; items: { question: string; answer: string }[] }
  | { type: 'cta'; title: string; text?: string; label: string; href: string }
  | { type: 'image'; image: string; alt?: string; caption?: string; imageUrl?: string | null }
  | { type: 'contact_form'; title?: string; text?: string }
export type PageBlockType = PageBlock['type']
export interface PageHero { eyebrow?: string; image?: string | null; imageUrl?: string | null }
export interface CmsPage {
  id: string
  slug: string
  kind: 'page' | 'app'
  isSystem: boolean
  title: string
  subtitle: string
  hero: PageHero
  blocks: PageBlock[]
  seoDescription: string
  isPublished: boolean
  updatedAt: string
}
export type CmsPageListItem = Omit<CmsPage, 'hero' | 'blocks' | 'seoDescription'>
export type CmsPageInput = Partial<Pick<CmsPage, 'slug' | 'title' | 'subtitle' | 'hero' | 'blocks' | 'seoDescription' | 'isPublished'>>

export interface BlogCategory { id: string; slug: string; name: string; description: string; sortOrder: number; posts: number }
export interface BlogPost {
  id: string
  slug: string
  title: string
  excerpt: string
  coverImage: string | null
  coverUrl: string | null
  coverAlt: string
  status: 'draft' | 'published'
  publishedAt: string | null
  authorName: string
  updatedAt: string
  category: { id: string; slug: string; name: string } | null
  bodyHtml?: string
}
export interface BlogPostPage extends BlogPost { bodyHtml: string; more: BlogPost[] }
export interface BlogIndex { items: BlogPost[]; total: number; page: number; pageSize: number; categories: BlogCategory[] }
export type BlogPostInput = Partial<Pick<BlogPost, 'slug' | 'title' | 'excerpt' | 'coverImage' | 'coverAlt' | 'status' | 'publishedAt' | 'authorName'>
  & { bodyHtml: string; categoryId: string | null }>
export type BlogCategoryInput = Partial<Pick<BlogCategory, 'name' | 'slug' | 'description' | 'sortOrder'>>

export const ENQUIRY_TOPICS = ['booking', 'hotel', 'partnership', 'press', 'other'] as const
export type EnquiryTopic = (typeof ENQUIRY_TOPICS)[number]
export type EnquiryStatus = 'new' | 'read' | 'replied' | 'archived'
export interface EnquiryInput {
  name: string
  email: string
  phone?: string
  topic: EnquiryTopic
  hotelId?: string | null
  bookingReference?: string
  message: string
  clientId?: string
  /** The honeypot: people never see it; a bot that fills it is answered and ignored. */
  website?: string
}
export interface Enquiry {
  id: string
  name: string
  email: string
  phone: string | null
  topic: EnquiryTopic
  hotelId: string | null
  hotelName: string | null
  bookingReference: string | null
  message: string
  status: EnquiryStatus
  userId: string | null
  handledBy: string | null
  handledAt: string | null
  createdAt: string
}
export type EnquiryFilter = 'open' | 'all' | EnquiryStatus
export interface EnquiryPage { items: Enquiry[]; total: number; page: number; pageSize: number; counts: Record<EnquiryStatus, number>; scope: 'all' | 'hotels' }

/* ------------------------------------------------------------ subscription billing */

export type PaidPlan = Exclude<PlanName, 'enterprise'>
export interface SubscriptionPayment {
  id: string
  reference: string
  organizationId: string | null
  organizationName: string
  plan: PaidPlan
  months: number
  currency: string
  monthlyAmount: number
  amount: number
  status: 'pending' | 'paid' | 'failed'
  provider: 'paystack' | 'simulated'
  failureReason: string | null
  payerEmail: string
  periodStart: string | null
  periodEnd: string | null
  createdAt: string
  paidAt: string | null
}
/** One organization on the Billing page (billing_overview). */
export interface BillingOrganization {
  id: string
  name: string
  subscription: Subscription
  plan: PlanName | null
  trialEndsAt: string | null
  /** End of the paid time; null = no end date (or never paid). */
  paidUntil: string | null
  subscribedAt: string | null
  /** When a lapsed subscription locks (paid until + grace days). */
  graceEndsAt: string | null
  locked: boolean
  /** Its properties' currency; null when they differ. */
  currency: string | null
  properties: number
  /** Switched-on units and team members besides the first owner, against the shortlet plans' limits. */
  units?: number
  team?: number
  /** Which plans fit: shortlet when every property is one. */
  plans?: 'hotel' | 'shortlet'
  /** Monthly price per plan in that currency; null = online payment not offered there. */
  prices: Partial<Record<PaidPlan, number>> | null
  payments: SubscriptionPayment[]
}
export interface BillingOverview {
  organizations: BillingOrganization[]
  /** How this server takes payment; null = not set up. */
  onlinePayment: 'paystack' | 'simulated' | null
}
export interface SubscriptionPaymentStart {
  reference: string
  amount: number
  currency: string
  email: string
  provider: 'paystack' | 'simulated'
  accessCode: string | null
  plan: PaidPlan
  months: number
}

/** A private page showing a hotel that hasn't signed up what its site could look like (super admin only). */
export interface HotelPreview {
  id: string; code: string; name: string; area: string; slug: string
  /** Openings, at most one every 10 minutes. */
  views: number; firstViewedAt: string | null; lastViewedAt: string | null
  createdAt: string; expiresAt: string
}
/** A property the super admin registered for a hotel whose owner has no account yet, and its private link. */
export interface RegisteredHotel {
  hotelId: string; name: string; slug: string; city: string; country: string; phone: string | null; status: PropertyStatus
  code: string; linkExpiresAt: string
  /** Openings of the current link, at most one every 10 minutes. */
  views: number; lastViewedAt: string | null
  /** Set once it was handed over (the trial started then). */
  ownerEmail: string | null; handedOverAt: string | null
  createdAt: string
}
export interface HandOverResult { email: string; invited: boolean; trialEndsAt: string }
/** What a private link opens: the hotel's page while it is still pending. */
export interface PrivateSite { live: false; slug: string; awaitingOwner: boolean; hotel: HotelPage }
/** What a preview link shows. `slug` is null once a hotel has taken the suggested address. */
export interface HotelPreviewPage { name: string; area: string; slug: string | null; expiresAt: string }

/* ------------------------------------------------------------ units (shortlets) */

/** What fills some of a unit's nights: a booking, nights the team blocked, or a booking from another site. */
export interface UnitStay { startsOn: string; endsOn: string; kind: 'booking' | 'blocked' | 'outside'; bookingId: string | null; reference: string | null; label: string; status: string | null }
export interface UnitRow { roomId: string; roomTypeId: string; hotelId: string; hotelName: string; name: string; typeName: string; status: RoomStatus; stays: UnitStay[] }
/** Nights sold and earned per unit in a period; each stay's price is spread evenly over its nights. */
export interface UnitPerformance { roomId: string; hotelId: string; hotelName: string; name: string; typeName: string; currency: string; days: number; nights: number; stays: number; amount: number }

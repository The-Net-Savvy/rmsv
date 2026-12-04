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
  rating: number
  capacity: number
  image: string
  gallery: string[]
  description: string
  facilities: string[]
  status: RoomStatus
  /** Free-text bed layout, e.g. "1 king bed". Null → derived from capacity. */
  beds: string | null
  /** "HH:MM" (24h). Null → house default. */
  check_in_time: string | null
  check_out_time: string | null
  created_at: string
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
  full_name: string
  email: string
  phone: string | null
  tier: GuestTier
  created_at: string
}

export interface Booking {
  id: string
  room_id: string
  guest_id: string
  check_in: string // YYYY-MM-DD
  check_out: string // YYYY-MM-DD (exclusive)
  status: BookingStatus
  total: number
  notes: string | null
  created_at: string
}

export interface BookingWithRelations extends Booking {
  room: Room
  guest: Guest
}

export type NewRoom = Omit<Room, 'id' | 'created_at'>
export type NewGuest = Pick<Guest, 'full_name' | 'email' | 'phone' | 'tier'>
export interface NewBooking {
  room_id: string
  guest_id: string
  check_in: string
  check_out: string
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

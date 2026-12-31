import type { Booking, BookingStatus, Guest, Room } from './types'
import { addDays, nightsBetween, toISO, unsplash } from './utils'

export const IMG = {
  santorini: unsplash('photo-1570077188670-e3a8d69ac5ff'),
  santoriniDome: unsplash('photo-1613395877344-13d4a8e0d49e'),
  santoriniBay: unsplash('photo-1533105079780-92b9be482077'),
  santoriniStreet: unsplash('photo-1601581875309-fafbf2d3ed3a'),
  pool: unsplash('photo-1566073771259-6a8506099945'),
  resort: unsplash('photo-1520250497591-112f2f40a3f4'),
  maldives: unsplash('photo-1514282401047-d79a71a590e8'),
  maldivesVilla: unsplash('photo-1544124499-58912cbddaad'),
  room1: unsplash('photo-1582719478250-c89cae4dc85b'),
  room2: unsplash('photo-1590490360182-c33d57733427'),
  room3: unsplash('photo-1611892440504-42a792e24d32'),
  room4: unsplash('photo-1631049307264-da0ec9d70304'),
  room5: unsplash('photo-1618773928121-c32242e63f39'),
  exterior: unsplash('photo-1542314831-068cd1dbfeeb'),
  hotel2: unsplash('photo-1571896349842-33c89424de2d'),
  hotel3: unsplash('photo-1551882547-ff40c63fe5fa'),
  /** Clear blue sky with clouds low down (marketing hero). */
  sky: unsplash('photo-1531147646552-1eec68116469', 2400),
}

const created = new Date(2026, 0, 10).toISOString()

type SeedRoom = Omit<Room, "beds" | "checkInTime" | "checkOutTime">

const baseRooms: SeedRoom[] = [
  {
    id: 'r1', name: 'The Malta Suite', location: 'Valletta, Malta', category: 'suite', price: 1421, rating: 4.9, capacity: 2,
    image: IMG.santorini, gallery: [IMG.santorini, IMG.santoriniDome, IMG.santoriniBay, IMG.santoriniStreet],
    description: 'A whitewashed suite perched above the harbour with a private terrace, plunge pool and the kind of sunsets guests write home about.',
    facilities: ['wifi', 'pool', 'sea-view', 'breakfast', 'spa'], status: 'available', createdAt: created,
  },
  {
    id: 'r2', name: 'Caldera Villa', location: 'Oia, Greece', category: 'villa', price: 2150, rating: 5.0, capacity: 4,
    image: IMG.santoriniDome, gallery: [IMG.santoriniDome, IMG.santoriniBay, IMG.pool, IMG.santorini],
    description: 'Cave-style villa carved into the cliffside. Two bedrooms, an infinity pool and a dedicated host on call.',
    facilities: ['wifi', 'pool', 'sea-view', 'breakfast', 'ac', 'spa'], status: 'available', createdAt: created,
  },
  {
    id: 'r3', name: 'Azure Deluxe', location: 'Valletta, Malta', category: 'deluxe', price: 1201, rating: 4.8, capacity: 2,
    image: IMG.room1, gallery: [IMG.room1, IMG.room3, IMG.santoriniStreet, IMG.pool],
    description: 'Bright deluxe room with blue shutters, a reading nook and a balcony that opens onto the old town.',
    facilities: ['wifi', 'ac', 'tv', 'breakfast'], status: 'available', createdAt: created,
  },
  {
    id: 'r4', name: 'Lagoon Water Villa', location: 'Malé, Maldives', category: 'villa', price: 4521, rating: 4.9, capacity: 3,
    image: IMG.maldives, gallery: [IMG.maldives, IMG.maldivesVilla, IMG.resort, IMG.pool],
    description: 'Overwater villa with a glass floor panel, private deck ladder into the lagoon and a sunrise-facing tub.',
    facilities: ['wifi', 'pool', 'sea-view', 'spa', 'breakfast', 'ac'], status: 'available', createdAt: created,
  },
  {
    id: 'r5', name: 'Garden Standard', location: 'Valletta, Malta', category: 'standard', price: 420, rating: 4.6, capacity: 2,
    image: IMG.room2, gallery: [IMG.room2, IMG.room5, IMG.hotel3],
    description: 'A calm, well-priced room looking onto the courtyard garden. Everything you need, nothing you don’t.',
    facilities: ['wifi', 'ac', 'tv'], status: 'available', createdAt: created,
  },
  {
    id: 'r6', name: 'Harbour Deluxe', location: 'Sliema, Malta', category: 'deluxe', price: 890, rating: 4.7, capacity: 2,
    image: IMG.room3, gallery: [IMG.room3, IMG.room1, IMG.exterior],
    description: 'Floor-to-ceiling windows over the marina, rain shower and a king bed dressed in Maltese linen.',
    facilities: ['wifi', 'sea-view', 'ac', 'tv', 'gym'], status: 'available', createdAt: created,
  },
  {
    id: 'r7', name: 'Sunset Suite', location: 'Oia, Greece', category: 'suite', price: 1680, rating: 4.8, capacity: 3,
    image: IMG.room4, gallery: [IMG.room4, IMG.santoriniBay, IMG.santorini],
    description: 'West-facing suite timed for golden hour, with a lounge, outdoor jacuzzi and in-room breakfast.',
    facilities: ['wifi', 'sea-view', 'spa', 'breakfast', 'ac'], status: 'available', createdAt: created,
  },
  {
    id: 'r8', name: 'Courtyard Standard', location: 'Sliema, Malta', category: 'standard', price: 380, rating: 4.5, capacity: 2,
    image: IMG.room5, gallery: [IMG.room5, IMG.room2],
    description: 'Quiet room off the inner courtyard. Currently being refreshed with new furnishings.',
    facilities: ['wifi', 'tv', 'parking'], status: 'maintenance', createdAt: created,
  },
  // Lagos prices in naira (Stage 10): the demo's non-dollar hotel.
  {
    id: 'r9', name: 'Lagoon Executive Suite', location: 'Lagos, Nigeria', category: 'suite', price: 630000, currency: 'NGN', rating: 4.7, capacity: 3,
    image: IMG.room4, gallery: [IMG.room4, IMG.room1, IMG.exterior],
    description: 'A separate lounge and work desk above the Lagos lagoon, with fast Wi-Fi and a quiet king bedroom.',
    facilities: ['wifi', 'ac', 'tv', 'gym', 'breakfast'], status: 'available', createdAt: created,
  },
  {
    id: 'r10', name: 'Business Room', location: 'Lagos, Nigeria', category: 'standard', price: 277500, currency: 'NGN', rating: 4.5, capacity: 2,
    image: IMG.room3, gallery: [IMG.room3, IMG.room2],
    description: 'Compact and quiet, with blackout blinds, a rain shower and a desk by the window.',
    facilities: ['wifi', 'ac', 'tv'], status: 'available', createdAt: created,
  },
  // The demo shortlet host's units: each is a whole apartment.
  {
    id: 'r11', name: 'Two-bedroom apartment', location: 'Lekki Haven, Lagos', category: 'suite', price: 95000, currency: 'NGN', rating: 4.8, capacity: 4,
    image: IMG.hotel3, gallery: [IMG.hotel3, IMG.room1, IMG.pool], roomNumber: 'Unit 1', bedrooms: 2, bathrooms: 2,
    description: 'A bright two-bedroom flat in Lekki Phase 1 with a full kitchen, fast Wi-Fi, 24-hour power and parking.',
    facilities: ['wifi', 'ac', 'tv', 'parking', 'pool'], status: 'available', createdAt: created,
  },
  {
    id: 'r12', name: 'Studio apartment', location: 'Lekki Haven, Lagos', category: 'standard', price: 55000, currency: 'NGN', rating: 4.6, capacity: 2,
    image: IMG.room5, gallery: [IMG.room5, IMG.room2], roomNumber: 'Unit 2', bedrooms: 0, bathrooms: 1,
    description: 'A quiet studio with a kitchenette, a work desk and self check-in.',
    facilities: ['wifi', 'ac', 'tv', 'parking'], status: 'available', createdAt: created,
  },
  {
    id: 'r13', name: 'Three-bedroom duplex', location: 'Ikeja GRA, Lagos', category: 'villa', price: 160000, currency: 'NGN', rating: 4.9, capacity: 6,
    image: IMG.exterior, gallery: [IMG.exterior, IMG.room3, IMG.room4], roomNumber: 'The Duplex', bedrooms: 3, bathrooms: 3,
    description: 'A whole house near the airport for families and small groups, with a garden, kitchen and generator.',
    facilities: ['wifi', 'ac', 'tv', 'parking'], status: 'available', createdAt: created,
  },
]

/** Per-room bed layout and arrival/departure times (villas check in earlier, suites leave later). */
const ROOM_EXTRAS: Record<string, Pick<Room, 'beds' | 'checkInTime' | 'checkOutTime'>> = {
  r1: { beds: '1 king bed', checkInTime: '15:00', checkOutTime: '12:00' },
  r2: { beds: '2 king beds', checkInTime: '14:00', checkOutTime: '11:00' },
  r3: { beds: '1 queen bed', checkInTime: '15:00', checkOutTime: '11:00' },
  r4: { beds: '1 king + 1 single', checkInTime: '14:00', checkOutTime: '12:00' },
  r5: { beds: '2 single beds', checkInTime: '15:00', checkOutTime: '11:00' },
  r6: { beds: '1 king bed', checkInTime: '15:00', checkOutTime: '11:00' },
  r7: { beds: '1 king + 1 single', checkInTime: '15:00', checkOutTime: '12:00' },
  r8: { beds: '1 queen bed', checkInTime: '15:00', checkOutTime: '11:00' },
  r9: { beds: '1 king bed', checkInTime: '14:00', checkOutTime: '12:00' },
  r10: { beds: '1 queen bed', checkInTime: '14:00', checkOutTime: '12:00' },
  r11: { beds: '2 queen beds', checkInTime: '14:00', checkOutTime: '12:00' },
  r12: { beds: '1 queen bed', checkInTime: '14:00', checkOutTime: '12:00' },
  r13: { beds: '1 king + 2 queen beds', checkInTime: '14:00', checkOutTime: '12:00' },
}

export const seedRooms: Room[] = baseRooms.map((r) => ({
  ...r,
  ...(ROOM_EXTRAS[r.id] ?? { beds: null, checkInTime: null, checkOutTime: null }),
}))

export const seedGuests: Guest[] = [
  { id: 'g1', fullName: 'Amara Okafor', email: 'amara@example.com', phone: '+356 2123 4501', tier: 'superstar', createdAt: created },
  { id: 'g2', fullName: 'Luca Bianchi', email: 'luca@example.com', phone: '+39 06 555 0192', tier: 'member', createdAt: created },
  { id: 'g3', fullName: 'Sofia Marín', email: 'sofia@example.com', phone: '+34 91 555 0144', tier: 'superstar', createdAt: created },
  { id: 'g4', fullName: 'Kenji Watanabe', email: 'kenji@example.com', phone: '+81 3 5550 1830', tier: 'member', createdAt: created },
  { id: 'g5', fullName: 'Elena Petrova', email: 'elena@example.com', phone: null, tier: 'superstar', createdAt: created },
  { id: 'g6', fullName: 'Noah Fischer', email: 'noah@example.com', phone: '+49 30 5550 7721', tier: 'member', createdAt: created },
  { id: 'g7', fullName: 'Priya Raman', email: 'priya@example.com', phone: '+44 20 5550 3310', tier: 'member', createdAt: created },
  { id: 'g8', fullName: 'Mateo Rossi', email: 'mateo@example.com', phone: '+39 02 555 0876', tier: 'superstar', createdAt: created },
]

/** [room, guest, startOffset, endOffset, status] relative to today */
const plan: [string, string, number, number, BookingStatus][] = [
  ['r1', 'g1', -2, 3, 'checked_in'],
  ['r2', 'g2', 0, 4, 'confirmed'],
  ['r3', 'g3', -5, 0, 'checked_in'],
  ['r4', 'g4', 6, 11, 'confirmed'],
  ['r5', 'g5', 1, 3, 'pending'],
  ['r6', 'g6', -10, -6, 'checked_out'],
  ['r7', 'g7', -1, 2, 'checked_in'],
  ['r1', 'g8', 8, 12, 'confirmed'],
  ['r3', 'g2', 4, 7, 'pending'],
  ['r2', 'g3', -14, -9, 'checked_out'],
  ['r6', 'g1', 2, 5, 'cancelled'],
  ['r4', 'g5', -20, -15, 'checked_out'],
  ['r5', 'g4', -8, -4, 'checked_out'],
  ['r7', 'g6', 5, 9, 'confirmed'],
  ['r6', 'g7', -4, -1, 'checked_out'],
  ['r11', 'g1', -1, 3, 'checked_in'],
  ['r11', 'g7', 5, 8, 'confirmed'],
  ['r12', 'g4', 0, 2, 'confirmed'],
  ['r12', 'g8', -9, -4, 'checked_out'],
  ['r13', 'g3', 3, 9, 'confirmed'],
  ['r11', 'g6', -16, -11, 'checked_out'],
  ['r13', 'g2', -12, -5, 'checked_out'],
]

export function makeSeedBookings(today = new Date()): Booking[] {
  return plan.map(([roomId, guestId, s, e, status], i) => {
    const checkIn = toISO(addDays(today, s))
    const checkOut = toISO(addDays(today, e))
    const room = seedRooms.find((r) => r.id === roomId)!
    return {
      id: `b${i + 1}`, roomId, guestId, checkIn, checkOut, status,
      total: room.price * nightsBetween(checkIn, checkOut), currency: room.currency ?? 'USD', notes: null,
      createdAt: addDays(today, Math.min(s, 0) - 7).toISOString(),
    }
  })
}

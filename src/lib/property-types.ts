/**
 * What a property is, and the words its team sees. Hotels, guest houses and hostels have rooms and the hotel plans; a
 * shortlet has units (a whole apartment each) and its own plans (lib/plans.ts). Postgres keeps the same four names
 * (app.is_property_type).
 */
import type { PropertyType } from './types'

export const PROPERTY_TYPES: { id: PropertyType; label: string; plural: string; text: string }[] = [
  { id: 'hotel', label: 'Hotel', plural: 'Hotels', text: 'Rooms, a front desk and a team' },
  { id: 'shortlet', label: 'Shortlet', plural: 'Shortlets', text: 'Apartments or homes let by the night' },
  { id: 'guest_house', label: 'Guest house', plural: 'Guest houses', text: 'A small stay with a few rooms' },
  { id: 'hostel', label: 'Hostel', plural: 'Hostels', text: 'Shared and private rooms' },
]
export const typeLabel = (t: PropertyType | null | undefined) => PROPERTY_TYPES.find((p) => p.id === (t ?? 'hotel'))!.label

export interface PropertyWords {
  /** Lower case, for the middle of a sentence. */
  property: string; room: string; rooms: string; type: string; types: string
  /** For headings and buttons. */
  Room: string; Rooms: string; Type: string; Types: string
  /** What the team calls the "front desk" login. */
  desk: string
  /** An example of what goes on the door. */
  roomExample: string; typeExample: string
}
const ROOM_WORDS: PropertyWords = {
  property: 'property', room: 'room', rooms: 'rooms', type: 'room type', types: 'room types',
  Room: 'Room', Rooms: 'Rooms', Type: 'Room type', Types: 'Room types', desk: 'Front desk', roomExample: '101', typeExample: 'Deluxe Room',
}
const UNIT_WORDS: PropertyWords = {
  property: 'shortlet', room: 'unit', rooms: 'units', type: 'unit type', types: 'unit types',
  Room: 'Unit', Rooms: 'Units', Type: 'Unit type', Types: 'Unit types', desk: 'Host', roomExample: 'Unit 1', typeExample: 'Two-bedroom apartment',
}
export const wordsFor = (t: PropertyType | null | undefined): PropertyWords => (t === 'shortlet' ? UNIT_WORDS : ROOM_WORDS)

/** "2 bedrooms · 1 bathroom" (0 bedrooms is a studio); empty when neither is set. */
export function layoutLabel(t: { bedrooms?: number | null; bathrooms?: number | null }): string {
  return [
    t.bedrooms == null ? null : t.bedrooms === 0 ? 'Studio' : `${t.bedrooms} bedroom${t.bedrooms === 1 ? '' : 's'}`,
    t.bathrooms == null ? null : `${t.bathrooms} bathroom${t.bathrooms === 1 ? '' : 's'}`,
  ].filter(Boolean).join(' · ')
}

/**
 * Demo mode's saved cards (Stage 11), per account in localStorage. Like the server, a card is saved
 * only after a successful payment by a signed-in guest, and the simulated payment always "uses" the
 * same test card, so paying again refreshes it instead of adding another.
 */
import type { SavedCard, SavedCards } from './types'
import { uid } from './utils'

const key = (userId: string) => `roomsville:demo-cards:${userId}`

export function readDemoCards(userId: string): SavedCards {
  try {
    const v = JSON.parse(localStorage.getItem(key(userId)) ?? 'null') as SavedCards | null
    return v && Array.isArray(v.items) ? v : { items: [], defaultId: null }
  } catch { return { items: [], defaultId: null } }
}

export function writeDemoCards(userId: string, cards: SavedCards) {
  try { localStorage.setItem(key(userId), JSON.stringify(cards)) } catch { /* storage full or blocked */ }
}

export function forgetDemoCards(userId: string) {
  try { localStorage.removeItem(key(userId)) } catch { /* storage blocked */ }
}

/** After a simulated payment: keep the test card (the first card becomes the default). */
export function saveDemoCard(userId: string) {
  const cards = readDemoCards(userId)
  const now = new Date().toISOString()
  const known = cards.items.find((c) => c.provider === 'simulated' && c.last4 === '4081')
  const card: SavedCard = known
    ? { ...known, lastUsedAt: now }
    : { id: uid(), provider: 'simulated', brand: 'visa', last4: '4081', expMonth: 12, expYear: 2030, bank: 'Test Bank (simulated)', createdAt: now, lastUsedAt: now }
  const items = [card, ...cards.items.filter((c) => c.id !== card.id)]
  writeDemoCards(userId, { items, defaultId: cards.defaultId ?? card.id })
}

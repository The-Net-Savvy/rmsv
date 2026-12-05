// The client's pricing (src/lib/pricing.ts) against the worked examples that db-test checks in Postgres.
// Run: npm run pricing:test   (Node strips the TypeScript types; no build step)
import { readFileSync } from 'node:fs'
import { priceStay } from '../../src/lib/pricing.ts'

const examples = JSON.parse(readFileSync(new URL('./pricing-examples.json', import.meta.url), 'utf8'))
let failed = 0
for (const ex of examples) {
  const got = priceStay({ ...ex, services: ex.services })
  const keys = Object.keys(ex.expect)
  const wrong = keys.filter((k) => got[k] !== ex.expect[k])
  if (wrong.length) failed++
  console.log(`${wrong.length ? '✗' : '✓'} ${ex.name}${wrong.length ? ` — ${wrong.map((k) => `${k}: ${got[k]} ≠ ${ex.expect[k]}`).join(', ')}` : ''}`)
}
// A few edge cases the examples don't cover.
const rules = { infantMaxAge: 2, childMaxAge: 12, infantFee: 5, childFee: 10, teenFee: 20, taxRate: 0 }
const edge = [
  ['age on the band edge counts in the lower band', priceStay({ nightlyRate: 0, nights: 1, rooms: 1, adults: 1, childAges: [2, 12, 13], rules }).childFees, 35],
  ['children without a recorded age pay the child fee', priceStay({ nightlyRate: 0, nights: 2, rooms: 1, adults: 1, childAges: [], children: 2, rules }).childFees, 40],
  ['tax rounds half up to the cent', priceStay({ nightlyRate: 0.05, nights: 1, rooms: 1, adults: 1, childAges: [], rules: { ...rules, taxRate: 10 } }).taxTotal, 0.01],
  ['no float drift on 0.1 + 0.2 style prices', priceStay({ nightlyRate: 0.1, nights: 3, rooms: 1, adults: 1, childAges: [], rules }).roomTotal, 0.3],
]
for (const [name, got, want] of edge) {
  if (got !== want) failed++
  console.log(`${got === want ? '✓' : '✗'} ${name}${got === want ? '' : ` — ${got} ≠ ${want}`}`)
}
console.log(`\n${examples.length + edge.length - failed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

// The address resolver (src/lib/tenant.ts, Stage 18.6): which kind of site each address is.
// Run: npm run tenant:test   (Node strips the TypeScript types; no build step)
import { hrefOn, isCataloguePath, isStaffPath, ownDomainOf, propertyOnOwnDomain, resolveSite } from '../../src/lib/tenant.ts'

let failed = 0
const check = (name, ok, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? '✓' : '✗'} ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}
const kind = (host, root) => { const s = resolveSite(host, root); return s.kind + (s.slug ? `:${s.slug}` : '') }

check('no root domain: one site serves everything', kind('localhost:5173', '') === 'single' && kind('roomsville.com', undefined) === 'single')
const single = resolveSite('localhost:5173', '')
check('… with the catalogue, staff and guest pages', single.catalogue && single.staffArea && single.guestArea)
check('the root and www are the marketing site', kind('roomsville.com', 'roomsville.com') === 'marketing' && kind('www.roomsville.com', 'roomsville.com') === 'marketing')
check('app. and admin. are the staff area', kind('app.roomsville.com', 'roomsville.com') === 'app' && kind('admin.roomsville.com', 'roomsville.com') === 'admin')
check('{slug}. is that property', kind('sunrise-lekki.roomsville.com', 'roomsville.com') === 'property:sunrise-lekki')
check('… host case and a root written as a URL are fine', kind('Sunrise-Lekki.RoomsVille.com', 'https://roomsville.com/') === 'property:sunrise-lekki')
check('reserved words and nested names are no property (404)', ['api', 'hotels', 'for-hotels', 'a.b', 'ab', 'bad_name'].every((l) => kind(`${l}.roomsville.com`, 'roomsville.com') === 'unknown'))
check('hosts outside the root (a preview URL) stay one site', kind('rmsv-git-x.vercel.app', 'roomsville.com') === 'single')
check('locally: localhost:5173 as the root', kind('localhost:5173', 'localhost:5173') === 'marketing' && kind('my-hotel.localhost:5173', 'localhost:5173') === 'property:my-hotel')
check('locally with no root domain, {slug}.localhost is still that property (localhost stays one site)',
  kind('luxuryhq.localhost:5173', '') === 'property:luxuryhq' && kind('luxuryhq.localhost', undefined) === 'property:luxuryhq'
  && kind('localhost:5173', '') === 'single' && kind('app.localhost:5173', '') === 'single' && kind('a.b.localhost:5173', '') === 'single')
check('… and its links to the app and the home go to the plain local site', hrefOn('app', '/dashboard', resolveSite('luxuryhq.localhost:5173', '')) === 'http://app.localhost:5173/dashboard'
  && hrefOn('marketing', '/', resolveSite('luxuryhq.localhost:5173', '')) === 'http://localhost:5173/')
const prop = resolveSite('sunrise-lekki.roomsville.com', 'roomsville.com')
const market = resolveSite('roomsville.com', 'roomsville.com')
const app = resolveSite('app.roomsville.com', 'roomsville.com')
check('every property is listed on a single site and on the root domain (the marketplace), not on a property site or the app', market.catalogue && !prop.catalogue && !app.catalogue)
check('… while a property site has its own hotel pages (its organization\'s hotels, compare, wishlist)', prop.hotelPages && single.hotelPages && market.hotelPages && !app.hotelPages)
check('guests use the marketing and property sites; staff use app/admin', prop.guestArea && market.guestArea && !app.guestArea && app.staffArea && !prop.staffArea && !market.staffArea)
check('links to another address are absolute, https on a real domain', hrefOn('app', '/signup', prop) === 'https://app.roomsville.com/signup'
  && hrefOn({ slug: 'eko-bay' }, '/', market) === 'https://eko-bay.roomsville.com/' && hrefOn('marketing', '/', app) === 'https://roomsville.com/')
check('… http locally', hrefOn('app', '/dashboard', resolveSite('x-y.localhost:5173', 'localhost:5173')) === 'http://app.localhost:5173/dashboard')
check('… and plain paths in single-tenant mode', hrefOn('app', '/signup', single) === '/signup')
check('catalogue and staff paths', isCataloguePath('/hotels') && isCataloguePath('/hotels/x?y=1') && isCataloguePath('/wishlist') && !isCataloguePath('/hotelsx')
  && isStaffPath('/dashboard/rooms') && isStaffPath('/admin/login') && isStaffPath('/signup') && !isStaffPath('/booking'))

check('own domains: a real name outside the root may be one', ownDomainOf('www.lekkistays.com', 'roomsville.com') === 'www.lekkistays.com' && ownDomainOf('LekkiStays.com', 'roomsville.com') === 'lekkistays.com')
check('… never Roomsville\'s own addresses, previews, this machine, an IP or a port', ['roomsville.com', 'app.roomsville.com', 'x.vercel.app', 'localhost', '127.0.0.1', 'lekkistays.com:8080']
  .every((h) => ownDomainOf(h, 'roomsville.com') === null) && ownDomainOf('lekkistays.com', '') === null)
const own = propertyOnOwnDomain('lekki-stays', 'roomsville.com')
check('… and it is that property\'s site, with staff and Roomsville links on the root', own.kind === 'property' && own.slug === 'lekki-stays' && own.ownDomain && !own.staffArea
  && hrefOn('app', '/signup', own) === 'https://app.roomsville.com/signup')

console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exit(failed ? 1 : 0)

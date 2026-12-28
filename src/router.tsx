import { QueryClient, queryOptions, useQuery } from '@tanstack/react-query'
import {
  Link, Outlet, createRootRouteWithContext, createRoute, createRouter, redirect,
} from '@tanstack/react-router'
import { customerAuth, staffAuth } from './lib/auth'
import { permissionsFor } from './lib/permissions'
import { ApiRequestError } from './lib/http'
import { LandingPage } from './routes/landing'
import { MarketingPage } from './routes/marketing'
import { ownerSignupOpen } from './lib/signup-api'
import { LoadingSpinner } from './components/shared'
import { hrefOn, site } from './lib/tenant'
import { PublicLayout } from './components/public/PublicLayout'
import { HotelsPage as PublicHotelsPage, PropertyHotelsPage } from './routes/public/hotels'
import { propertySiteFrom, siteStatusQuery } from './lib/property-site'
import { HotelPage } from './routes/public/hotel'
import { RoomPage } from './routes/public/room'
import { ComparePage } from './routes/public/compare'
import { WishlistPage } from './routes/public/wishlist'
import { BookPage } from './routes/public/book'
import { BookingConfirmationPage, FindBookingPage, ManageBookingPage } from './routes/public/booking'
import { parseHotelsSearch, parseStaySearch, stayFromSearch } from './lib/search'
import { WidgetPage, parseWidgetSearch } from './routes/widget'
import { PreviewPage } from './routes/preview'
import { registrationsQuery } from './lib/register-api'
import { previewsQuery } from './lib/preview-api'
import { publicHotelQuery, roomTypeQuery } from './lib/public-queries'
import { LoginPage } from './routes/auth/login'
import { RegisterPage } from './routes/auth/register'
import { ForgotPasswordPage } from './routes/auth/forgot-password'
import { ResetPasswordPage } from './routes/auth/reset-password'
import { AuthCallbackPage, safeNext } from './routes/auth/callback'
import { AdminLoginPage } from './routes/auth/admin-login'
import { OwnerSignupPage } from './routes/auth/owner-signup'
import { UserLayout } from './routes/account/layout'
import { ProfilePage } from './routes/account/profile'
import { MyBookingsPage } from './routes/account/bookings'
import { TransactionsPage } from './routes/account/transactions'
import { PaymentMethodsPage } from './routes/account/payment-methods'
import { NotificationsPage } from './routes/account/notifications'
import { SettingsPage } from './routes/account/settings'
import { DeleteProfilePage } from './routes/account/delete'
import { DashboardLayout } from './routes/dashboard/layout'
import { OverviewPage } from './routes/dashboard/overview'
import { RoomsPage } from './routes/dashboard/rooms'
import { RoomDetailPage } from './routes/dashboard/room-detail'
import { BookingsPage } from './routes/dashboard/bookings'
import { GuestsPage } from './routes/dashboard/guests'
import { BOOKINGS_START, GUESTS_START, bookingSearchQuery, deskOverviewQuery, guestSearchQuery, roomQuery, roomStaysQuery, roomsQuery } from './lib/queries'
import { Logo } from './components/ui'
import { DesignSystemPage } from './routes/dashboard/design'
import { HotelsPage } from './routes/dashboard/hotels'
import { HotelDetailPage } from './routes/dashboard/hotel-detail'
import { HotelSetupPage } from './routes/dashboard/hotel-setup'
import { LookupsPage } from './routes/dashboard/lookups'
import { ReviewsPage } from './routes/dashboard/reviews'
import { StaffNotificationsPage } from './routes/dashboard/notifications'
import { EarningsPage } from './routes/dashboard/earnings'
import { TeamPage } from './routes/dashboard/team'
import { SettingsPage as PlatformSettingsPage } from './routes/dashboard/settings'
import { PlatformPage, platformQuery } from './routes/dashboard/platform'
import { DemoRequestPage, demoRequestsQuery } from './routes/dashboard/demo'
import { BillingPage, billingQuery } from './routes/dashboard/billing'
import { AcceptInvitePage } from './routes/auth/accept-invite'
import { ContentPage } from './routes/public/content'
import { PropertyAboutPage, PropertyLocationPage, PropertyReviewsPage, PropertyRoomsPage } from './routes/public/property-pages'
import { BlogIndexPage, BlogPostPage } from './routes/public/blog'
import { BrandContentPage, type BrandContentTab, BRAND_CONTENT_TABS } from './routes/dashboard/brand-content'
import { teamQuery } from './lib/team-queries'
import { amenitiesQuery, hotelQuery, hotelsQuery, lookupsQuery } from './lib/content-queries'

export const queryClient = new QueryClient({
  defaultOptions: { queries: {
    staleTime: 30_000, refetchOnWindowFocus: false,
    // A read that timed out has already kept someone waiting 20 s: show the error rather than start over three times.
    retry: (failures, err) => failures < 3 && !(err instanceof ApiRequestError && err.timedOut),
  } },
})

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Outlet,
  notFoundComponent: NotFound,
})

// --- public site (header, footer, promo banner) ---------------------------------------

/**
 * Stage 18.6: send this request to another kind of address (SaaS mode only). A full page load: each address
 * is its own site with its own sessions.
 */
function leaveFor(target: Parameters<typeof hrefOn>[0], href: string): Promise<never> {
  window.location.replace(hrefOn(target, href))
  return new Promise<never>(() => {})
}
/** Staff pages live on app.<root> (and admin.<root>); guest pages on the marketing and property sites. */
const staffOnly = ({ location }: { location: { href: string } }) => (site.staffArea ? undefined : leaveFor('app', location.href))
const guestsOnly = ({ location }: { location: { href: string } }) => (site.guestArea ? undefined : leaveFor('marketing', location.href))

const publicRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: '_public',
  beforeLoad: ({ location }) => {
    if (site.guestArea) return
    if (location.pathname === '/') throw redirect({ to: '/dashboard' })
    return leaveFor('marketing', location.href)
  },
  component: PublicLayout,
})

/** Home: the property's own page on {slug}.<root>, the Roomsville placeholder on the root, else the catalogue home. */
const landingRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: '/',
  validateSearch: parseStaySearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context: { queryClient: qc }, deps }) =>
    site.kind === 'property' && site.slug ? qc.ensureQueryData(publicHotelQuery(site.slug, stayFromSearch(deps)))
      // A single site picks its home from the owner_signup setting; a failed read falls back to the guest home.
      : site.kind === 'single' ? qc.ensureQueryData(ownerSignupQuery()).catch(() => undefined) : undefined,
  component: site.kind === 'property' ? function PropertyHome() { return <HotelPage slug={site.slug!} /> }
    : site.kind === 'marketing' ? MarketingPage : SingleSiteHome,
  errorComponent: ({ error }) => <ListingMissing error={error} noun="hotel" />,
})

/**
 * Stage 18.9: one site with no root domain. While it takes owner sign-ups it is the Roomsville platform, so its
 * home markets to hotels (guests still have /hotels and Find my booking); with sign-ups off it is a single hotel
 * group's own site and keeps the guest home.
 */
const ownerSignupQuery = () => queryOptions({ queryKey: ['owner-signup-open'], queryFn: ownerSignupOpen, staleTime: 60_000 })
function SingleSiteHome() {
  const open = useQuery(ownerSignupQuery())
  if (open.isPending) return <div className="grid min-h-[60vh] place-items-center"><LoadingSpinner /></div>
  return open.data === true ? <MarketingPage /> : <LandingPage />
}
/**
 * The guest's hotel pages (hotels list, compare, wishlist): every hotel on a single site, the organization's own on a
 * property site (the all-hotels catalogue waits for the Phase 2 marketplace). Elsewhere these go home.
 */
const hotelPagesOnly = () => { if (!site.hotelPages) throw redirect({ to: '/' }) }
/** This property site's organization (null anywhere else): already loaded by SiteGate. */
const propertySite = async (qc: QueryClient) =>
  site.kind === 'property' && site.slug ? propertySiteFrom(site.slug, await qc.ensureQueryData(siteStatusQuery(site.slug))) : null

const publicHotelsRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: '/hotels',
  validateSearch: parseHotelsSearch,
  beforeLoad: async ({ context: { queryClient: qc } }) => {
    hotelPagesOnly()
    // A one-hotel group's site has no hotels list: its Rooms are on the home page.
    const p = await propertySite(qc)
    if (p && !p.several) throw redirect({ to: '/', hash: 'rooms' })
  },
  component: site.kind === 'property' ? PropertyHotelsPage : PublicHotelsPage,
})

const publicHotelRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: '/hotels/$slug',
  validateSearch: parseStaySearch,
  // In SaaS mode a hotel's page is this property's home, a sister property's page on this same site, or the other
  // property's own address.
  beforeLoad: async ({ params, search, location, context: { queryClient: qc } }) => {
    if (site.catalogue) return
    if (site.kind === 'property' && params.slug === site.slug) throw redirect({ to: '/', search })
    if ((await propertySite(qc))?.owns(params.slug)) return
    return leaveFor({ slug: params.slug }, `/${location.searchStr}`)
  },
  loaderDeps: ({ search }) => search,
  loader: ({ context: { queryClient: qc }, params, deps }) =>
    qc.ensureQueryData(publicHotelQuery(params.slug, stayFromSearch(deps))),
  component: HotelPage,
  errorComponent: ({ error }) => <ListingMissing error={error} noun="hotel" />,
})

const publicRoomRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: '/rooms/$roomTypeId',
  validateSearch: parseStaySearch,
  loaderDeps: ({ search }) => search,
  loader: async ({ context: { queryClient: qc }, params, deps, location }) => {
    const room = await qc.ensureQueryData(roomTypeQuery(params.roomTypeId, stayFromSearch(deps)))
    // In SaaS mode a room is shown only on its own organization's property site.
    if (!site.catalogue && !(await propertySite(qc))?.owns(room.hotel.slug)) return leaveFor({ slug: room.hotel.slug }, location.href)
    return room
  },
  component: RoomPage,
  errorComponent: ({ error }) => <ListingMissing error={error} noun="room" />,
})

const compareRoute = createRoute({ getParentRoute: () => publicRoute, path: '/compare', beforeLoad: hotelPagesOnly, component: ComparePage })
const wishlistRoute = createRoute({ getParentRoute: () => publicRoute, path: '/wishlist', beforeLoad: hotelPagesOnly, component: WishlistPage })

/**
 * A property's own site has a page each for its Rooms, About, Reviews and Location (the home page previews them).
 * /about there is the hotel's, not Roomsville's content page, and /contact goes to Location. Elsewhere /rooms,
 * /reviews and /location go home.
 */
const propertyPage = <P extends string>(path: P, component: () => React.ReactNode) => createRoute({
  getParentRoute: () => publicRoute,
  path,
  validateSearch: parseStaySearch,
  beforeLoad: () => { if (site.kind !== 'property' || !site.slug) throw redirect({ to: '/' }) },
  loaderDeps: ({ search }) => search,
  loader: ({ context: { queryClient: qc }, deps }) => qc.ensureQueryData(publicHotelQuery(site.slug!, stayFromSearch(deps))),
  component,
  errorComponent: ({ error }) => <ListingMissing error={error} noun="hotel" />,
})
const propertyRoutes = [
  propertyPage('/rooms', PropertyRoomsPage),
  propertyPage('/reviews', PropertyReviewsPage),
  propertyPage('/location', PropertyLocationPage),
]

/** The booking page for a hold: `/book?hold=<hold group>`. */
const bookRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: '/book',
  validateSearch: (s: Record<string, unknown>): { hold?: string } => ({
    hold: typeof s.hold === 'string' && /^[0-9a-f-]{36}$/i.test(s.hold) ? s.hold : undefined,
  }),
  component: BookPage,
})

/** Find a booking (reference + email); `?reference=` prefills it. */
const findBookingRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: '/booking',
  validateSearch: (s: Record<string, unknown>): { reference?: string } => ({
    reference: typeof s.reference === 'string' && /^RV-[0-9A-F]{8}$/i.test(s.reference) ? s.reference.toUpperCase() : undefined,
  }),
  component: FindBookingPage,
})

/** A booking confirmation (the email comes from this tab, the guest's account, or the lookup form). */
const bookingRoute = createRoute({ getParentRoute: () => publicRoute, path: '/booking/$reference', component: BookingConfirmationPage })

/** Stage 18.7: "manage my booking" from the private link in a booking email (the token is in the #fragment). */
const manageBookingRoute = createRoute({ getParentRoute: () => publicRoute, path: '/manage', component: ManageBookingPage })

/** `?redirect=/somewhere` brings a guest back after signing in (same-site paths only). */
const redirectSearch = (s: Record<string, unknown>): { redirect?: string } => ({ redirect: safeNext(s.redirect) })

// --- guest (customer) auth -------------------------------------------------------------

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: redirectSearch,
  beforeLoad: async ({ search, location }) => {
    await guestsOnly({ location })
    await customerAuth.ready()
    if (customerAuth.user) throw redirect({ to: search.redirect ?? '/account' })
  },
  component: LoginPage,
})

const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/register',
  validateSearch: redirectSearch,
  beforeLoad: async ({ search, location }) => {
    await guestsOnly({ location })
    await customerAuth.ready()
    if (customerAuth.user) throw redirect({ to: search.redirect ?? '/account' })
  },
  component: RegisterPage,
})

const forgotPasswordRoute = createRoute({ getParentRoute: () => rootRoute, path: '/forgot-password', beforeLoad: guestsOnly, component: ForgotPasswordPage })

const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset-password',
  validateSearch: (s: Record<string, unknown>): { email?: string } => ({ email: typeof s.email === 'string' ? s.email : undefined }),
  component: ResetPasswordPage,
})

const authCallbackRoute = createRoute({ getParentRoute: () => rootRoute, path: '/auth/callback', component: AuthCallbackPage })

/** The guest's own area (Stage 11), inside the public site's header and footer. Signed-in guests only. */
const accountRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: '/account',
  beforeLoad: async ({ location }) => {
    await customerAuth.ready()
    if (!customerAuth.user) throw redirect({ to: '/login', search: { redirect: location.href } })
  },
  component: UserLayout,
})
const AccountWishlistPage = () => <WishlistPage embedded />
const accountIndexRoute = createRoute({ getParentRoute: () => accountRoute, path: '/', component: ProfilePage })
const myBookingsRoute = createRoute({ getParentRoute: () => accountRoute, path: '/bookings', component: MyBookingsPage })
const transactionsRoute = createRoute({ getParentRoute: () => accountRoute, path: '/transactions', component: TransactionsPage })
const accountWishlistRoute = createRoute({ getParentRoute: () => accountRoute, path: '/wishlist', component: AccountWishlistPage })
const paymentMethodsRoute = createRoute({ getParentRoute: () => accountRoute, path: '/payment-methods', component: PaymentMethodsPage })
const notificationsRoute = createRoute({ getParentRoute: () => accountRoute, path: '/notifications', component: NotificationsPage })
const settingsRoute = createRoute({ getParentRoute: () => accountRoute, path: '/settings', component: SettingsPage })
const deleteProfileRoute = createRoute({ getParentRoute: () => accountRoute, path: '/delete', component: DeleteProfilePage })
const accountChildren = [accountIndexRoute, myBookingsRoute, transactionsRoute, accountWishlistRoute, paymentMethodsRoute, notificationsRoute, settingsRoute, deleteProfileRoute]

// --- staff auth and dashboard --------------------------------------------------------

const adminLoginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/login',
  validateSearch: (s: Record<string, unknown>): { verified?: boolean; moved?: boolean } => ({
    ...(s.verified === 1 || s.verified === '1' || s.verified === true ? { verified: true } : {}),
    ...(s.moved === 1 || s.moved === '1' || s.moved === true ? { moved: true } : {}),
  }),
  beforeLoad: async ({ location }) => {
    await staffOnly({ location })
    await staffAuth.ready()
    if (staffAuth.user) throw redirect({ to: '/dashboard' })
  },
  component: AdminLoginPage,
})

/** Hotel owners sign up (Stage 18.4): account, organization and a pending property. */
const ownerSignupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/signup',
  beforeLoad: async ({ location }) => {
    await staffOnly({ location })
    // Owners sign up on app.<root>; admin.<root> is the Roomsville team's own address.
    if (site.kind === 'admin') await leaveFor('app', location.href)
    await staffAuth.ready()
    if (staffAuth.user) throw redirect({ to: '/dashboard' })
  },
  component: OwnerSignupPage,
})

const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dashboard',
  beforeLoad: async ({ location }) => {
    await staffOnly({ location })
    await staffAuth.ready()
    if (!staffAuth.user) throw redirect({ to: '/admin/login' })
    // Stage 18.8: admin.<root> is the super admin's address; hotel staff work on app.<root>.
    if (site.kind === 'admin' && staffAuth.user.role !== 'main_admin') return leaveFor('app', location.href)
    if (site.kind === 'admin' && location.pathname.replace(/\/$/, '') === '/dashboard') throw redirect({ to: '/dashboard/platform' })
    // Website managers work only on their hotels' websites (Postgres refuses them everything else).
    if (permissionsFor(staffAuth.user).websiteOnly && !/^\/dashboard\/hotels(\/[^/]+)?\/?$/.test(location.pathname)) {
      throw redirect({ to: '/dashboard/hotels' })
    }
  },
  component: DashboardLayout,
})

const overviewRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/',
  loader: ({ context: { queryClient: qc } }) =>
    Promise.all([qc.ensureQueryData(roomsQuery()), qc.ensureQueryData(deskOverviewQuery())]),
  component: OverviewPage,
})

const roomsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/rooms',
  loader: ({ context: { queryClient: qc } }) => qc.ensureQueryData(roomsQuery()),
  component: RoomsPage,
})

const roomDetailRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/rooms/$roomId',
  loader: ({ context: { queryClient: qc }, params }) =>
    Promise.all([
      qc.ensureQueryData(roomQuery(params.roomId)),
      qc.ensureQueryData(roomStaysQuery(params.roomId)),
    ]),
  component: RoomDetailPage,
})

const bookingsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/bookings',
  // ?show=to_confirm: opened from "call the guest" notifications and emails.
  validateSearch: (s: Record<string, unknown>): { show?: 'to_confirm' } => (s.show === 'to_confirm' ? { show: 'to_confirm' } : {}),
  loader: ({ context: { queryClient: qc } }) => qc.ensureQueryData(bookingSearchQuery(BOOKINGS_START)),
  component: BookingsPage,
})

const guestsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/guests',
  loader: ({ context: { queryClient: qc } }) => qc.ensureQueryData(guestSearchQuery(GUESTS_START)),
  component: GuestsPage,
})

const hotelsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/hotels',
  loader: ({ context: { queryClient: qc } }) => qc.ensureQueryData(hotelsQuery()),
  component: HotelsPage,
})

const hotelDetailRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/hotels/$hotelId',
  loader: ({ context: { queryClient: qc }, params }) =>
    Promise.all([qc.ensureQueryData(hotelQuery(params.hotelId)), qc.ensureQueryData(lookupsQuery())]),
  component: HotelDetailPage,
})

/** Stage 18.5: the setup wizard for a new property. */
const hotelSetupRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/hotels/$hotelId/setup',
  loader: ({ context: { queryClient: qc }, params }) =>
    Promise.all([qc.ensureQueryData(hotelQuery(params.hotelId)), qc.ensureQueryData(lookupsQuery())]),
  component: HotelSetupPage,
})

const lookupsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/reference',
  loader: ({ context: { queryClient: qc } }) => Promise.all([qc.ensureQueryData(lookupsQuery()), qc.ensureQueryData(amenitiesQuery())]),
  component: LookupsPage,
})

const reviewsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/reviews',
  loader: ({ context: { queryClient: qc } }) => qc.ensureQueryData(hotelsQuery()),
  component: ReviewsPage,
})

const staffNotificationsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/notifications',
  component: StaffNotificationsPage,
})

const earningsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/earnings',
  loader: ({ context: { queryClient: qc } }) => qc.ensureQueryData(hotelsQuery()),
  component: EarningsPage,
})

const teamRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/team',
  loader: ({ context: { queryClient: qc } }) => Promise.all([qc.ensureQueryData(teamQuery()), qc.ensureQueryData(hotelsQuery())]),
  component: TeamPage,
})

const platformSettingsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/settings',
  component: PlatformSettingsPage,
})

/* Brand and content (Stage 15): built-in content pages, pages the admin adds (/p/…) and the blog. */
const SYSTEM_PAGES = ['about', 'contact', 'help', 'privacy', 'terms'] as const
const systemPageRoutes = SYSTEM_PAGES.map((slug) =>
  site.kind === 'property' && slug === 'about' ? propertyPage('/about', PropertyAboutPage)
  : createRoute({
    getParentRoute: () => publicRoute, path: `/${slug}`,
    beforeLoad: () => { if (site.kind === 'property' && slug === 'contact') throw redirect({ to: '/location' }) },
    component: () => <ContentPage slug={slug} />,
  }))
const customPageRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: '/p/$slug',
  component: function CustomPage() { const { slug } = customPageRoute.useParams(); return <ContentPage key={slug} slug={slug} /> },
})
const blogIndexRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: '/blog',
  validateSearch: (s: Record<string, unknown>): { category?: string; page?: number } => ({
    category: typeof s.category === 'string' && /^[a-z0-9-]{1,60}$/.test(s.category) ? s.category : undefined,
    page: Number.isInteger(Number(s.page)) && Number(s.page) > 1 ? Math.min(Number(s.page), 1000) : undefined,
  }),
  component: BlogIndexPage,
})
const blogPostRoute = createRoute({ getParentRoute: () => publicRoute, path: '/blog/$slug', component: BlogPostPage })

const brandContentRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/brand-content',
  validateSearch: (s: Record<string, unknown>): { tab?: BrandContentTab; edit?: string } => ({
    tab: BRAND_CONTENT_TABS.includes(s.tab as BrandContentTab) ? (s.tab as BrandContentTab) : undefined,
    edit: typeof s.edit === 'string' && /^[0-9a-f-]{36}$|^new$/i.test(s.edit) ? s.edit : undefined,
  }),
  // Roomsville's own site content: the super admin's. Hotel staff edit their site on the hotel's Website card.
  beforeLoad: () => { if (!permissionsFor(staffAuth.user).isSuperAdmin) throw redirect({ to: '/dashboard/hotels' }) },
  component: BrandContentPage,
})
/** The plan's address for the area; the dashboard lives under /dashboard. */
const adminBrandContentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/brand-content',
  beforeLoad: async ({ search, location }) => {
    await staffOnly({ location })
    throw redirect({ to: '/dashboard/brand-content', search: search as never })
  },
})

/** Staff invite emails land here (the staff client reads the invite session from the URL). */
const acceptInviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/accept-invite',
  beforeLoad: staffOnly,
  component: AcceptInvitePage,
})

/** Stage 18.8: the super-admin panel (main admin only; the admin.<root> address opens on it). */
/** Billing: owners pay for their plan (the demo manager previews it in demo mode). */
const billingRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/billing',
  loader: ({ context: { queryClient: qc } }) => qc.ensureQueryData(billingQuery()),
  component: BillingPage,
})
const demoRequestRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/demo',
  loader: ({ context: { queryClient: qc } }) => qc.ensureQueryData(demoRequestsQuery()),
  component: DemoRequestPage,
})
const platformRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/platform',
  beforeLoad: () => {
    if (staffAuth.user?.role !== 'main_admin') throw redirect({ to: '/dashboard' })
  },
  loader: ({ context: { queryClient: qc } }) => Promise.all([qc.ensureQueryData(platformQuery()), qc.ensureQueryData(demoRequestsQuery('open')), qc.ensureQueryData(previewsQuery()), qc.ensureQueryData(registrationsQuery())]),
  component: PlatformPage,
})

const designRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/design',
  component: DesignSystemPage,
})

/** Stage 18.13: the embeddable booking widget (no header or footer: it lives in another site's iframe). */
const widgetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/widget',
  validateSearch: (s: Record<string, unknown>) => parseWidgetSearch(s, parseStaySearch(s)),
  component: WidgetPage,
})

/** A private preview for a hotel that hasn't signed up, on Roomsville's own address only (its code is in the #fragment). */
const previewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/preview',
  beforeLoad: () => (site.kind === 'single' || site.kind === 'marketing' ? undefined : leaveFor('marketing', `/preview${window.location.hash}`)),
  component: PreviewPage,
})

const routeTree = rootRoute.addChildren([
  previewRoute,
  widgetRoute,
  publicRoute.addChildren([landingRoute, publicHotelsRoute, publicHotelRoute, publicRoomRoute, compareRoute, wishlistRoute, ...propertyRoutes, bookRoute, findBookingRoute, bookingRoute, manageBookingRoute,
    ...systemPageRoutes, customPageRoute, blogIndexRoute, blogPostRoute,
    accountRoute.addChildren(accountChildren)]),
  loginRoute,
  registerRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  authCallbackRoute,
  adminLoginRoute,
  ownerSignupRoute,
  acceptInviteRoute,
  adminBrandContentRoute,
  dashboardRoute.addChildren([
    overviewRoute, roomsRoute, roomDetailRoute, bookingsRoute, guestsRoute, hotelsRoute, hotelDetailRoute, hotelSetupRoute, reviewsRoute, staffNotificationsRoute, lookupsRoute, designRoute,
    earningsRoute, teamRoute, platformSettingsRoute, brandContentRoute, platformRoute, demoRequestRoute, billingRoute,
  ]),
])

export const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 0,
  scrollRestoration: true,
  defaultPendingComponent: PagePending,
  defaultErrorComponent: ({ error }) => (
    <div className="mx-auto max-w-md p-10 text-center">
      <p className="text-lg font-semibold text-text">Something went wrong</p>
      <p className="mt-2 text-sm text-muted">{error instanceof Error ? error.message : String(error)}</p>
    </div>
  ),
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

function PagePending() {
  return (
    <div className="grid min-h-[40vh] place-items-center">
      <span className="size-8 animate-spin rounded-full border-[3px] border-focus border-t-brand-500" />
    </div>
  )
}

function NotFound() {
  return (
    <div className="grid min-h-screen place-items-center p-6 text-center">
      <div>
        <Logo />
        <p className="mt-8 text-5xl font-bold text-strong">404</p>
        <p className="mt-2 text-muted">This room doesn’t exist — yet.</p>
        <Link to="/" className="mt-6 inline-block font-semibold text-primary">Back home →</Link>
      </div>
    </div>
  )
}

/** Hotel or room page for something that isn't listed (removed, inactive or a bad link). */
function ListingMissing({ error, noun }: { error: unknown; noun: 'hotel' | 'room' }) {
  const missing = error instanceof ApiRequestError && (error.status === 404 || error.status === 400)
  return (
    <div className="mx-auto max-w-md px-4 py-20 text-center">
      <p className="text-2xl font-bold text-strong">{missing ? `This ${noun} isn't listed` : 'Something went wrong'}</p>
      <p className="mt-2 text-muted">{missing ? `It may have been removed or taken offline. (${error.message})` : error instanceof Error ? error.message : String(error)}</p>
      <Link to="/hotels" className="mt-6 inline-block font-semibold text-primary">Browse hotels →</Link>
    </div>
  )
}

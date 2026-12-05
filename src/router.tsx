import { QueryClient } from '@tanstack/react-query'
import {
  Link, Outlet, createRootRouteWithContext, createRoute, createRouter, redirect,
} from '@tanstack/react-router'
import { customerAuth, staffAuth } from './lib/auth'
import { LandingPage } from './routes/landing'
import { LoginPage } from './routes/auth/login'
import { RegisterPage } from './routes/auth/register'
import { ForgotPasswordPage } from './routes/auth/forgot-password'
import { ResetPasswordPage } from './routes/auth/reset-password'
import { AuthCallbackPage, safeNext } from './routes/auth/callback'
import { AdminLoginPage } from './routes/auth/admin-login'
import { AccountPage } from './routes/account/account'
import { DashboardLayout } from './routes/dashboard/layout'
import { OverviewPage } from './routes/dashboard/overview'
import { RoomsPage } from './routes/dashboard/rooms'
import { RoomDetailPage } from './routes/dashboard/room-detail'
import { BookingsPage } from './routes/dashboard/bookings'
import { GuestsPage } from './routes/dashboard/guests'
import { bookingsQuery, guestsQuery, roomQuery, roomsQuery } from './lib/queries'
import { Logo } from './components/ui'
import { DesignSystemPage } from './routes/dashboard/design'
import { HotelsPage } from './routes/dashboard/hotels'
import { HotelDetailPage } from './routes/dashboard/hotel-detail'
import { LookupsPage } from './routes/dashboard/lookups'
import { amenitiesQuery, hotelQuery, hotelsQuery, lookupsQuery } from './lib/content-queries'

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false } },
})

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Outlet,
  notFoundComponent: NotFound,
})

const landingRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: LandingPage })

/** `?redirect=/somewhere` brings a guest back after signing in (same-site paths only). */
const redirectSearch = (s: Record<string, unknown>): { redirect?: string } => ({ redirect: safeNext(s.redirect) })

// --- guest (customer) auth -------------------------------------------------------------

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: redirectSearch,
  beforeLoad: async ({ search }) => {
    await customerAuth.ready()
    if (customerAuth.user) throw redirect({ to: search.redirect ?? '/account' })
  },
  component: LoginPage,
})

const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/register',
  validateSearch: redirectSearch,
  beforeLoad: async ({ search }) => {
    await customerAuth.ready()
    if (customerAuth.user) throw redirect({ to: search.redirect ?? '/account' })
  },
  component: RegisterPage,
})

const forgotPasswordRoute = createRoute({ getParentRoute: () => rootRoute, path: '/forgot-password', component: ForgotPasswordPage })

const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset-password',
  validateSearch: (s: Record<string, unknown>): { email?: string } => ({ email: typeof s.email === 'string' ? s.email : undefined }),
  component: ResetPasswordPage,
})

const authCallbackRoute = createRoute({ getParentRoute: () => rootRoute, path: '/auth/callback', component: AuthCallbackPage })

const accountRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/account',
  beforeLoad: async ({ location }) => {
    await customerAuth.ready()
    if (!customerAuth.user) throw redirect({ to: '/login', search: { redirect: location.href } })
  },
  component: AccountPage,
})

// --- staff auth and dashboard --------------------------------------------------------

const adminLoginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/login',
  beforeLoad: async () => {
    await staffAuth.ready()
    if (staffAuth.user) throw redirect({ to: '/dashboard' })
  },
  component: AdminLoginPage,
})

const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dashboard',
  beforeLoad: async () => {
    await staffAuth.ready()
    if (!staffAuth.user) throw redirect({ to: '/admin/login' })
  },
  component: DashboardLayout,
})

const overviewRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/',
  loader: ({ context: { queryClient: qc } }) =>
    Promise.all([qc.ensureQueryData(roomsQuery()), qc.ensureQueryData(bookingsQuery())]),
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
      qc.ensureQueryData(bookingsQuery()),
      qc.ensureQueryData(guestsQuery()),
    ]),
  component: RoomDetailPage,
})

const bookingsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/bookings',
  loader: ({ context: { queryClient: qc } }) => qc.ensureQueryData(bookingsQuery()),
  component: BookingsPage,
})

const guestsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/guests',
  loader: ({ context: { queryClient: qc } }) =>
    Promise.all([qc.ensureQueryData(guestsQuery()), qc.ensureQueryData(bookingsQuery())]),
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

const lookupsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/reference',
  loader: ({ context: { queryClient: qc } }) => Promise.all([qc.ensureQueryData(lookupsQuery()), qc.ensureQueryData(amenitiesQuery())]),
  component: LookupsPage,
})

const designRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/design',
  component: DesignSystemPage,
})

const routeTree = rootRoute.addChildren([
  landingRoute,
  loginRoute,
  registerRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  authCallbackRoute,
  accountRoute,
  adminLoginRoute,
  dashboardRoute.addChildren([
    overviewRoute, roomsRoute, roomDetailRoute, bookingsRoute, guestsRoute, hotelsRoute, hotelDetailRoute, lookupsRoute, designRoute,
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

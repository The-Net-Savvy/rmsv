import { QueryClient } from '@tanstack/react-query'
import {
  Link, Outlet, createRootRouteWithContext, createRoute, createRouter, redirect,
} from '@tanstack/react-router'
import { auth } from './lib/auth'
import { LandingPage } from './routes/landing'
import { LoginPage } from './routes/login'
import { DashboardLayout } from './routes/dashboard/layout'
import { OverviewPage } from './routes/dashboard/overview'
import { RoomsPage } from './routes/dashboard/rooms'
import { RoomDetailPage } from './routes/dashboard/room-detail'
import { BookingsPage } from './routes/dashboard/bookings'
import { GuestsPage } from './routes/dashboard/guests'
import { bookingsQuery, guestsQuery, roomQuery, roomsQuery } from './lib/queries'
import { Logo } from './components/ui'
import { DesignSystemPage } from './routes/dashboard/design'

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false } },
})

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Outlet,
  notFoundComponent: NotFound,
})

const landingRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: LandingPage })

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  beforeLoad: async () => {
    await auth.ready()
    if (auth.user) throw redirect({ to: '/dashboard' })
  },
  component: LoginPage,
})

const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dashboard',
  beforeLoad: async () => {
    await auth.ready()
    if (!auth.user) throw redirect({ to: '/login' })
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

const designRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/design',
  component: DesignSystemPage,
})

const routeTree = rootRoute.addChildren([
  landingRoute,
  loginRoute,
  dashboardRoute.addChildren([overviewRoute, roomsRoute, roomDetailRoute, bookingsRoute, guestsRoute, designRoute]),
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

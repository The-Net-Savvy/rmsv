import { useState } from 'react'
import { Link, Outlet, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import {
  Bell, BedDouble, CalendarDays, Compass, Database, LayoutDashboard, LogOut, MapPin, RotateCcw, Users,
} from 'lucide-react'
import { Avatar, Logo, ThemeToggle } from '../../components/ui'
import { api, backendMode } from '../../lib/api'
import { auth, useAuth } from '../../lib/auth'
import { cn } from '../../lib/utils'

const NAV = [
  { to: '/dashboard', label: 'Overview', icon: LayoutDashboard, exact: true },
  { to: '/dashboard/rooms', label: 'Rooms', icon: BedDouble, exact: false },
  { to: '/dashboard/bookings', label: 'Bookings', icon: CalendarDays, exact: false },
  { to: '/dashboard/guests', label: 'Guests', icon: Users, exact: false },
] as const

export function DashboardLayout() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [resetting, setResetting] = useState(false)

  async function signOut() {
    await auth.signOut()
    navigate({ to: '/' })
  }

  async function resetData() {
    if (!api.resetDemoData) return
    setResetting(true)
    await api.resetDemoData()
    await qc.invalidateQueries()
    setResetting(false)
  }

  return (
    <div className="min-h-screen lg:pl-72">
      {/* Sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-72 flex-col p-4 lg:flex">
        <div className="flex h-full flex-col rounded-[32px] bg-surface p-5 shadow-card">
          <Link to="/" className="px-1"><Logo /></Link>
          <nav className="mt-10 space-y-1.5">
            {NAV.map(({ to, label, icon: Icon, exact }) => (
              <Link
                key={to}
                to={to}
                activeOptions={{ exact }}
                className="group flex items-center gap-3 rounded-2xl px-4 py-3 text-sm font-medium text-slate-500 transition hover:bg-slate-50 hover:text-slate-900 data-[status=active]:bg-brand-500 data-[status=active]:text-white data-[status=active]:shadow-[0_12px_24px_-12px_var(--color-brand-500)]"
              >
                <Icon className="size-5" /> {label}
              </Link>
            ))}
          </nav>

          <div className="mt-auto space-y-3">
            <div className="rounded-2xl bg-slate-50 p-4 text-xs text-slate-500">
              <p className="flex items-center gap-2 font-semibold text-slate-700">
                <Database className="size-4 text-brand-500" />
                {backendMode === 'supabase' ? 'Supabase connected' : 'Local demo data'}
              </p>
              <p className="mt-1.5 leading-relaxed">
                {backendMode === 'supabase' ? 'Changes are saved to your Supabase project.' : 'Changes are saved in this browser only.'}
              </p>
              {api.resetDemoData && (
                <button onClick={resetData} disabled={resetting} className="mt-3 inline-flex items-center gap-1.5 font-semibold text-accent-500 hover:text-accent-600 disabled:opacity-50">
                  <RotateCcw className={cn('size-3.5', resetting && 'animate-spin')} /> Reset demo data
                </button>
              )}
            </div>
            <div className="flex items-center gap-3 rounded-2xl border border-slate-200 p-3">
              <Avatar name={user?.name ?? 'User'} className="size-10 rounded-xl" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-slate-800">{user?.name}</p>
                <p className="truncate text-xs text-slate-400">{user?.email}</p>
              </div>
              <button onClick={signOut} aria-label="Sign out" title="Sign out" className="grid size-9 place-items-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                <LogOut className="size-4" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Top bar */}
      <header className="sticky top-0 z-20 bg-canvas/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-8">
          <Link to="/" className="lg:hidden"><Logo /></Link>
          <span className="hidden items-center gap-2 rounded-2xl border border-slate-200 bg-surface px-4 py-2.5 text-sm text-slate-600 lg:inline-flex">
            <MapPin className="size-4 text-accent-500" /> Roomsville Collection
          </span>
          <div className="flex items-center gap-2">
            <span className="hidden text-sm text-slate-400 sm:block">
              {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
            </span>
            <ThemeToggle />
            <button aria-label="Notifications" className="relative grid size-11 place-items-center rounded-2xl border border-slate-200 bg-surface text-slate-600">
              <Bell className="size-5" />
              <span className="absolute right-3 top-3 size-2 rounded-full bg-accent-500 ring-2 ring-surface" />
            </button>
            <button onClick={signOut} className="lg:hidden" aria-label="Sign out" title="Sign out">
              <Avatar name={user?.name ?? 'User'} />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-32 pt-2 sm:px-8 lg:pb-12">
        <Outlet />
      </main>

      {/* Mobile bottom bar — the concept's tab bar */}
      <nav className="fixed inset-x-4 bottom-4 z-30 flex items-center justify-around rounded-[28px] bg-surface px-2 py-3 shadow-soft lg:hidden">
        {NAV.map(({ to, label, icon: Icon, exact }, i) => (
          <Link
            key={to}
            to={to}
            activeOptions={{ exact }}
            aria-label={label}
            className="grid size-11 place-items-center rounded-full text-slate-300 transition data-[status=active]:bg-brand-500 data-[status=active]:text-white"
          >
            {i === 0 ? <Compass className="size-5" strokeWidth={2.4} /> : <Icon className="size-5" />}
          </Link>
        ))}
      </nav>
    </div>
  )
}

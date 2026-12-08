import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Monitor, Moon, Sun } from 'lucide-react'
import { Card, Switch } from '../../components/ui'
import { useAuth, customerAuth } from '../../lib/auth'
import { toast } from '../../lib/toast'
import { DEFAULT_SETTINGS, type ThemeSetting, type UserSettings } from '../../lib/types'
import { cn } from '../../lib/utils'
import { AccountHeading } from './layout'

const THEMES: { value: ThemeSetting; label: string; icon: typeof Sun }[] = [
  { value: 'system', label: 'Device', icon: Monitor }, { value: 'light', label: 'Light', icon: Sun }, { value: 'dark', label: 'Dark', icon: Moon },
]

/** Account → Settings: saved on the account (users.settings), so they follow the guest to any browser. */
export function SettingsPage() {
  const { user } = useAuth()
  const [saving, setSaving] = useState<keyof UserSettings | null>(null)
  if (!user?.profile) return null
  const settings = { ...DEFAULT_SETTINGS, ...user.profile.settings }

  async function save(change: UserSettings) {
    const key = Object.keys(change)[0] as keyof UserSettings
    setSaving(key)
    try {
      await customerAuth.updateAccount({ settings: change })
      toast.success('Settings saved')
    } catch (err) {
      toast.fromError(err, "Couldn't save your settings")
    } finally {
      setSaving(null)
    }
  }

  return (
    <>
      <AccountHeading page="account-settings" title="Settings" subtitle="Saved on your account, so they apply wherever you sign in." />
      <div className="space-y-6">
        <Card className="p-6">
          <h2 className="text-lg font-semibold text-strong">Appearance</h2>
          <p className="mt-1 text-sm text-muted">Applied when you sign in on any device.</p>
          <div role="radiogroup" aria-label="Theme" className="mt-4 grid max-w-md grid-cols-3 gap-2">
            {THEMES.map(({ value, label, icon: Icon }) => (
              <button key={value} type="button" role="radio" aria-checked={settings.theme === value} disabled={saving === 'theme'}
                onClick={() => settings.theme !== value && save({ theme: value })}
                className={cn('flex flex-col items-center gap-1.5 rounded-2xl border px-3 py-3 text-sm font-medium transition disabled:opacity-60',
                  settings.theme === value ? 'border-primary bg-primary-soft text-primary' : 'border-border bg-surface text-muted hover:border-border-strong hover:text-text')}>
                <Icon className="size-5" /> {label}
              </button>
            ))}
          </div>
        </Card>

        <Card className="space-y-5 p-6">
          <div>
            <h2 className="text-lg font-semibold text-strong">Email</h2>
            <p className="mt-1 text-sm text-muted">
              Booking confirmations, cancellations and refund emails are always sent: they're part of your booking. See them under <Link to="/account/notifications" className="font-semibold text-primary">Notifications</Link>.
            </p>
          </div>
          <Switch label="Trip reminders" hint="A reminder a few days before check-in."
            checked={settings.tripReminders} disabled={saving === 'tripReminders'} onChange={(v) => save({ tripReminders: v })} />
          <Switch label="Offers and news" hint="Occasional deals from Roomsville hotels. Off unless you turn it on."
            checked={settings.marketingEmails} disabled={saving === 'marketingEmails'} onChange={(v) => save({ marketingEmails: v })} />
        </Card>

        <Card className="p-6">
          <h2 className="text-lg font-semibold text-strong">Password</h2>
          <p className="mt-1 text-sm text-muted">We'll email you a link to choose a new one.</p>
          <Link to="/forgot-password" className="mt-4 inline-flex h-9 items-center rounded-2xl border border-border bg-surface px-3.5 text-sm font-semibold text-text hover:border-border-strong">
            Change password
          </Link>
        </Card>
      </div>
    </>
  )
}

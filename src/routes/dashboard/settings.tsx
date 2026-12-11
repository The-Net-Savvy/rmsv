import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Clock, CreditCard, Mail, Phone, Store } from 'lucide-react'
import { BannerBar, PageBanner } from '../../components/PageBanner'
import { ToneBadge } from '../../components/shared'
import { Button, Card, ErrorNote, Field, Input, Skeleton, Switch, Textarea } from '../../components/ui'
import { IMG } from '../../lib/seed'
import { platformSettingsQuery, useUpdateSettings } from '../../lib/team-queries'
import { toast } from '../../lib/toast'
import type { PlatformSettings } from '../../lib/types'

const PROVIDER_NOTE: Record<string, string> = {
  paystack: 'Paystack is set up on this server: Pay now takes real (test-mode) card payments.',
  simulated: 'This server simulates Paystack (demo mode or local development): no money moves.',
  none: 'Paystack is not set up on this server (no secret key), so Pay now is not offered whatever this switch says.',
}

export function SettingsPage() {
  const { data, error, isPending } = useQuery(platformSettingsQuery())
  return (
    <div>
      <PageBanner
        image={IMG.pool}
        chip={data ? (data.canEdit ? 'You can change these' : 'Read only: main admins change these') : 'Loading settings'}
        eyebrow="Settings"
        title="How Roomsville"
        accent="works for everyone."
        subtitle="Platform-wide settings. Each hotel still chooses its own payment options and policies on its hotel page."
        overlap
      />
      <BannerBar><p className="px-3 py-2 text-sm text-muted">Changes apply straight away, on the public site too.</p></BannerBar>
      <div className="mt-6">
        {error ? <ErrorNote>{error.message}</ErrorNote>
          : isPending ? <Skeleton className="h-96 rounded-3xl" />
          : <SettingsForms key={JSON.stringify(data)} settings={data} />}
      </div>
    </div>
  )
}

function SettingsForms({ settings }: { settings: PlatformSettings }) {
  const save = useUpdateSettings()
  const ro = !settings.canEdit
  const [hold, setHold] = useState(String(settings.holdMinutes))
  const [contact, setContact] = useState(settings.contact)
  const provider = settings.paymentProvider ?? 'none'

  const saveContact = (e: FormEvent) => {
    e.preventDefault()
    save.mutate({ contactEmail: contact.email, contactPhone: contact.phone, contactAddress: contact.address }, {
      onSuccess: () => toast.success('Contact details saved', { description: 'The site footer shows them now.' }),
      onError: (err) => toast.fromError(err, 'Could not save the contact details'),
    })
  }
  const saveHold = (e: FormEvent) => {
    e.preventDefault()
    const n = Number(hold)
    if (!Number.isInteger(n) || n < 1 || n > 60) return
    save.mutate({ holdMinutes: n }, {
      onSuccess: () => toast.success(`Rooms are now held for ${n} minute${n === 1 ? '' : 's'}`),
      onError: (err) => toast.fromError(err, 'Could not change the hold time'),
    })
  }
  const holdOk = /^\d+$/.test(hold) && Number(hold) >= 1 && Number(hold) <= 60

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card className="space-y-4 p-6">
        <h2 className="flex items-center gap-2 font-semibold text-strong"><CreditCard className="size-5 text-primary" /> Payments</h2>
        <Switch
          label="Offer Pay now (online payment)"
          hint={settings.onlinePayments === 'on'
            ? 'Guests can pay by card at checkout, at hotels that accept it.'
            : 'Off: every new booking is pay at the hotel. Payments already started still complete.'}
          checked={settings.onlinePayments === 'on'}
          disabled={ro || save.isPending}
          onChange={(on) => save.mutate({ onlinePayments: on ? 'on' : 'off' }, {
            onSuccess: () => toast.success(on ? 'Pay now is back on' : 'Pay now is off for every hotel'),
            onError: (err) => toast.fromError(err, 'Could not change online payments'),
          })}
        />
        <div className="rounded-2xl bg-surface-2 p-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-strong">This server:</span>
            <ToneBadge tone={provider === 'paystack' ? 'success' : provider === 'simulated' ? 'info' : 'neutral'}>
              {provider === 'paystack' ? 'Paystack' : provider === 'simulated' ? 'Simulated' : 'Not set up'}
            </ToneBadge>
            <ToneBadge tone={settings.emailMode === 'resend' ? 'success' : 'info'}>Emails: {settings.emailMode === 'resend' ? 'sent with Resend' : 'logged, not sent'}</ToneBadge>
          </div>
          <p className="mt-2 text-muted">{PROVIDER_NOTE[provider]}</p>
          <p className="mt-1 text-xs text-subtle">Keys live on the server (Supabase secrets), never in this page.</p>
        </div>
      </Card>

      <Card className="space-y-4 p-6">
        <h2 className="flex items-center gap-2 font-semibold text-strong"><Store className="size-5 text-primary" /> Hotel sign-ups</h2>
        <Switch
          label="Let hotel owners sign up"
          hint={settings.ownerSignup === 'on'
            ? 'Anyone can create an owner account with a new property at /signup. It stays pending until you approve it.'
            : 'Off: /signup is closed and the server refuses new owner accounts. Use this for a single hotel group\'s own site.'}
          checked={settings.ownerSignup === 'on'}
          disabled={ro || save.isPending}
          onChange={(on) => save.mutate({ ownerSignup: on ? 'on' : 'off' }, {
            onSuccess: () => toast.success(on ? 'Hotel sign-ups are open' : 'Hotel sign-ups are closed'),
            onError: (err) => toast.fromError(err, 'Could not change hotel sign-ups'),
          })}
        />
      </Card>

      <Card className="p-6">
        <form onSubmit={saveHold} className="space-y-4">
          <h2 className="flex items-center gap-2 font-semibold text-strong"><Clock className="size-5 text-primary" /> Holding rooms</h2>
          <Field label="Minutes a room stays held while a guest checks out" hint="1 to 60. Holds already running keep their time.">
            <Input type="number" min={1} max={60} value={hold} disabled={ro} onChange={(e) => setHold(e.target.value)} />
          </Field>
          {!holdOk && <p className="text-xs text-danger">Use a whole number from 1 to 60.</p>}
          {!ro && <Button type="submit" disabled={!holdOk || Number(hold) === settings.holdMinutes || save.isPending}>Save</Button>}
        </form>
      </Card>

      <Card className="p-6 lg:col-span-2">
        <form onSubmit={saveContact} className="space-y-4">
          <h2 className="flex items-center gap-2 font-semibold text-strong"><Mail className="size-5 text-primary" /> Contact details</h2>
          <p className="text-sm text-muted">Shown to guests in the site footer. Leave a field empty to hide it.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Email">
              <Input type="email" value={contact.email} disabled={ro} maxLength={200} onChange={(e) => setContact({ ...contact, email: e.target.value })} placeholder="hello@yourhotels.com" />
            </Field>
            <Field label="Phone">
              <div className="relative">
                <Phone className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-subtle" />
                <Input value={contact.phone} disabled={ro} maxLength={40} onChange={(e) => setContact({ ...contact, phone: e.target.value })} className="pl-10" />
              </div>
            </Field>
          </div>
          <Field label="Address (optional)">
            <Textarea rows={2} value={contact.address} disabled={ro} maxLength={300} onChange={(e) => setContact({ ...contact, address: e.target.value })} />
          </Field>
          {save.error && <ErrorNote>{save.error.message}</ErrorNote>}
          {!ro && <Button type="submit" disabled={save.isPending || JSON.stringify(contact) === JSON.stringify(settings.contact)}>Save contact details</Button>}
        </form>
      </Card>
    </div>
  )
}

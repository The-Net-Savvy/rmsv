import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { AlertTriangle, Check, X } from 'lucide-react'
import { Button, Card, ErrorNote, Field, Input, Skeleton } from '../../components/ui'
import { accountApi, deletionBlockersQuery } from '../../lib/account-api'
import { useAuth } from '../../lib/auth'
import { ApiRequestError } from '../../lib/http'
import { toast } from '../../lib/toast'
import { fmtDate } from '../../lib/utils'
import { AccountHeading } from './layout'

/** Account → Delete profile. Refused while a stay is upcoming; bookings stay with the hotels. */
export function DeleteProfilePage() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const { data: blockers, error, isPending, refetch } = useQuery(deletionBlockersQuery(user?.id))
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  if (!user) return null
  const matches = typed.trim().toLowerCase() === user.email.toLowerCase()

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true); setProblem(null)
    try {
      // Leave the guarded area first, or the guard sends us to /login when the session ends.
      await accountApi.deleteAccount(typed)
      await navigate({ to: '/' })
      toast.success('Your account was deleted')
    } catch (err) {
      setProblem(err instanceof ApiRequestError && err.status === 0
        ? "We couldn't reach the booking service, so nothing was deleted. Check your connection and try again."
        : (err as Error).message)
      if (err instanceof ApiRequestError && err.status === 409) refetch()
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <AccountHeading page="account-delete" title="Delete profile" subtitle="Permanently close your account." />
      <div className="grid gap-6 xl:grid-cols-2">
        <Card className="space-y-4 p-6">
          <h2 className="text-lg font-semibold text-strong">What happens</h2>
          <ul className="space-y-2 text-sm">
            {['Your sign-in, profile and settings', 'Your wishlist', 'Your saved cards'].map((t) => (
              <li key={t} className="flex gap-2 text-text"><X className="mt-0.5 size-4 shrink-0 text-danger" /> {t} are deleted.</li>
            ))}
            <li className="flex gap-2 text-text"><Check className="mt-0.5 size-4 shrink-0 text-success" />
              Past bookings stay with the properties (they keep the name and email on each booking for their records), but they're no longer linked to an account.</li>
            <li className="flex gap-2 text-text"><Check className="mt-0.5 size-4 shrink-0 text-success" />
              Refunds already on their way still reach your card.</li>
          </ul>
          <p className="text-sm text-muted">This can't be undone. You can register again with the same email later, but it will be a new, empty account.</p>
        </Card>

        <Card className="space-y-4 p-6">
          {error ? <ErrorNote>{error.message}</ErrorNote>
            : isPending ? <Skeleton className="h-40" />
            : blockers.length > 0 ? (
              <div className="space-y-3">
                <p className="flex items-center gap-2 font-semibold text-strong"><AlertTriangle className="size-5 text-warning" /> You have {blockers.length === 1 ? 'an upcoming stay' : `${blockers.length} upcoming stays`}</p>
                <p className="text-sm text-muted">Cancel {blockers.length === 1 ? 'it' : 'them'} or wait until {blockers.length === 1 ? 'it ends' : 'they end'} before deleting your account.</p>
                <ul className="space-y-2">
                  {blockers.map((b) => (
                    <li key={b.reference} className="flex items-center justify-between gap-3 rounded-2xl bg-surface-2 px-4 py-3 text-sm">
                      <span className="min-w-0"><span className="font-medium text-text">{b.hotelName}</span><br />
                        <span className="text-muted">{fmtDate(b.checkIn, { day: 'numeric', month: 'short' })} – {fmtDate(b.checkOut, { day: 'numeric', month: 'short', year: 'numeric' })}</span></span>
                      <Link to="/booking/$reference" params={{ reference: b.reference }} className="shrink-0 font-mono text-xs font-semibold text-primary hover:underline">{b.reference}</Link>
                    </li>
                  ))}
                </ul>
                <Link to="/account/bookings" className="inline-block text-sm font-semibold text-primary hover:underline">Go to my bookings</Link>
              </div>
            ) : (
              <form onSubmit={submit} className="space-y-4">
                <Field label={`Type ${user.email} to confirm`}>
                  <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} inputMode="email" placeholder={user.email} />
                </Field>
                {problem && <div role="alert"><ErrorNote>{problem}</ErrorNote></div>}
                <Button type="submit" variant="danger" loading={busy} disabled={!matches}>Delete my account</Button>
              </form>
            )}
        </Card>
      </div>
    </>
  )
}

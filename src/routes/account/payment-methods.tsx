import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CreditCard, ShieldCheck, Star, Trash2 } from 'lucide-react'
import { ToneBadge } from '../../components/shared/StatusBadge'
import { Button, Card, ConfirmModal, ErrorNote, Skeleton } from '../../components/ui'
import { accountApi, cardExpired, cardLabel, myCardsQuery } from '../../lib/account-api'
import { useAuth } from '../../lib/auth'
import { toast } from '../../lib/toast'
import type { SavedCard, SavedCards } from '../../lib/types'
import { cn } from '../../lib/utils'
import { AccountHeading } from './layout'

const pad = (n: number) => String(n).padStart(2, '0')

/**
 * Account → Payment methods: cards kept after paying online. The default is saved on the account
 * (users.default_payment_method_id), so it survives a refresh and signing in again.
 */
export function PaymentMethodsPage() {
  const { user } = useAuth()
  const qc = useQueryClient()
  const query = myCardsQuery(user?.id)
  const { data, error, isPending } = useQuery(query)
  const [removing, setRemoving] = useState<SavedCard | null>(null)
  const done = (next: SavedCards) => qc.setQueryData(query.queryKey, next)

  const setDefault = useMutation({
    mutationFn: (c: SavedCard) => accountApi.setDefaultCard(c.id),
    onSuccess: (next, c) => { done(next); toast.success(`${cardLabel(c)} is now your default card`) },
    onError: (err) => toast.fromError(err, "Couldn't change your default card"),
  })
  const remove = useMutation({
    mutationFn: (c: SavedCard) => accountApi.removeCard(c.id),
    onSuccess: (next, c) => {
      done(next)
      setRemoving(null)
      const now = next.items.find((x) => x.id === next.defaultId)
      toast.success(`Removed ${cardLabel(c)}${c.id === data?.defaultId && now ? `. ${cardLabel(now)} is now your default` : ''}`)
    },
    onError: (err) => toast.fromError(err, "Couldn't remove the card"),
  })

  return (
    <>
      <AccountHeading page="account-payment-methods" title="Payment methods" subtitle="Cards you've paid with online. Pick the one you'd like to use by default." />
      {error ? <ErrorNote>{error.message}</ErrorNote>
        : isPending ? <div className="grid gap-4 md:grid-cols-2">{[0, 1].map((i) => <Skeleton key={i} className="h-40 rounded-3xl" />)}</div>
        : data.items.length === 0 ? (
          <Card className="p-10 text-center">
            <CreditCard className="mx-auto size-9 text-primary" />
            <p className="mt-3 font-semibold text-strong">No saved cards</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted">When you pay for a booking with a card while signed in, the card is saved here. There's no form for typing in card numbers.</p>
          </Card>
        ) : (
          <ul className="grid gap-4 md:grid-cols-2">
            {data.items.map((c) => {
              const isDefault = c.id === data.defaultId
              const expired = cardExpired(c)
              return (
                <li key={c.id}>
                  <Card className={cn('flex h-full flex-col gap-4 p-5', isDefault && 'ring-2 ring-primary')}>
                    <div className="flex items-start justify-between gap-3">
                      <span className="grid size-11 place-items-center rounded-2xl bg-primary-soft text-primary"><CreditCard className="size-5" /></span>
                      <div className="flex flex-wrap justify-end gap-1.5">
                        {isDefault && <ToneBadge tone="info" dot={false}><Star className="size-3" /> Default</ToneBadge>}
                        {expired && <ToneBadge tone="danger">Expired</ToneBadge>}
                        {c.provider === 'simulated' && <ToneBadge tone="accent" dot={false}>Test card</ToneBadge>}
                      </div>
                    </div>
                    <div>
                      <p className="text-lg font-semibold tracking-wide text-strong">{cardLabel(c)}</p>
                      <p className="text-sm text-muted">Expires {pad(c.expMonth)}/{String(c.expYear).slice(-2)}{c.bank ? ` · ${c.bank}` : ''}</p>
                    </div>
                    <div className="mt-auto flex flex-wrap gap-2">
                      {!isDefault && (
                        <Button size="sm" variant="outline" loading={setDefault.isPending && setDefault.variables?.id === c.id} disabled={expired || setDefault.isPending}
                          onClick={() => setDefault.mutate(c)} title={expired ? 'An expired card cannot be the default' : undefined}>
                          <Star className="size-4" /> Set as default
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => setRemoving(c)}><Trash2 className="size-4" /> Remove</Button>
                    </div>
                  </Card>
                </li>
              )
            })}
          </ul>
        )}
      <p className="mt-6 flex items-start gap-2 text-xs text-subtle">
        <ShieldCheck className="mt-0.5 size-4 shrink-0" />
        Roomsville never sees or stores your card number. We keep only the card type, last four digits and expiry date; Paystack holds the card itself.
      </p>
      <ConfirmModal open={!!removing} title={`Remove ${removing ? cardLabel(removing) : 'card'}?`} confirmLabel="Remove card" loading={remove.isPending}
        message={<>The card is removed from your account. Past payments made with it are not affected.{removing?.id === data?.defaultId && data && data.items.length > 1 ? ' Your most recently used other card becomes the default.' : ''}</>}
        onConfirm={() => removing && remove.mutate(removing)} onClose={() => !remove.isPending && setRemoving(null)} />
    </>
  )
}

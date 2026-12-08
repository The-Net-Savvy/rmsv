import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowDownLeft, ArrowUpRight, ReceiptText } from 'lucide-react'
import { Card, ErrorNote, Skeleton } from '../../components/ui'
import { myTransactionsQuery } from '../../lib/account-api'
import { useAuth } from '../../lib/auth'
import { cn, moneyExact, moneyTotals } from '../../lib/utils'
import { AccountHeading } from './layout'

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Account → Transactions: every payment and refund for this account's bookings (the server's ledger). */
export function TransactionsPage() {
  const { user } = useAuth()
  const { data, error, isPending } = useQuery(myTransactionsQuery(user?.id))
  const net = moneyTotals((data ?? []).map((t) => ({ amount: t.amount, currency: t.currency })))

  return (
    <>
      <AccountHeading page="account-transactions" title="Transactions" subtitle="Online payments and refunds for your bookings. Pay-at-the-hotel stays are settled with the hotel.">
        {data && data.length > 0 && (
          <p className="text-sm text-muted">Net paid: <span className="font-semibold text-strong">{net}</span></p>
        )}
      </AccountHeading>
      {error ? <ErrorNote>{error.message}</ErrorNote>
        : isPending ? <Skeleton className="h-64 rounded-3xl" />
        : data.length === 0 ? (
          <Card className="p-10 text-center">
            <ReceiptText className="mx-auto size-9 text-primary" />
            <p className="mt-3 font-semibold text-strong">No transactions yet</p>
            <p className="mt-1 text-sm text-muted">When you pay for a booking online, the payment (and any refund) is listed here.</p>
          </Card>
        ) : (
          <Card className="overflow-hidden">
            <ul className="divide-y divide-border">
              {data.map((t) => {
                const refund = t.kind === 'refund'
                const Icon = refund ? ArrowDownLeft : ArrowUpRight
                return (
                  <li key={t.id} className="flex items-center gap-4 px-5 py-4">
                    <span className={cn('grid size-10 shrink-0 place-items-center rounded-2xl', refund ? 'bg-success-soft text-success' : 'bg-primary-soft text-primary')}>
                      <Icon className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-text">
                        {refund ? 'Refund' : 'Payment'} · <Link to="/booking/$reference" params={{ reference: t.bookingReference }} className="text-primary hover:underline">{t.bookingReference}</Link> at {t.hotel.name}
                      </p>
                      <p className="truncate text-xs text-subtle">
                        {when(t.createdAt)} · <span className="font-mono">{refund ? t.refundReference : t.paymentReference}</span>
                        {t.provider === 'simulated' && ' · simulated (test) payment'}
                      </p>
                    </div>
                    <p className={cn('shrink-0 text-right font-semibold tabular-nums', refund ? 'text-success' : 'text-strong')}>
                      {refund ? '+' : '−'}{moneyExact(Math.abs(t.amount), t.currency)}
                    </p>
                  </li>
                )
              })}
            </ul>
          </Card>
        )}
    </>
  )
}

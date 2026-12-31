import { useQuery } from '@tanstack/react-query'
import { unitPerformanceQuery } from '../../lib/unit-api'
import { money } from '../../lib/utils'
import { Card, ErrorNote, Skeleton } from '../ui'

/** How each unit did in a period: nights sold out of those on offer, the average night and what it earned. */
export function UnitPerformanceCard({ from, to, hotelId = null, top }: { from: string; to: string; hotelId?: string | null; top?: number }) {
  const { data, error, isPending } = useQuery(unitPerformanceQuery(from, to))
  const rows = (data ?? []).filter((u) => !hotelId || u.hotelId === hotelId)
  const several = new Set(rows.map((u) => u.hotelId)).size > 1
  return (
    <Card className="overflow-hidden">
      <div className="px-5 pt-5 sm:px-6">
        <h2 className="font-semibold text-strong">How each unit is doing</h2>
        <p className="text-xs text-muted">Nights booked in this period. A stay's price is spread over its nights.</p>
      </div>
      {error ? <div className="p-5"><ErrorNote>{error.message}</ErrorNote></div>
        : isPending ? <div className="p-5"><Skeleton className="h-32 rounded-2xl" /></div>
        : rows.length === 0 ? <p className="m-5 rounded-2xl bg-surface-2 p-4 text-sm text-muted">No units to show yet.</p>
        : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="bg-surface-2 text-xs uppercase tracking-wide text-muted">
                <tr><th className="px-5 py-2.5 sm:px-6">Unit</th><th className="px-3 py-2.5">Occupancy</th><th className="px-3 py-2.5 text-right">Nights</th>
                  <th className="px-3 py-2.5 text-right">Average night</th><th className="px-5 py-2.5 text-right sm:px-6">Earned</th></tr>
              </thead>
              <tbody>
                {rows.slice(0, top).map((u) => {
                  const pct = u.days ? Math.round((u.nights / u.days) * 100) : 0
                  return (
                    <tr key={u.roomId} className="border-t border-border">
                      <td className="px-5 py-3 sm:px-6"><p className="font-medium text-strong">{u.name}</p><p className="text-xs text-subtle">{several ? `${u.hotelName} · ` : ''}{u.typeName}</p></td>
                      <td className="px-3 py-3">
                        <span className="flex items-center gap-2"><span className="h-2 w-24 overflow-hidden rounded-full bg-surface-3"><span className="block h-full rounded-full bg-primary" style={{ width: `${Math.min(100, pct)}%` }} /></span>
                          <span className="font-semibold text-text">{pct}%</span></span>
                      </td>
                      <td className="px-3 py-3 text-right">{u.nights} of {u.days}</td>
                      <td className="px-3 py-3 text-right">{u.nights ? money(u.amount / u.nights, u.currency) : '–'}</td>
                      <td className="px-5 py-3 text-right font-semibold text-strong sm:px-6">{money(u.amount, u.currency)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
    </Card>
  )
}

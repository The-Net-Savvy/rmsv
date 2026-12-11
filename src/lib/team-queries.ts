import { keepPreviousData, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { teamApi } from './team-api'
import type { EarningsQuery, PlatformSettingsPatch, StaffInput, StaffPatch, TransactionQuery } from './types'

export const teamQuery = () => queryOptions({ queryKey: ['team'], queryFn: () => teamApi.team() })

// Money lives under ['bookings']: every booking change and every live staff notice refreshes it.
export const earningsQuery = (q: EarningsQuery) => queryOptions({
  queryKey: ['bookings', 'money', 'earnings', q],
  queryFn: () => teamApi.earnings(q),
  placeholderData: keepPreviousData,
  refetchInterval: 60_000,
})
export const transactionsQuery = (q: TransactionQuery) => queryOptions({
  queryKey: ['bookings', 'money', 'transactions', q],
  queryFn: () => teamApi.transactions(q),
  placeholderData: keepPreviousData,
  refetchInterval: 60_000,
})

export const platformSettingsQuery = () => queryOptions({ queryKey: ['config', 'platform'], queryFn: () => teamApi.settings() })

function useInvalidating<A, R>(fn: (a: A) => Promise<R>, keys: string[][]) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSuccess: () => Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey }))) })
}

export const useAddStaff = () => useInvalidating((input: StaffInput) => teamApi.addStaff(input), [['team']])
export const useUpdateStaff = () => useInvalidating(({ id, patch }: { id: string; patch: StaffPatch }) => teamApi.updateStaff(id, patch), [['team']])
export const useRemoveStaff = () => useInvalidating(({ id, organizationId }: { id: string; organizationId?: string }) => teamApi.removeStaff(id, organizationId), [['team']])
export const useResendInvite = () => useInvalidating((id: string) => teamApi.resendInvite(id), [['team']])
// Settings feed the hold length, Pay now and the footer, all under ['config'], and owner sign-up (the single site's home).
export const useUpdateSettings = () => useInvalidating((patch: PlatformSettingsPatch) => teamApi.updateSettings(patch), [['config'], ['cms'], ['owner-signup-open']])

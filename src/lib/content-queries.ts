import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { content } from './content-api'
import type { AmenityInput, HotelPatch, HotelSettingsPatch, LookupItemInput, ServiceInput, SetupStep } from './types'

export const hotelsQuery = () => queryOptions({ queryKey: ['hotels'], queryFn: () => content.listHotels() })
export const hotelQuery = (id: string) => queryOptions({ queryKey: ['hotels', id], queryFn: () => content.getHotel(id) })
export const lookupsQuery = () => queryOptions({ queryKey: ['lookups'], queryFn: () => content.listLookups() })
export const amenitiesQuery = () => queryOptions({ queryKey: ['amenities'], queryFn: () => content.listAmenities() })

/** Hotel changes show on the hotel list and detail, and in the rooms they hold (names, check-in times). */
function useHotelMutation<V>(fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => Promise.all([
      qc.invalidateQueries({ queryKey: ['hotels'] }),
      qc.invalidateQueries({ queryKey: ['rooms'] }),
      qc.invalidateQueries({ queryKey: ['bookings'] }),
      qc.invalidateQueries({ queryKey: ['public'] }),
      qc.invalidateQueries({ queryKey: ['site-status'] }),
    ]),
  })
}

export const useUpdateHotel = () => useHotelMutation(({ id, patch }: { id: string; patch: HotelPatch }) => content.updateHotel(id, patch))
export const useUpdateSettings = () =>
  useHotelMutation(({ hotelId, patch }: { hotelId: string; patch: HotelSettingsPatch }) => content.updateSettings(hotelId, patch))
export const useCreateService = () =>
  useHotelMutation(({ hotelId, input }: { hotelId: string; input: ServiceInput }) => content.createService(hotelId, input))
export const useUpdateService = () =>
  useHotelMutation(({ id, patch }: { id: string; patch: Partial<ServiceInput> }) => content.updateService(id, patch))
export const useDeleteService = () => useHotelMutation((id: string) => content.deleteService(id))
export const useUploadPhoto = () =>
  useHotelMutation(({ roomTypeId, file }: { roomTypeId: string; file: File }) => content.uploadPhoto(roomTypeId, file))
export const useMovePhoto = () => useHotelMutation(({ id, sortOrder }: { id: string; sortOrder: number }) => content.movePhoto(id, sortOrder))
export const useDeletePhoto = () => useHotelMutation((id: string) => content.deletePhoto(id))
export const useUploadLogo = () => useHotelMutation(({ hotelId, file }: { hotelId: string; file: File }) => content.uploadLogo(hotelId, file))
export const useRemoveLogo = () => useHotelMutation((hotelId: string) => content.removeLogo(hotelId))
/** Stage 18.5: the setup wizard. */
export const useSetSetupStep = () => useHotelMutation(({ hotelId, step }: { hotelId: string; step: SetupStep }) => content.setSetupStep(hotelId, step))
export const useSubmitForReview = () => useHotelMutation((hotelId: string) => content.submitForReview(hotelId))
export const useResolveSamples = () => useHotelMutation(({ hotelId, action }: { hotelId: string; action: 'keep' | 'remove' }) => content.resolveSamples(hotelId, action))

function useLookupMutation<V>(fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: ['lookups'] }) })
}
export const useCreateLookupItem = () =>
  useLookupMutation(({ list, input }: { list: string; input: LookupItemInput & { label: string } }) => content.createLookupItem(list, input))
export const useUpdateLookupItem = () =>
  useLookupMutation(({ id, patch }: { id: string; patch: LookupItemInput }) => content.updateLookupItem(id, patch))
export const useDeleteLookupItem = () => useLookupMutation((id: string) => content.deleteLookupItem(id))

function useAmenityMutation<V>(fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['amenities'] }), qc.invalidateQueries({ queryKey: ['hotels'] }), qc.invalidateQueries({ queryKey: ['public'] })]),
  })
}
export const useCreateAmenity = () => useAmenityMutation((input: AmenityInput) => content.createAmenity(input))
export const useUpdateAmenity = () =>
  useAmenityMutation(({ id, patch }: { id: string; patch: Partial<AmenityInput> }) => content.updateAmenity(id, patch))
export const useDeleteAmenity = () => useAmenityMutation((id: string) => content.deleteAmenity(id))

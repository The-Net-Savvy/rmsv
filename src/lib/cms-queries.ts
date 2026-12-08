import { keepPreviousData, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { cmsApi } from './cms-api'
import { ApiRequestError } from './http'
import type { BlogCategoryInput, BlogPostInput, CmsPageInput, EnquiryFilter, EnquiryStatus, SitePatch } from './types'

/** Retry a public read once, but not after a timeout or a 4xx: the fallback content should show without waiting. */
const retry = (count: number, err: Error) =>
  count < 1 && !(err instanceof ApiRequestError && (err.status === 0 || (err.status >= 400 && err.status < 500)))

// Public content lives under ['cms']; every admin change invalidates it, so the site follows at once.
export const siteQuery = () => queryOptions({
  queryKey: ['cms', 'site'],
  queryFn: () => cmsApi.site(),
  staleTime: 60_000,
  retry,
})
export const cmsPageQuery = (slug: string) => queryOptions({ queryKey: ['cms', 'page', slug], queryFn: () => cmsApi.page(slug), staleTime: 60_000, retry })
export const blogQuery = (q: { category?: string; page?: number; pageSize?: number }) => queryOptions({
  queryKey: ['cms', 'blog', q], queryFn: () => cmsApi.blog(q), placeholderData: keepPreviousData, staleTime: 60_000, retry,
})
export const blogPostQuery = (slug: string) => queryOptions({ queryKey: ['cms', 'post', slug], queryFn: () => cmsApi.post(slug), staleTime: 60_000, retry })

export const adminSiteQuery = () => queryOptions({ queryKey: ['cms', 'admin', 'site'], queryFn: () => cmsApi.adminSite() })
export const adminPagesQuery = () => queryOptions({ queryKey: ['cms', 'admin', 'pages'], queryFn: () => cmsApi.pages() })
export const adminPageQuery = (id: string) => queryOptions({ queryKey: ['cms', 'admin', 'pages', id], queryFn: () => cmsApi.adminPage(id) })
export const adminBlogQuery = () => queryOptions({ queryKey: ['cms', 'admin', 'blog'], queryFn: () => cmsApi.adminBlog() })
export const adminPostQuery = (id: string) => queryOptions({ queryKey: ['cms', 'admin', 'blog', id], queryFn: () => cmsApi.adminPost(id) })
// Enquiries live under ['enquiries']; a new one also arrives as a staff notification (which refreshes it).
export const enquiriesQuery = (q: { status?: EnquiryFilter; page?: number; pageSize?: number }) => queryOptions({
  queryKey: ['enquiries', q], queryFn: () => cmsApi.enquiries(q), placeholderData: keepPreviousData, refetchInterval: 60_000,
})

function useInvalidating<A, R>(fn: (a: A) => Promise<R>, keys: string[][]) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSuccess: () => Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey }))) })
}
const CMS = [['cms']]

export const useUpdateSite = () => useInvalidating((patch: SitePatch) => cmsApi.updateSite(patch), CMS)
export const useUploadLogo = () => useInvalidating(({ mode, file }: { mode: 'light' | 'dark'; file: File }) => cmsApi.uploadLogo(mode, file), CMS)
export const useRemoveLogo = () => useInvalidating((mode: 'light' | 'dark') => cmsApi.removeLogo(mode), CMS)
export const useCreatePage = () => useInvalidating((input: CmsPageInput) => cmsApi.createPage(input), CMS)
export const useUpdatePage = () => useInvalidating(({ id, patch }: { id: string; patch: CmsPageInput }) => cmsApi.updatePage(id, patch), CMS)
export const useDeletePage = () => useInvalidating((id: string) => cmsApi.deletePage(id), CMS)
export const useCreatePost = () => useInvalidating((input: BlogPostInput) => cmsApi.createPost(input), CMS)
export const useUpdatePost = () => useInvalidating(({ id, patch }: { id: string; patch: BlogPostInput }) => cmsApi.updatePost(id, patch), CMS)
export const useDeletePost = () => useInvalidating((id: string) => cmsApi.deletePost(id), CMS)
export const useCreateCategory = () => useInvalidating((input: BlogCategoryInput) => cmsApi.createCategory(input), CMS)
export const useUpdateCategory = () => useInvalidating(({ id, patch }: { id: string; patch: BlogCategoryInput }) => cmsApi.updateCategory(id, patch), CMS)
export const useDeleteCategory = () => useInvalidating((id: string) => cmsApi.deleteCategory(id), CMS)
export const useSetEnquiryStatus = () => useInvalidating(({ id, status }: { id: string; status: EnquiryStatus }) => cmsApi.setEnquiryStatus(id, status), [['enquiries']])

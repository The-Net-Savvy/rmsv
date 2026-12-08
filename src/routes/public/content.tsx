import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { FileQuestion, WifiOff } from 'lucide-react'
import { PageBlocks, PageHero } from '../../components/public/PageBlocks'
import { LoadingSpinner } from '../../components/shared'
import { cmsPageQuery } from '../../lib/cms-queries'
import { ApiRequestError } from '../../lib/http'
import { DEFAULT_PAGES } from '../../lib/site-defaults'
import { useDocumentTitle } from '../../lib/site'
import type { CmsPage } from '../../lib/types'

/**
 * A content page from Brand & content (About, Contact, Help, Privacy, Terms, or one the admin added under /p/…).
 * If the CMS can't be reached, built-in pages show their default text instead of an error.
 */
export function ContentPage({ slug }: { slug: string }) {
  const { data, error, isPending } = useQuery(cmsPageQuery(slug))
  const notFound = error instanceof ApiRequestError && error.status === 404
  const fallback = !data && error && !notFound ? DEFAULT_PAGES.find((p) => p.slug === slug && p.kind === 'page') : undefined
  const page: Pick<CmsPage, 'title' | 'subtitle' | 'hero' | 'blocks'> | undefined = data ?? fallback
  useDocumentTitle(page?.title ?? (notFound ? 'Page not found' : undefined))

  // Search engines read the page's own description (the SEO field) where there is one.
  const description = data?.seoDescription || page?.subtitle
  useEffect(() => {
    const meta = document.querySelector('meta[name="description"]')
    if (!meta || !description) return
    const before = meta.getAttribute('content')
    meta.setAttribute('content', description)
    return () => { if (before !== null) meta.setAttribute('content', before) }
  }, [description])

  if (isPending) return <div className="grid min-h-[50vh] place-items-center"><LoadingSpinner label="Loading page" /></div>
  if (!page) {
    return (
      <div className="mx-auto max-w-xl px-4 py-24 text-center sm:px-8">
        {notFound ? <FileQuestion className="mx-auto size-10 text-subtle" /> : <WifiOff className="mx-auto size-10 text-subtle" />}
        <h1 className="mt-4 text-2xl font-bold text-strong">{notFound ? 'This page does not exist' : 'This page could not be loaded'}</h1>
        <p className="mt-2 text-muted">
          {notFound ? 'It may have been moved or unpublished.' : `${(error as Error).message} Try again in a moment.`}
        </p>
        <Link to="/" className="mt-6 inline-flex h-11 items-center rounded-2xl bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-hover">Go to the home page</Link>
      </div>
    )
  }
  return (
    <div className="mx-auto max-w-7xl space-y-10 px-4 pt-8 sm:px-8">
      <PageHero hero={page.hero} title={page.title} subtitle={page.subtitle} />
      {fallback && (
        <p role="status" className="rounded-2xl bg-warning-soft px-4 py-3 text-sm text-warning">
          You are seeing the standard version of this page: the latest content could not be loaded.
        </p>
      )}
      <PageBlocks blocks={page.blocks} />
    </div>
  )
}

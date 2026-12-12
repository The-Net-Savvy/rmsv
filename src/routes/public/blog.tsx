import { useQuery } from '@tanstack/react-query'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, FileQuestion, Newspaper, WifiOff } from 'lucide-react'
import { imageSrc } from '../../components/public/PageBlocks'
import { Breadcrumb, ListPagination, LoadingSpinner, RichText } from '../../components/shared'
import { blogPostQuery, blogQuery } from '../../lib/cms-queries'
import { ApiRequestError } from '../../lib/http'
import { useDocumentTitle, useSite } from '../../lib/site'
import { fallbackBlogIndex, fallbackBlogPost } from '../../lib/site-defaults'
import type { BlogPost } from '../../lib/types'
import { cn, fmtDate } from '../../lib/utils'

const indexRoute = getRouteApi('/_public/blog')
const postRoute = getRouteApi('/_public/blog/$slug')
const PAGE_SIZE = 9

const dateLabel = (iso: string | null) => (iso ? fmtDate(iso.slice(0, 10)) : '')

/** Shown above built-in posts when the server couldn't be reached. */
function FallbackNote() {
  return (
    <p role="status" className="rounded-2xl bg-warning-soft px-4 py-3 text-sm text-warning">
      You are seeing the standard posts: the latest blog could not be loaded.
    </p>
  )
}
const isUnreachable = (err: unknown) => !(err instanceof ApiRequestError && err.status >= 400 && err.status < 500)

function Unavailable({ error }: { error: unknown }) {
  const notFound = error instanceof ApiRequestError && error.status === 404
  return (
    <div className="mx-auto max-w-xl px-4 py-24 text-center sm:px-8">
      {notFound ? <FileQuestion className="mx-auto size-10 text-subtle" /> : <WifiOff className="mx-auto size-10 text-subtle" />}
      <h1 className="mt-4 text-2xl font-bold text-strong">{notFound ? 'Nothing here' : 'The blog could not be loaded'}</h1>
      <p className="mt-2 text-muted">{(error as Error).message}{notFound ? '' : ' Try again in a moment.'}</p>
      <Link to="/blog" search={{}} className="mt-6 inline-flex h-11 items-center rounded-2xl bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-hover">All posts</Link>
    </div>
  )
}

/** One post on the index or under "More from the blog". */
function PostCard({ post, large }: { post: BlogPost; large?: boolean }) {
  const cover = imageSrc(post.coverImage, post.coverUrl)
  return (
    <article className={cn('group flex flex-col overflow-hidden rounded-3xl border border-border bg-surface transition hover:border-border-strong', large && 'md:col-span-2 md:flex-row')}>
      <Link to="/blog/$slug" params={{ slug: post.slug }} aria-label={post.title} className={cn('block aspect-[16/10] shrink-0 overflow-hidden bg-surface-3', large && 'md:aspect-auto md:w-3/5')}>
        {cover
          ? <img src={cover} alt={post.coverAlt} loading="lazy" className="size-full object-cover transition duration-500 group-hover:scale-105" />
          : <span className="grid size-full place-items-center text-subtle"><Newspaper className="size-10" /></span>}
      </Link>
      <div className="flex flex-1 flex-col p-5 sm:p-6">
        <p className="text-xs font-semibold uppercase tracking-wider text-primary">{post.category?.name ?? 'News'}</p>
        <h2 className={cn('mt-2 font-bold tracking-tight text-strong', large ? 'text-2xl' : 'text-lg')}>
          <Link to="/blog/$slug" params={{ slug: post.slug }} className="hover:text-primary">{post.title}</Link>
        </h2>
        {post.excerpt && <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-muted">{post.excerpt}</p>}
        <p className="mt-auto pt-4 text-xs text-subtle">{dateLabel(post.publishedAt)}{post.authorName ? ` · ${post.authorName}` : ''}</p>
      </div>
    </article>
  )
}

/** BlogIndex: published posts, newest first, filtered by category (?category=) and paged (?page=). */
export function BlogIndexPage() {
  const { category, page = 1 } = indexRoute.useSearch()
  const navigate = useNavigate()
  const heading = useSite().page('blog', { title: 'Travel blog', subtitle: 'Guides, news and ideas for your next stay.' })
  useDocumentTitle(heading.title)
  const query = useQuery(blogQuery({ category, page, pageSize: PAGE_SIZE }))
  const { error, isPending, isPlaceholderData } = query
  const fallback = !query.data && error && isUnreachable(error)
  const data = query.data ?? (fallback ? fallbackBlogIndex({ category, page, pageSize: PAGE_SIZE }) : undefined)

  const go = (next: { category?: string; page?: number }) => navigate({ to: '/blog', search: next, resetScroll: false })
  const chip = 'inline-flex h-9 items-center gap-1.5 rounded-full border px-4 text-sm font-medium transition'

  return (
    <div className="mx-auto max-w-7xl space-y-8 px-4 pt-8 sm:px-8">
      <section>
        <Breadcrumb items={[{ label: 'Home', to: '/' }, { label: heading.title }]} />
        <h1 className="mt-6 text-4xl font-extrabold tracking-tight text-strong sm:text-5xl">{heading.title}</h1>
        {heading.subtitle && <p className="mt-3 max-w-2xl text-lg text-muted">{heading.subtitle}</p>}
      </section>
      {isPending ? <LoadingSpinner center label="Loading posts" /> : !data ? <Unavailable error={error} /> : (
        <>
          {fallback && <FallbackNote />}
          <nav aria-label="Categories" className="flex flex-wrap gap-2">
            <button type="button" onClick={() => go({})} aria-pressed={!category}
              className={cn(chip, !category ? 'border-primary bg-primary text-white' : 'border-border bg-surface text-muted hover:text-strong')}>
              All posts
            </button>
            {data.categories.filter((c) => c.posts > 0 || c.slug === category).map((c) => (
              <button key={c.id} type="button" onClick={() => go({ category: c.slug })} aria-pressed={category === c.slug}
                className={cn(chip, category === c.slug ? 'border-primary bg-primary text-white' : 'border-border bg-surface text-muted hover:text-strong')}>
                {c.name} <span className="text-xs opacity-75">{c.posts}</span>
              </button>
            ))}
          </nav>
          {data.items.length === 0 ? (
            <p className="rounded-3xl border border-dashed border-border p-10 text-center text-muted">No posts here yet.</p>
          ) : (
            <div className={cn('grid gap-5 md:grid-cols-2 lg:grid-cols-3', isPlaceholderData && 'opacity-60')}>
              {data.items.map((p, i) => <PostCard key={p.id} post={p} large={i === 0 && page === 1 && !category} />)}
            </div>
          )}
          <ListPagination page={data.page} pageSize={data.pageSize} total={data.total} noun="posts" onPageChange={(p) => go({ category, page: p })} />
        </>
      )}
    </div>
  )
}

/** BlogPostPage: one published post, then up to three more. */
export function BlogPostPage() {
  const { slug } = postRoute.useParams()
  const query = useQuery(blogPostQuery(slug))
  const { error, isPending } = query
  const fallback = !query.data && error && isUnreachable(error) ? fallbackBlogPost(slug) : null
  const data = query.data ?? fallback
  useDocumentTitle(data?.title ?? (error ? 'Post not found' : undefined))
  if (isPending) return <LoadingSpinner center label="Loading post" />
  if (!data) return <Unavailable error={error} />
  const cover = imageSrc(data.coverImage, data.coverUrl)

  return (
    <div className="mx-auto max-w-7xl space-y-12 px-4 pt-8 sm:px-8">
      <article className="mx-auto max-w-3xl">
        {fallback && <div className="mb-6"><FallbackNote /></div>}
        <Breadcrumb items={[{ label: 'Home', to: '/' }, { label: 'Blog', to: '/blog' }, { label: data.title }]} />
        {data.category && (
          <Link to="/blog" search={{ category: data.category.slug }} className="mt-6 inline-block text-xs font-semibold uppercase tracking-wider text-primary">
            {data.category.name}
          </Link>
        )}
        <h1 className="mt-2 text-4xl font-extrabold tracking-tight text-strong sm:text-5xl">{data.title}</h1>
        <p className="mt-3 text-sm text-subtle">{dateLabel(data.publishedAt)}{data.authorName ? ` · ${data.authorName}` : ''}</p>
        {cover && (
          <figure className="mt-8">
            <img src={cover} alt={data.coverAlt} className="aspect-[16/9] w-full rounded-3xl object-cover" />
          </figure>
        )}
        {data.excerpt && <p className="mt-8 text-lg leading-relaxed text-muted">{data.excerpt}</p>}
        <RichText html={data.bodyHtml} className="rich-text-page mt-6" />
        <Link to="/blog" search={{}} className="mt-10 inline-flex items-center gap-2 text-sm font-semibold text-primary"><ArrowLeft className="size-4" /> All posts</Link>
      </article>
      {data.more.length > 0 && (
        <section>
          <h2 className="mb-5 text-2xl font-bold tracking-tight text-strong">More from the blog</h2>
          <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
            {data.more.map((p) => <PostCard key={p.id} post={p} />)}
          </div>
        </section>
      )}
    </div>
  )
}

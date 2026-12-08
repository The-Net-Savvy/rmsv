import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, ExternalLink, FileText, Lock, Plus, Trash2 } from 'lucide-react'
import { Button, Card, ConfirmModal, ErrorNote, Field, Input, Skeleton, Switch, Textarea } from '../../ui'
import { ToneBadge } from '../../shared'
import { BlockEditor, blocksProblem } from './BlockEditor'
import { ImageField } from './ImageField'
import { slugify } from '../../../lib/cms-api'
import { adminPageQuery, adminPagesQuery, useCreatePage, useDeletePage, useUpdatePage } from '../../../lib/cms-queries'
import { toast } from '../../../lib/toast'
import type { CmsPage, CmsPageListItem } from '../../../lib/types'
import { fmtDate } from '../../../lib/utils'

const route = getRouteApi('/dashboard/brand-content')
const SYSTEM_PATHS = new Set(['about', 'contact', 'help', 'privacy', 'terms'])
/** Where a page is on the public site: built-in pages at /slug, added ones under /p/slug, app pages where the app draws them. */
const APP_PATH: Record<string, string> = {
  'account-profile': '/account', 'account-bookings': '/account/bookings', 'account-transactions': '/account/transactions',
  'account-payment-methods': '/account/payment-methods', 'account-notifications': '/account/notifications', 'account-settings': '/account/settings',
  'account-delete': '/account/delete', wishlist: '/wishlist', compare: '/compare', 'find-booking': '/booking', blog: '/blog',
}
export const publicPath = (p: Pick<CmsPage, 'slug' | 'kind'>) =>
  p.kind === 'app' ? APP_PATH[p.slug] ?? '/' : SYSTEM_PATHS.has(p.slug) ? `/${p.slug}` : `/p/${p.slug}`

export function PagesTab() {
  const { edit } = route.useSearch()
  return edit ? <PageEditor key={edit} id={edit} /> : <PageList />
}

function PageList() {
  const { data, error, isPending } = useQuery(adminPagesQuery())
  if (error) return <ErrorNote>{error.message}</ErrorNote>
  if (isPending) return <Skeleton className="h-96 rounded-3xl" />
  const content = data.filter((p) => p.kind === 'page')
  const app = data.filter((p) => p.kind === 'app')
  return (
    <div className="space-y-6">
      <Card className="p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-strong">Content pages</h2>
            <p className="mt-1 text-sm text-muted">Pages built from blocks. Built-in pages keep their address and can be unpublished but not deleted.</p>
          </div>
          <Link to="/dashboard/brand-content" search={{ tab: 'pages', edit: 'new' }}
            className="inline-flex h-11 items-center gap-2 rounded-2xl bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover">
            <Plus className="size-4" /> New page
          </Link>
        </div>
        <PageRows pages={content} />
      </Card>
      <Card className="p-6">
        <h2 className="text-lg font-semibold text-strong">Headings of app pages</h2>
        <p className="mb-4 mt-1 text-sm text-muted">The app draws these pages; here you set the title and the line under it.</p>
        <PageRows pages={app} />
      </Card>
    </div>
  )
}

function PageRows({ pages }: { pages: CmsPageListItem[] }) {
  return (
    <ul className="divide-y divide-border">
      {pages.map((p) => (
        <li key={p.id} className="flex flex-wrap items-center gap-3 py-3">
          <FileText className="size-5 shrink-0 text-subtle" />
          <div className="min-w-0 flex-1">
            <Link to="/dashboard/brand-content" search={{ tab: 'pages', edit: p.id }} className="font-medium text-strong hover:text-primary">{p.title}</Link>
            <p className="truncate font-mono text-xs text-subtle">{publicPath(p)}</p>
          </div>
          {p.isSystem && p.kind === 'page' && <ToneBadge tone="neutral" dot={false}><Lock className="size-3" /> Built-in</ToneBadge>}
          {!p.isPublished && <ToneBadge tone="warning">Unpublished</ToneBadge>}
          <span className="hidden text-xs text-subtle sm:inline">Updated {fmtDate(p.updatedAt.slice(0, 10))}</span>
        </li>
      ))}
    </ul>
  )
}

type Draft = Pick<CmsPage, 'slug' | 'title' | 'subtitle' | 'hero' | 'blocks' | 'seoDescription' | 'isPublished'>
const EMPTY: Draft = { slug: '', title: '', subtitle: '', hero: {}, blocks: [{ type: 'rich_text', html: '' }], seoDescription: '', isPublished: false }

function PageEditor({ id }: { id: string }) {
  const isNew = id === 'new'
  const { data, error, isPending } = useQuery({ ...adminPageQuery(id), enabled: !isNew })
  if (!isNew && error) return <ErrorNote>{error.message}</ErrorNote>
  if (!isNew && isPending) return <Skeleton className="h-96 rounded-3xl" />
  return <PageForm key={data?.updatedAt ?? 'new'} page={isNew ? null : data!} />
}

function PageForm({ page }: { page: CmsPage | null }) {
  const navigate = useNavigate()
  const [d, setD] = useState<Draft>(page ?? EMPTY)
  const [slugTouched, setSlugTouched] = useState(!!page)
  const [confirm, setConfirm] = useState(false)
  const create = useCreatePage()
  const update = useUpdatePage()
  const del = useDeletePage()
  const isApp = page?.kind === 'app'
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }))
  const back = () => navigate({ to: '/dashboard/brand-content', search: { tab: 'pages' } })

  const problem = !d.title.trim() ? 'Add a title'
    : !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(d.slug) ? 'The address must be lower-case words joined by hyphens, like gift-cards'
    : isApp ? null : blocksProblem(d.blocks)
  const dirty = JSON.stringify(d) !== JSON.stringify(page ? { slug: page.slug, title: page.title, subtitle: page.subtitle, hero: page.hero, blocks: page.blocks, seoDescription: page.seoDescription, isPublished: page.isPublished } : EMPTY)

  function save() {
    const body = isApp
      ? { title: d.title, subtitle: d.subtitle, isPublished: d.isPublished }
      : { ...d, title: d.title.trim(), ...(page?.isSystem ? { slug: undefined } : {}) }
    const done = (p: CmsPage) => {
      toast.success(page ? 'Page saved' : 'Page created', { description: p.isPublished ? `Live at ${publicPath(p)}` : 'Not published yet: only staff can see it here.' })
      if (!page) navigate({ to: '/dashboard/brand-content', search: { tab: 'pages', edit: p.id }, replace: true })
    }
    if (page) update.mutate({ id: page.id, patch: body }, { onSuccess: done, onError: (err) => toast.fromError(err, 'Could not save the page') })
    else create.mutate(body, { onSuccess: done, onError: (err) => toast.fromError(err, 'Could not create the page') })
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" onClick={back}><ArrowLeft className="size-4" /> All pages</Button>
        {page?.isPublished && (
          <a href={publicPath(page)} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1.5 text-sm font-semibold text-primary">
            View on the site <ExternalLink className="size-3.5" />
          </a>
        )}
      </div>
      <Card className="space-y-5 p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h2 className="text-lg font-semibold text-strong">{page ? (isApp ? `Heading: ${page.title}` : page.title) : 'New page'}</h2>
          {page?.isSystem && !isApp && <ToneBadge tone="neutral" dot={false}><Lock className="size-3" /> Built-in: the address stays {publicPath(page)}</ToneBadge>}
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Title">
            <Input value={d.title} maxLength={120} onChange={(e) => set({ title: e.target.value, ...(!slugTouched ? { slug: slugify(e.target.value) } : {}) })} />
          </Field>
          {!isApp && (
            <Field label="Address" hint={page?.isSystem ? 'Built-in pages keep their address' : `The page will be at /p/${d.slug || '…'}`}>
              <Input value={d.slug} maxLength={60} disabled={!!page?.isSystem} className="font-mono"
                onChange={(e) => { setSlugTouched(true); set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') }) }} />
            </Field>
          )}
        </div>
        <Field label={isApp ? 'Line under the title' : 'Intro'} hint={`${d.subtitle.length}/300`}>
          <Textarea value={d.subtitle} maxLength={300} onChange={(e) => set({ subtitle: e.target.value })} />
        </Field>
        {!isApp && (
          <>
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Label above the title (optional)"><Input value={d.hero.eyebrow ?? ''} maxLength={40} onChange={(e) => set({ hero: { ...d.hero, eyebrow: e.target.value } })} /></Field>
              <Field label="Search description (optional)" hint="Shown by search engines; the intro is used if empty">
                <Input value={d.seoDescription} maxLength={300} onChange={(e) => set({ seoDescription: e.target.value })} />
              </Field>
            </div>
            <ImageField label="Header photo (optional)" folder="pages" value={d.hero.image} url={d.hero.imageUrl}
              onChange={(image, imageUrl) => set({ hero: { ...d.hero, image, imageUrl } })} />
          </>
        )}
        <Switch label="Published" hint={d.isPublished ? 'Visible to everyone' : isApp ? 'Off: the app shows its standard heading' : 'Off: only staff can open it here'}
          checked={d.isPublished} onChange={(isPublished) => set({ isPublished })} />
      </Card>
      {!isApp && <BlockEditor blocks={d.blocks} onChange={(blocks) => set({ blocks })} />}
      {problem && <ErrorNote>{problem}</ErrorNote>}
      <div className="sticky bottom-24 z-10 flex flex-wrap items-center justify-end gap-2 rounded-3xl border border-border bg-surface p-3 shadow-soft lg:bottom-4">
        {page && !page.isSystem && <Button variant="danger" className="mr-auto" onClick={() => setConfirm(true)}><Trash2 className="size-4" /> Delete</Button>}
        <Button variant="ghost" onClick={back}>Cancel</Button>
        <Button onClick={save} disabled={!!problem || (!!page && !dirty)} loading={create.isPending || update.isPending}>{page ? 'Save page' : 'Create page'}</Button>
      </div>
      <ConfirmModal open={confirm} title="Delete this page?" loading={del.isPending} onClose={() => setConfirm(false)}
        message={<>“{page?.title}” and its blocks are removed, and links to {page && publicPath(page)} will show “page not found”. This can’t be undone; unpublish it instead to keep it.</>}
        onConfirm={() => page && del.mutate(page.id, {
          onSuccess: () => { toast.info('Page deleted'); back() },
          onError: (err) => { setConfirm(false); toast.fromError(err, 'Could not delete the page') },
        })} />
    </div>
  )
}

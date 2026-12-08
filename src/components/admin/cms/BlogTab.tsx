import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, ExternalLink, Newspaper, Pencil, Plus, Tag, Trash2 } from 'lucide-react'
import { Button, Card, ConfirmModal, ErrorNote, Field, Input, Select, Skeleton, Switch, Textarea } from '../../ui'
import { RichTextEditor, ToneBadge } from '../../shared'
import { ImageField } from './ImageField'
import { imageSrc } from '../../public/PageBlocks'
import { slugify } from '../../../lib/cms-api'
import {
  adminBlogQuery, adminPostQuery, useCreateCategory, useCreatePost, useDeleteCategory, useDeletePost, useUpdateCategory, useUpdatePost,
} from '../../../lib/cms-queries'
import { useStaffAuth } from '../../../lib/auth'
import { toast } from '../../../lib/toast'
import type { BlogCategory, BlogPost, BlogPostInput } from '../../../lib/types'
import { fmtDate } from '../../../lib/utils'

const route = getRouteApi('/dashboard/brand-content')

const isScheduled = (p: Pick<BlogPost, 'status' | 'publishedAt'>) => p.status === 'published' && !!p.publishedAt && Date.parse(p.publishedAt) > Date.now()

export function BlogTab() {
  const { edit } = route.useSearch()
  return edit ? <PostEditor key={edit} id={edit} /> : <BlogLists />
}

function BlogLists() {
  const { data, error, isPending } = useQuery(adminBlogQuery())
  if (error) return <ErrorNote>{error.message}</ErrorNote>
  if (isPending) return <Skeleton className="h-96 rounded-3xl" />
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Card className="p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-strong">Posts</h2>
            <p className="mt-1 text-sm text-muted">Drafts first. A published post with a future date appears on that date.</p>
          </div>
          <Link to="/dashboard/brand-content" search={{ tab: 'blog', edit: 'new' }}
            className="inline-flex h-11 items-center gap-2 rounded-2xl bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover">
            <Plus className="size-4" /> New post
          </Link>
        </div>
        {data.items.length === 0 ? <p className="py-10 text-center text-sm text-muted">No posts yet.</p> : (
          <ul className="divide-y divide-border">
            {data.items.map((p) => {
              const cover = imageSrc(p.coverImage, p.coverUrl)
              return (
                <li key={p.id} className="flex items-center gap-3 py-3">
                  <span className="grid h-12 w-16 shrink-0 place-items-center overflow-hidden rounded-xl bg-surface-2">
                    {cover ? <img src={cover} alt="" className="size-full object-cover" /> : <Newspaper className="size-5 text-subtle" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <Link to="/dashboard/brand-content" search={{ tab: 'blog', edit: p.id }} className="font-medium text-strong hover:text-primary">{p.title}</Link>
                    <p className="truncate text-xs text-subtle">
                      {p.category?.name ?? 'No category'}{p.publishedAt ? ` · ${fmtDate(p.publishedAt.slice(0, 10))}` : ''}
                    </p>
                  </div>
                  {p.status === 'draft' ? <ToneBadge tone="neutral">Draft</ToneBadge>
                    : isScheduled(p) ? <ToneBadge tone="warning">Scheduled</ToneBadge>
                    : <ToneBadge tone="success">Published</ToneBadge>}
                </li>
              )
            })}
          </ul>
        )}
      </Card>
      <Categories categories={data.categories} />
    </div>
  )
}

function Categories({ categories }: { categories: BlogCategory[] }) {
  const [name, setName] = useState('')
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null)
  const [removing, setRemoving] = useState<BlogCategory | null>(null)
  const create = useCreateCategory()
  const update = useUpdateCategory()
  const del = useDeleteCategory()
  return (
    <Card className="space-y-4 p-6">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold text-strong"><Tag className="size-5 text-primary" /> Categories</h2>
        <p className="mt-1 text-sm text-muted">Readers filter the blog by these. Deleting one keeps its posts, uncategorised.</p>
      </div>
      <ul className="space-y-2">
        {categories.map((c) => (
          <li key={c.id} className="flex items-center gap-2 rounded-2xl bg-surface-2 px-3 py-2">
            {editing?.id === c.id ? (
              <form className="flex flex-1 gap-2" onSubmit={(e) => {
                e.preventDefault()
                update.mutate({ id: c.id, patch: { name: editing.name.trim() } }, {
                  onSuccess: () => { setEditing(null); toast.success('Category renamed') },
                  onError: (err) => toast.fromError(err, 'Could not rename the category'),
                })
              }}>
                <Input aria-label="Category name" value={editing.name} maxLength={60} autoFocus onChange={(e) => setEditing({ id: c.id, name: e.target.value })} />
                <Button type="submit" size="sm" loading={update.isPending} disabled={!editing.name.trim()}>Save</Button>
              </form>
            ) : (
              <>
                <span className="flex-1 text-sm font-medium text-text">{c.name} <span className="text-xs text-subtle">· {c.posts} post{c.posts === 1 ? '' : 's'}</span></span>
                <button type="button" aria-label={`Rename ${c.name}`} onClick={() => setEditing({ id: c.id, name: c.name })} className="grid size-8 place-items-center rounded-lg text-subtle hover:bg-surface-3 hover:text-text"><Pencil className="size-3.5" /></button>
                <button type="button" aria-label={`Delete ${c.name}`} onClick={() => setRemoving(c)} className="grid size-8 place-items-center rounded-lg text-subtle hover:bg-surface-3 hover:text-danger"><Trash2 className="size-3.5" /></button>
              </>
            )}
          </li>
        ))}
      </ul>
      <form className="flex gap-2" onSubmit={(e) => {
        e.preventDefault()
        create.mutate({ name: name.trim() }, {
          onSuccess: () => { setName(''); toast.success('Category added') },
          onError: (err) => toast.fromError(err, 'Could not add the category'),
        })
      }}>
        <Input aria-label="New category name" placeholder="New category" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" variant="outline" loading={create.isPending} disabled={!name.trim()}><Plus className="size-4" /> Add</Button>
      </form>
      <ConfirmModal open={!!removing} title={`Delete “${removing?.name}”?`} loading={del.isPending} onClose={() => setRemoving(null)}
        message={`Its ${removing?.posts ?? 0} post${removing?.posts === 1 ? '' : 's'} stay published without a category.`}
        onConfirm={() => removing && del.mutate(removing.id, {
          onSuccess: () => { setRemoving(null); toast.info('Category deleted') },
          onError: (err) => { setRemoving(null); toast.fromError(err, 'Could not delete the category') },
        })} />
    </Card>
  )
}

function PostEditor({ id }: { id: string }) {
  const isNew = id === 'new'
  const blog = useQuery(adminBlogQuery())
  const post = useQuery({ ...adminPostQuery(id), enabled: !isNew })
  if (blog.error || (!isNew && post.error)) return <ErrorNote>{(blog.error ?? post.error)!.message}</ErrorNote>
  if (blog.isPending || (!isNew && post.isPending)) return <Skeleton className="h-96 rounded-3xl" />
  return <PostForm key={post.data?.updatedAt ?? 'new'} post={isNew ? null : post.data!} categories={blog.data.categories} />
}

type Draft = Required<Omit<BlogPostInput, 'publishedAt'>> & { publishedAt: string | null; coverUrl: string | null }
/** datetime-local works in local time; the API stores UTC. */
const toLocalInput = (iso: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function PostForm({ post, categories }: { post: (BlogPost & { bodyHtml: string }) | null; categories: BlogCategory[] }) {
  const navigate = useNavigate()
  const { user } = useStaffAuth()
  const initial: Draft = {
    slug: post?.slug ?? '', title: post?.title ?? '', excerpt: post?.excerpt ?? '', bodyHtml: post?.bodyHtml ?? '',
    coverImage: post?.coverImage ?? null, coverUrl: post?.coverUrl ?? null, coverAlt: post?.coverAlt ?? '', categoryId: post?.category?.id ?? null,
    status: post?.status ?? 'draft', publishedAt: post?.publishedAt ?? null, authorName: post?.authorName ?? user?.name ?? '',
  }
  const [d, setD] = useState<Draft>(initial)
  const [slugTouched, setSlugTouched] = useState(!!post)
  const [confirm, setConfirm] = useState(false)
  const create = useCreatePost()
  const update = useUpdatePost()
  const del = useDeletePost()
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }))
  const back = () => navigate({ to: '/dashboard/brand-content', search: { tab: 'blog' } })
  const dirty = JSON.stringify(d) !== JSON.stringify(initial)
  const problem = !d.title.trim() ? 'Add a title'
    : !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(d.slug) ? 'The address must be lower-case words joined by hyphens'
    : d.status === 'published' && !d.bodyHtml.replace(/<[^>]*>/g, '').trim() ? 'Write the post before publishing it' : null

  function save() {
    const { coverUrl: _u, ...body } = d
    const done = (p: BlogPost) => {
      toast.success(post ? 'Post saved' : 'Post created', {
        description: p.status === 'draft' ? 'Saved as a draft.' : isScheduled(p) ? `Appears on ${fmtDate(p.publishedAt!.slice(0, 10))}.` : `Live at /blog/${p.slug}`,
      })
      if (!post) navigate({ to: '/dashboard/brand-content', search: { tab: 'blog', edit: p.id }, replace: true })
    }
    if (post) update.mutate({ id: post.id, patch: body }, { onSuccess: done, onError: (err) => toast.fromError(err, 'Could not save the post') })
    else create.mutate(body, { onSuccess: done, onError: (err) => toast.fromError(err, 'Could not create the post') })
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" onClick={back}><ArrowLeft className="size-4" /> All posts</Button>
        {post && post.status === 'published' && !isScheduled(post) && (
          <a href={`/blog/${post.slug}`} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1.5 text-sm font-semibold text-primary">
            View on the site <ExternalLink className="size-3.5" />
          </a>
        )}
      </div>
      <Card className="space-y-5 p-6">
        <h2 className="text-lg font-semibold text-strong">{post ? 'Edit post' : 'New post'}</h2>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Title"><Input value={d.title} maxLength={160} onChange={(e) => set({ title: e.target.value, ...(!slugTouched ? { slug: slugify(e.target.value) } : {}) })} /></Field>
          <Field label="Address" hint={`/blog/${d.slug || '…'}`}>
            <Input value={d.slug} maxLength={80} className="font-mono" onChange={(e) => { setSlugTouched(true); set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') }) }} />
          </Field>
        </div>
        <Field label="Excerpt" hint={`Shown on the blog index · ${d.excerpt.length}/300`}>
          <Textarea value={d.excerpt} maxLength={300} onChange={(e) => set({ excerpt: e.target.value })} />
        </Field>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Category">
            <Select value={d.categoryId ?? ''} onChange={(e) => set({ categoryId: e.target.value || null })}>
              <option value="">No category</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Author"><Input value={d.authorName} maxLength={80} onChange={(e) => set({ authorName: e.target.value })} /></Field>
        </div>
        <ImageField label="Cover photo" folder="blog" value={d.coverImage} url={d.coverUrl} onChange={(coverImage, coverUrl) => set({ coverImage, coverUrl })} />
        {d.coverImage && <Field label="Cover alt text" hint="Describe the photo for people who can't see it"><Input value={d.coverAlt} maxLength={200} onChange={(e) => set({ coverAlt: e.target.value })} /></Field>}
      </Card>
      <Card className="space-y-3 p-6">
        <h3 className="font-semibold text-strong">Post</h3>
        <RichTextEditor value={d.bodyHtml} onChange={(bodyHtml) => set({ bodyHtml })} minHeight="min-h-72" label="Post body" />
      </Card>
      <Card className="grid gap-4 p-6 md:grid-cols-2 md:items-end">
        <Switch label="Published" hint={d.status === 'published' ? 'Readers can see it from the date below' : 'A draft: only staff see it'}
          checked={d.status === 'published'} onChange={(on) => set({ status: on ? 'published' : 'draft', publishedAt: on && !d.publishedAt ? new Date().toISOString() : d.publishedAt })} />
        <Field label="Publication date" hint="Set a future date to schedule the post">
          <Input type="datetime-local" value={toLocalInput(d.publishedAt)} disabled={d.status !== 'published'}
            onChange={(e) => set({ publishedAt: e.target.value ? new Date(e.target.value).toISOString() : null })} />
        </Field>
      </Card>
      {problem && <ErrorNote>{problem}</ErrorNote>}
      <div className="sticky bottom-24 z-10 flex flex-wrap items-center justify-end gap-2 rounded-3xl border border-border bg-surface p-3 shadow-soft lg:bottom-4">
        {post && <Button variant="danger" className="mr-auto" onClick={() => setConfirm(true)}><Trash2 className="size-4" /> Delete</Button>}
        <Button variant="ghost" onClick={back}>Cancel</Button>
        <Button onClick={save} disabled={!!problem || (!!post && !dirty)} loading={create.isPending || update.isPending}>{post ? 'Save post' : 'Create post'}</Button>
      </div>
      <ConfirmModal open={confirm} title="Delete this post?" loading={del.isPending} onClose={() => setConfirm(false)}
        message={<>“{post?.title}” is removed from the blog and its address stops working. This can’t be undone; switch it to a draft instead to keep it.</>}
        onConfirm={() => post && del.mutate(post.id, {
          onSuccess: () => { toast.info('Post deleted'); back() },
          onError: (err) => { setConfirm(false); toast.fromError(err, 'Could not delete the post') },
        })} />
    </div>
  )
}

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Bold, Heading2, Italic, Link2, List, ListOrdered, Quote, RemoveFormatting, Underline } from 'lucide-react'
import { sanitizeHtml } from '../../lib/sanitize'
import { cn } from '../../lib/utils'

type Cmd = { icon: typeof Bold; label: string; run: () => void; active?: () => boolean }

/**
 * Small WYSIWYG editor (contentEditable + the browser's editing commands).
 * `value`/`onChange` are sanitised HTML (see lib/sanitize.ts). Render saved HTML with <RichText>.
 */
export function RichTextEditor({
  value, onChange, placeholder = 'Start writing…', className, label = 'Rich text editor', minHeight = 'min-h-40',
}: {
  value: string
  onChange: (html: string) => void
  placeholder?: string
  className?: string
  label?: string
  minHeight?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [, force] = useState(0)
  const [empty, setEmpty] = useState(!value)

  // Only push `value` into the DOM when it differs, so typing doesn't reset the caret.
  useEffect(() => {
    const el = ref.current
    if (el && sanitizeHtml(el.innerHTML) !== value) el.innerHTML = sanitizeHtml(value)
    setEmpty(!el?.textContent?.trim())
  }, [value])

  const emit = () => {
    const el = ref.current
    if (!el) return
    setEmpty(!el.textContent?.trim())
    onChange(sanitizeHtml(el.innerHTML))
    force((n) => n + 1) // refresh toolbar active states
  }
  const exec = (command: string, arg?: string) => {
    ref.current?.focus()
    document.execCommand(command, false, arg)
    emit()
  }
  const state = (command: string) => {
    try { return document.queryCommandState(command) } catch { return false }
  }
  const block = (tag: string) => {
    try { return document.queryCommandValue('formatBlock').toLowerCase() === tag } catch { return false }
  }

  const tools: (Cmd | 'sep')[] = [
    { icon: Bold, label: 'Bold', run: () => exec('bold'), active: () => state('bold') },
    { icon: Italic, label: 'Italic', run: () => exec('italic'), active: () => state('italic') },
    { icon: Underline, label: 'Underline', run: () => exec('underline'), active: () => state('underline') },
    'sep',
    { icon: Heading2, label: 'Heading', run: () => exec('formatBlock', block('h2') ? 'p' : 'h2'), active: () => block('h2') },
    { icon: Quote, label: 'Quote', run: () => exec('formatBlock', block('blockquote') ? 'p' : 'blockquote'), active: () => block('blockquote') },
    { icon: List, label: 'Bulleted list', run: () => exec('insertUnorderedList'), active: () => state('insertUnorderedList') },
    { icon: ListOrdered, label: 'Numbered list', run: () => exec('insertOrderedList'), active: () => state('insertOrderedList') },
    'sep',
    {
      icon: Link2, label: 'Link', run: () => {
        const url = window.prompt('Link address (https://…)')
        if (url && /^(https?:|mailto:)/i.test(url.trim())) exec('createLink', url.trim())
      },
    },
    { icon: RemoveFormatting, label: 'Clear formatting', run: () => { exec('removeFormat'); exec('formatBlock', 'p') } },
  ]

  return (
    <div className={cn('overflow-hidden rounded-2xl border border-border bg-surface transition focus-within:border-primary focus-within:ring-4 focus-within:ring-focus', className)}>
      <div role="toolbar" aria-label="Formatting" className="flex flex-wrap items-center gap-0.5 border-b border-border bg-surface-2 p-1.5">
        {tools.map((t, i) =>
          t === 'sep' ? (
            <span key={i} aria-hidden className="mx-1 h-5 w-px bg-border" />
          ) : (
            <ToolButton key={t.label} label={t.label} active={t.active?.()} onClick={t.run}>
              <t.icon className="size-4" />
            </ToolButton>
          ),
        )}
      </div>
      <div className="relative">
        {empty && <p aria-hidden className="pointer-events-none absolute left-4 top-3 text-sm text-subtle">{placeholder}</p>}
        <div
          ref={ref}
          role="textbox"
          aria-multiline="true"
          aria-label={label}
          contentEditable
          suppressContentEditableWarning
          onInput={emit}
          onKeyUp={() => force((n) => n + 1)}
          onMouseUp={() => force((n) => n + 1)}
          onPaste={(e) => {
            // Paste as plain text so foreign styles and markup never enter the document.
            e.preventDefault()
            document.execCommand('insertText', false, e.clipboardData.getData('text/plain'))
          }}
          className={cn('rich-text px-4 py-3 text-sm text-text outline-none', minHeight)}
        />
      </div>
    </div>
  )
}

function ToolButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()} // keep the selection in the editor
      onClick={onClick}
      className={cn('grid size-8 place-items-center rounded-lg transition focus-visible:outline-2 focus-visible:outline-primary', active ? 'bg-primary-soft text-primary' : 'text-muted hover:bg-hover hover:text-strong')}
    >
      {children}
    </button>
  )
}

/** Renders stored rich text safely. */
export function RichText({ html, className }: { html: string; className?: string }) {
  return <div className={cn('rich-text text-sm text-text', className)} dangerouslySetInnerHTML={{ __html: sanitizeHtml(html) }} />
}

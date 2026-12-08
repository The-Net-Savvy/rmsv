/**
 * Allow-list HTML sanitiser for rich text written in RichTextEditor.
 * Anything not listed is unwrapped (its text kept) or dropped. Links: http(s), mailto and tel open as they
 * are (web links in a new tab); site paths like /hotels stay in the same tab (Stage 15 content pages).
 * Run it on save AND before rendering, since stored HTML may come from anywhere.
 */
const ALLOWED = new Set(['P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'H2', 'H3', 'UL', 'OL', 'LI', 'A', 'BLOCKQUOTE'])
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'SVG', 'MATH', 'NOSCRIPT'])

export function sanitizeHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html')
  const root = doc.body.firstElementChild as HTMLElement

  const walk = (el: Element) => {
    for (const child of [...el.children]) {
      if (DROP.has(child.tagName)) { child.remove(); continue }
      walk(child)
      if (!ALLOWED.has(child.tagName)) {
        child.replaceWith(...child.childNodes)
        continue
      }
      for (const attr of [...child.attributes]) {
        if (child.tagName === 'A' && attr.name === 'href') continue
        child.removeAttribute(attr.name)
      }
      if (child.tagName === 'A') {
        const href = child.getAttribute('href') ?? ''
        const h = href.trim()
        if (/^\/(?!\/)/.test(h) && !/[\s<>"]/.test(h)) continue // a page on this site
        if (/^(mailto:|tel:)/i.test(h)) continue
        if (!/^https?:/i.test(h)) child.removeAttribute('href')
        else { child.setAttribute('rel', 'noopener noreferrer nofollow'); child.setAttribute('target', '_blank') }
      }
    }
  }
  walk(root)
  return root.innerHTML.trim()
}

export const htmlToText = (html: string) =>
  new DOMParser().parseFromString(html, 'text/html').body.textContent?.trim() ?? ''

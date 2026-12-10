import { Marked } from 'marked'
import { highlightCodeBlock } from './highlight'

const SAFE_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'div', 'span', 'br', 'hr',
  'ul', 'ol', 'li',
  'blockquote', 'pre', 'code',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'strong', 'b', 'em', 'i', 'del', 's', 'kbd', 'sup', 'sub',
  'a', 'img', 'input', 'details', 'summary',
])

const SAFE_ATTRS = new Set([
  'href', 'src', 'alt', 'title', 'class', 'id',
  'align', 'colspan', 'rowspan',
  'type', 'checked', 'disabled', 'open',
])

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .trim()
    .replace(/[^\w\u4e00-\u9fa5\s-]/g, '')
    .replace(/\s+/g, '-')
}

function isSafeUrl(url: string, isImage = false): boolean {
  const trimmed = url.trim().toLowerCase()
  if (
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('vbscript:') ||
    trimmed.startsWith('file:')
  ) {
    return false
  }
  if (trimmed.startsWith('data:')) {
    return isImage && /^data:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml);/i.test(trimmed)
  }
  return true
}

function sanitizeHtml(dirty: string): string {
  const doc = new DOMParser().parseFromString(dirty, 'text/html')

  function cleanNode(node: Node) {
    const children = Array.from(node.childNodes)
    for (const child of children) {
      if (child.nodeType === Node.COMMENT_NODE) {
        node.removeChild(child)
        continue
      }
      if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement
        const tag = el.tagName.toLowerCase()
        if (!SAFE_TAGS.has(tag)) {
          node.removeChild(el)
          continue
        }
        if (tag === 'input' && el.getAttribute('type') !== 'checkbox') {
          node.removeChild(el)
          continue
        }
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase()
          if (!SAFE_ATTRS.has(name)) {
            el.removeAttribute(attr.name)
            continue
          }
          if ((name === 'href' || name === 'src') && !isSafeUrl(attr.value, tag === 'img')) {
            el.removeAttribute(attr.name)
          }
        }
        if (tag === 'input') {
          el.setAttribute('disabled', '')
        }
        cleanNode(el)
      }
    }
  }

  cleanNode(doc.body)
  return doc.body.innerHTML
}

const markedInstance = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    code({ text, lang }) {
      const highlighted = highlightCodeBlock(text, lang)
      const langBadge = lang ? `<span class="md-code-lang">${lang.split(/\s+/)[0]}</span>` : ''
      return `<div class="md-code-wrap">${langBadge}<pre class="md-pre"><code>${highlighted}</code></pre></div>`
    },
    heading({ tokens, depth }) {
      const inner = this.parser.parseInline(tokens)
      const id = slugifyHeading(inner)
      return `<h${depth} id="${id}">${inner}</h${depth}>\n`
    },
  },
})

export function isMarkdownPath(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  return lower.endsWith('.md') || lower.endsWith('.mdx') || lower.endsWith('.markdown')
}

export function renderMarkdownHtml(markdownSource: string): string {
  const raw = markedInstance.parse(markdownSource, { async: false }) as string
  return sanitizeHtml(raw)
}

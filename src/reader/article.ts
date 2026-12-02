import { Readability } from '@mozilla/readability'

/**
 * Cloudflare Worker that fetches article pages for the reader (see workers/zh-reader-proxy).
 * Set VITE_ZH_READER_PROXY in .env.local, or replace the fallback after deploying the worker.
 */
export const PROXY_URL: string =
    (import.meta.env['VITE_ZH_READER_PROXY'] as string | undefined) ??
    'https://zh-reader-proxy.lukechn99.workers.dev'

export interface Block {
    kind: 'heading' | 'paragraph'
    text: string
}

export interface Article {
    title: string
    byline: string | null
    siteName: string | null
    url: string | null
    blocks: Block[]
}

const BLOCK_SELECTOR = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, figcaption, td'

function clean(text: string): string {
    return text.replace(/[\s　]+/g, ' ').trim()
}

function detectCharset(contentType: string | null, bytes: Uint8Array): string {
    const fromHeader = contentType?.match(/charset=["']?([\w-]+)/i)?.[1]
    if (fromHeader) return fromHeader
    const head = new TextDecoder('latin1').decode(bytes.slice(0, 4096))
    return head.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1] ?? 'utf-8'
}

function decode(bytes: Uint8Array, charset: string): string {
    try {
        return new TextDecoder(charset).decode(bytes)
    } catch {
        return new TextDecoder('utf-8').decode(bytes)
    }
}

/** Split HTML (Readability output) into readable text blocks, skipping blocks nested in other blocks. */
function blocksFromHtml(html: string): Block[] {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const blocks: Block[] = []
    for (const el of Array.from(doc.body.querySelectorAll(BLOCK_SELECTOR))) {
        if (el.parentElement?.closest(BLOCK_SELECTOR)) continue
        const text = clean(el.textContent ?? '')
        if (!text) continue
        blocks.push({ kind: /^H\d$/.test(el.tagName) ? 'heading' : 'paragraph', text })
    }
    if (blocks.length === 0) return blocksFromText(doc.body.textContent ?? '')
    return blocks
}

export function blocksFromText(text: string): Block[] {
    return text
        .split(/\n+/)
        .map(clean)
        .filter(Boolean)
        .map(t => ({ kind: 'paragraph' as const, text: t }))
}

export async function fetchArticle(url: string, signal?: AbortSignal): Promise<Article> {
    const res = await fetch(`${PROXY_URL}/?url=${encodeURIComponent(url)}`, signal ? { signal } : {})
    if (!res.ok) {
        const message = await res.text().catch(() => '')
        throw new Error(message || `The page could not be fetched (${res.status}).`)
    }
    const bytes = new Uint8Array(await res.arrayBuffer())
    const finalUrl = res.headers.get('X-Final-Url') ?? url
    const html = decode(bytes, detectCharset(res.headers.get('X-Content-Type') ?? res.headers.get('Content-Type'), bytes))

    const doc = new DOMParser().parseFromString(html, 'text/html')
    const base = doc.createElement('base')
    base.href = finalUrl
    doc.head.prepend(base)

    const parsed = new Readability(doc, { charThreshold: 100 }).parse()
    const blocks = parsed?.content ? blocksFromHtml(parsed.content) : []
    if (blocks.length === 0) throw new Error('No article text was found on that page.')
    return {
        title: clean(parsed?.title ?? '') || finalUrl,
        byline: parsed?.byline ? clean(parsed.byline) : null,
        siteName: parsed?.siteName ? clean(parsed.siteName) : null,
        url: finalUrl,
        blocks,
    }
}

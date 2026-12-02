/**
 * zh-reader-proxy — fetches an article page for the Chinese reader on lukechn99.github.io.
 *
 *   GET https://<worker>/?url=https://example.com/article
 *
 * Returns the page bytes unchanged (the reader decodes GBK/Big5/UTF-8 itself) with CORS
 * headers for the allowed origins only, so other sites can't use it as an open proxy.
 */

const ALLOWED_ORIGINS = [
  'https://lukechn99.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]
const MAX_BYTES = 5 * 1024 * 1024
const TIMEOUT_MS = 15000

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Expose-Headers': 'X-Final-Url, X-Content-Type',
    'Vary': 'Origin',
  }
}

function reply(body, status, origin, extra = {}) {
  return new Response(body, { status, headers: { ...cors(origin), 'Content-Type': 'text/plain; charset=utf-8', ...extra } })
}

function isBlockedHost(hostname) {
  const h = hostname.toLowerCase()
  return h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') ||
    /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(h) || h.includes(':')
}

export default {
  async fetch(request) {
    const origin = request.headers.get('Origin') || ''
    if (!ALLOWED_ORIGINS.includes(origin)) return new Response('Forbidden', { status: 403 })
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) })
    if (request.method !== 'GET') return reply('Method not allowed', 405, origin)

    let target
    try {
      target = new URL(new URL(request.url).searchParams.get('url') || '')
    } catch {
      return reply('Please give a valid article link.', 400, origin)
    }
    if (!['http:', 'https:'].includes(target.protocol) || isBlockedHost(target.hostname)) {
      return reply('That link is not allowed.', 400, origin)
    }

    let upstream
    try {
      upstream = await fetch(target.toString(), {
        redirect: 'follow',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
          'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,zh-TW;q=0.8,en;q=0.5',
        },
      })
    } catch (err) {
      return reply(`The site did not respond (${err && err.name === 'TimeoutError' ? 'timed out' : 'network error'}).`, 502, origin)
    }
    if (!upstream.ok) return reply(`The site returned an error (${upstream.status}).`, 502, origin)

    const type = upstream.headers.get('Content-Type') || ''
    if (type && !/html|xml|text\/plain/i.test(type)) return reply('That link is not a web page.', 415, origin)
    const length = Number(upstream.headers.get('Content-Length') || 0)
    if (length > MAX_BYTES) return reply('That page is too large.', 413, origin)

    const body = await upstream.arrayBuffer()
    if (body.byteLength > MAX_BYTES) return reply('That page is too large.', 413, origin)

    return new Response(body, {
      status: 200,
      headers: {
        ...cors(origin),
        'Content-Type': 'application/octet-stream',
        'X-Content-Type': type,
        'X-Final-Url': upstream.url || target.toString(),
        'Cache-Control': 'public, max-age=600',
      },
    })
  },
}

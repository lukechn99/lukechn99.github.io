/**
 * CC-CEDICT lookup. The dictionary ships as public/zh-reader/cedict.tsv
 * (built by scripts/zh-reader/build-dict.py), one headword per line:
 *   word \t pinyin|definitions \x1e pinyin|definitions ...
 * Both simplified and traditional forms are headwords.
 */

export interface Reading {
    pinyin: string
    definitions: string[]
}

export interface Entry {
    word: string
    readings: Reading[]
}

/** Longest word we try to match when the tapped text isn't a known word. */
export const MAX_WORD_LENGTH = 8

let loading: Promise<Map<string, string>> | null = null

export function loadDictionary(): Promise<Map<string, string>> {
    if (!loading) {
        loading = fetch(`${import.meta.env.BASE_URL}zh-reader/cedict.tsv`)
            .then(res => {
                if (!res.ok) throw new Error(`Dictionary request failed (${res.status})`)
                return res.text()
            })
            .then(text => {
                const map = new Map<string, string>()
                let start = 0
                while (start < text.length) {
                    let end = text.indexOf('\n', start)
                    if (end === -1) end = text.length
                    const tab = text.indexOf('\t', start)
                    if (tab > start && tab < end) map.set(text.slice(start, tab), text.slice(tab + 1, end))
                    start = end + 1
                }
                return map
            })
            .catch(err => {
                loading = null // allow a retry
                throw err
            })
    }
    return loading
}

export function lookup(dict: Map<string, string>, word: string): Entry | null {
    const raw = dict.get(word)
    if (!raw) return null
    return {
        word,
        readings: raw.split('\x1e').map(r => {
            const bar = r.indexOf('|')
            return { pinyin: r.slice(0, bar), definitions: r.slice(bar + 1).split('; ') }
        }),
    }
}

/** Length of the longest dictionary word starting at chars[start] (at least 1). */
export function longestMatch(dict: Map<string, string>, chars: string[], start: number): number {
    const max = Math.min(MAX_WORD_LENGTH, chars.length - start)
    for (let n = max; n > 1; n--) {
        if (dict.has(chars.slice(start, start + n).join(''))) return n
    }
    return 1
}

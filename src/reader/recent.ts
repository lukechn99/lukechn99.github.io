/** The last few article links opened in the reader, newest first, kept in localStorage. */

export interface RecentLink {
    url: string
    title: string
}

const KEY = 'zh-reader-recent-links'
export const MAX_RECENT = 5

export function loadRecent(): RecentLink[] {
    try {
        const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
        if (!Array.isArray(parsed)) return []
        return parsed
            .filter((r): r is RecentLink => typeof r?.url === 'string' && typeof r?.title === 'string')
            .slice(0, MAX_RECENT)
    } catch {
        return []
    }
}

export function addRecent(list: RecentLink[], link: RecentLink): RecentLink[] {
    const next = [link, ...list.filter(r => r.url !== link.url)].slice(0, MAX_RECENT)
    try {
        localStorage.setItem(KEY, JSON.stringify(next))
    } catch { /* storage unavailable: keep the list for this visit only */ }
    return next
}

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from 'react'
import { ActionIcon, Alert, Anchor, Autocomplete, Button, Group, Loader, Paper, SegmentedControl, Stack, Text, Textarea, Title } from '@mantine/core'
import { IconX } from '@tabler/icons-react'
import { useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import classes from './ReaderTab.module.css'
import { blocksFromText, fetchArticle } from './article.ts'
import type { Article, Block } from './article.ts'
import { MAX_WORD_LENGTH, loadDictionary, lookup } from './dict.ts'
import type { Entry } from './dict.ts'
import { addRecent, loadRecent } from './recent.ts'
import type { RecentLink } from './recent.ts'

const HAN = /\p{Script=Han}/u

function hostOf(url: string): string {
    try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url }
}
const SEGMENTER = typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter('zh', { granularity: 'word' })
    : null

interface PreparedBlock extends Block {
    chars: string[]
    /** Character offsets where the browser's word segmenter starts or ends a word. */
    boundaries: Set<number>
    /** For each character, the [start, end) of the segmenter word containing it. */
    segments: [number, number][]
}

/** A run of text: a tappable word (han) or plain text between words. */
interface Unit {
    start: number
    end: number
    han: boolean
}

interface Selection {
    block: number
    start: number
    end: number
}

function prepare(block: Block): PreparedBlock {
    const chars = Array.from(block.text)
    const boundaries = new Set<number>([0, chars.length])
    const segments: [number, number][] = new Array(chars.length)
    const pieces = SEGMENTER ? Array.from(SEGMENTER.segment(block.text), s => s.segment) : chars
    let i = 0
    for (const piece of pieces) {
        const n = Array.from(piece).length
        for (let k = i; k < i + n; k++) segments[k] = [i, i + n]
        i += n
        boundaries.add(i)
    }
    return { ...block, chars, boundaries, segments }
}

/**
 * Split a block into words. At each position take the longest dictionary word that
 * ends where the segmenter ends a word; failing that, the longest dictionary word that
 * doesn't cut into a segmenter word found in the dictionary (so 内生动力 doesn't become
 * 内/生动/力); failing that, one character. Before the dictionary loads, use the segmenter's words.
 */
function toUnits(block: PreparedBlock, dict: Map<string, string> | null): Unit[] {
    const { chars, boundaries, segments } = block
    const units: Unit[] = []
    let i = 0
    while (i < chars.length) {
        if (!HAN.test(chars[i]!)) {
            let j = i + 1
            while (j < chars.length && !HAN.test(chars[j]!)) j++
            units.push({ start: i, end: j, han: false })
            i = j
            continue
        }
        let runEnd = i + 1
        while (runEnd < chars.length && HAN.test(chars[runEnd]!)) runEnd++
        while (i < runEnd) {
            let n = 1
            if (dict) {
                const max = Math.min(MAX_WORD_LENGTH, runEnd - i)
                const word = (k: number) => chars.slice(i, i + k).join('')
                let found = 0
                for (let k = max; k > 1 && !found; k--) if (boundaries.has(i + k) && dict.has(word(k))) found = k
                const cutsWord = (end: number) => {
                    const [ss, se] = segments[end - 1] ?? [end - 1, end]
                    return end < se && se - ss > 1 && dict.has(chars.slice(ss, se).join(''))
                }
                for (let k = max; k > 1 && !found; k--) if (dict.has(word(k)) && !cutsWord(i + k)) found = k
                n = found || 1
            } else {
                while (i + n < runEnd && !boundaries.has(i + n)) n++
            }
            units.push({ start: i, end: i + n, han: true })
            i += n
        }
    }
    return units
}

const TONE_MARKS: [RegExp, number][] = [
    [/[āēīōūǖĀĒĪŌŪǕ]/, 1], [/[áéíóúǘÁÉÍÓÚǗ]/, 2], [/[ǎěǐǒǔǚǍĚǏǑǓǙ]/, 3], [/[àèìòùǜÀÈÌÒÙǛ]/, 4],
]

function toneOf(syllable: string): number {
    for (const [re, tone] of TONE_MARKS) if (re.test(syllable)) return tone
    return 5
}

function Pinyin({ text }: { text: string }) {
    return <span className={classes.pinyin}>
        {text.split(' ').map((syl, k) => (
            <span key={k} className={classes[`tone${toneOf(syl)}`]}>{k > 0 ? ' ' : ''}{syl}</span>
        ))}
    </span>
}

const BlockView = memo(function BlockView({ block, units, index, selection }: { block: PreparedBlock, units: Unit[], index: number, selection: Selection | null }) {
    const text = (a: number, b: number) => block.chars.slice(a, b).join('')
    const out: ReactNode[] = units.map(u => {
        if (!u.han) return text(u.start, u.end)
        const props = { key: u.start, 'data-b': index, 'data-s': u.start, 'data-e': u.end }
        if (!selection || selection.end <= u.start || selection.start >= u.end) {
            return <span {...props} className={classes.word}>{text(u.start, u.end)}</span>
        }
        if (selection.start === u.start && selection.end === u.end) {
            return <span {...props} data-sel="" className={`${classes.word} ${classes.selected}`}>{text(u.start, u.end)}</span>
        }
        // A single character picked from the popup: highlight just that part of the word.
        return <span {...props} className={classes.word}>
            {text(u.start, selection.start)}
            <span data-sel="" className={classes.selected}>{text(selection.start, selection.end)}</span>
            {text(selection.end, u.end)}
        </span>
    })
    return block.kind === 'heading'
        ? <h3 className={classes.heading}>{out}</h3>
        : <p className={classes.paragraph}>{out}</p>
})

interface PopupPos { left: number, top: number, arrowLeft: number, above: boolean }

function WordPopup({ entry, word, chars, onPickChar, onClose, dict, pos, popupRef }: {
    entry: Entry | null
    word: string
    chars: string[]
    onPickChar: (offset: number) => void
    onClose: () => void
    dict: Map<string, string>
    pos: PopupPos | null
    popupRef: RefObject<HTMLDivElement | null>
}) {
    const { t } = useTranslation()
    return (
        <Paper
            ref={popupRef}
            shadow="md" radius="md" withBorder p="sm"
            className={classes.popup}
            data-above={pos?.above ? 'true' : 'false'}
            style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden', ['--arrow-left' as string]: `${pos?.arrowLeft ?? 0}px` }}
            role="dialog"
            aria-label={word}
        >
            <Group justify="space-between" align="flex-start" wrap="nowrap" gap="xs">
                <Text className={classes.popupWord} lang="zh">{word}</Text>
                <ActionIcon variant="subtle" color="gray" size="sm" onClick={onClose} aria-label={t('reader.close')}>
                    <IconX size={16} />
                </ActionIcon>
            </Group>
            <div className={classes.popupBody}>
                {entry ? entry.readings.map((r, k) => (
                    <div key={k} className={classes.reading}>
                        <Pinyin text={r.pinyin} />
                        <Text size="sm">{r.definitions.slice(0, 6).join('; ')}</Text>
                    </div>
                )) : <Text size="sm" c="dimmed">{t('reader.noEntry')}</Text>}
            </div>
            {chars.length > 1 && (
                <Group gap={6} mt="xs" className={classes.chars}>
                    {chars.map((c, k) => {
                        const first = lookup(dict, c)?.readings[0]
                        return (
                            <button key={k} type="button" className={classes.charChip} onClick={() => onPickChar(k)}>
                                <span lang="zh">{c}</span>
                                {first && <Pinyin text={first.pinyin} />}
                            </button>
                        )
                    })}
                </Group>
            )}
            <Anchor size="xs" mt={6} display="block" href={`https://www.mdbg.net/chinese/dictionary?wdqb=${encodeURIComponent(word)}`} target="_blank" rel="noopener noreferrer">
                {t('reader.moreOnMdbg')}
            </Anchor>
        </Paper>
    )
}

export default function ReaderTab() {
    const { t } = useTranslation()
    const [params, setParams] = useSearchParams()
    const urlParam = params.get('url') ?? ''

    const [mode, setMode] = useState<'link' | 'paste'>('link')
    const [url, setUrl] = useState(urlParam)
    const [pasted, setPasted] = useState('')
    const [article, setArticle] = useState<Article | null>(null)
    const [loading, setLoading] = useState(false)
    const [recent, setRecent] = useState<RecentLink[]>(loadRecent)
    const [error, setError] = useState<string | null>(null)

    const [dict, setDict] = useState<Map<string, string> | null>(null)
    const [dictError, setDictError] = useState<string | null>(null)
    const [selection, setSelection] = useState<Selection | null>(null)
    const [pos, setPos] = useState<PopupPos | null>(null)

    const containerRef = useRef<HTMLDivElement>(null)
    const popupRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
        let live = true
        loadDictionary().then(d => { if (live) setDict(d) }, (e: unknown) => { if (live) setDictError(String(e)) })
        return () => { live = false }
    }, [])

    // Load the article named in ?url= (also how a share shortcut opens the reader).
    useEffect(() => {
        if (!urlParam) return
        const ctrl = new AbortController()
        setUrl(urlParam)
        setLoading(true)
        setError(null)
        setSelection(null)
        fetchArticle(urlParam, ctrl.signal)
            .then(a => {
                setArticle(a)
                setRecent(list => addRecent(list, { url: urlParam, title: a.title }))
            })
            .catch((e: unknown) => { if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e)) })
            .finally(() => { if (!ctrl.signal.aborted) setLoading(false) })
        return () => ctrl.abort()
    }, [urlParam])

    const blocks = useMemo(() => {
        if (!article) return []
        return [{ kind: 'heading' as const, text: article.title }, ...article.blocks].map(prepare)
    }, [article])

    const units = useMemo(() => blocks.map(block => toUnits(block, dict)), [blocks, dict])

    const recentTitle = (value: string) => recent.find(r => r.url === value)?.title
    const submitLink = () => openLink(url)
    const openLink = (value: string) => {
        const trimmed = value.trim()
        if (!trimmed) return
        const full = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
        if (full === urlParam) {
            // Same link again: force a reload by clearing and resetting.
            setParams({}, { replace: true })
            setTimeout(() => setParams({ url: full }), 0)
        } else {
            setParams({ url: full })
        }
    }

    const submitPaste = () => {
        const parsed = blocksFromText(pasted)
        if (parsed.length === 0) return
        if (urlParam) setParams({}, { replace: true })
        setError(null)
        setSelection(null)
        setArticle({ title: parsed[0]!.text, byline: null, siteName: null, url: null, blocks: parsed.slice(1) })
    }

    const onTextClick = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
        const target = (e.target as HTMLElement).closest<HTMLElement>('[data-b]')
        if (!target) return
        if (!dict) return
        setSelection({ block: Number(target.dataset['b']), start: Number(target.dataset['s']), end: Number(target.dataset['e']) })
    }, [dict])

    // Close on taps outside the text and popup, and on Escape.
    useEffect(() => {
        if (!selection) return
        const onDown = (e: PointerEvent) => {
            const el = e.target as HTMLElement
            if (popupRef.current?.contains(el) || el.closest('[data-b]')) return
            setSelection(null)
        }
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSelection(null) }
        document.addEventListener('pointerdown', onDown)
        document.addEventListener('keydown', onKey)
        return () => {
            document.removeEventListener('pointerdown', onDown)
            document.removeEventListener('keydown', onKey)
        }
    }, [selection])

    // Anchor the popup to the selected word: below it, or above when there's no room below.
    const place = useCallback(() => {
        const container = containerRef.current
        const popup = popupRef.current
        if (!selection || !container || !popup) { setPos(null); return }
        const selected = container.querySelector<HTMLElement>('[data-sel]')
        // If the word wraps onto two lines, anchor to its first line.
        const rect = selected?.getClientRects()[0]
        if (!rect) { setPos(null); return }
        const box = container.getBoundingClientRect()
        const anchorLeft = rect.left
        const anchorRight = rect.right
        const anchorTop = rect.top
        const anchorBottom = rect.bottom
        const width = popup.offsetWidth
        const height = popup.offsetHeight
        const gap = 10
        const center = (anchorLeft + anchorRight) / 2 - box.left
        const left = Math.max(4, Math.min(center - width / 2, box.width - width - 4))
        const roomBelow = window.innerHeight - anchorBottom
        const above = roomBelow < height + gap + 8 && anchorTop > height + gap + 64
        const top = above ? anchorTop - box.top - height - gap : anchorBottom - box.top + gap
        setPos({ left, top, above, arrowLeft: Math.max(14, Math.min(center - left, width - 14)) })
    }, [selection])

    useLayoutEffect(() => { place() }, [place, dict])
    useEffect(() => {
        if (!selection) return
        window.addEventListener('resize', place)
        return () => window.removeEventListener('resize', place)
    }, [selection, place])

    const selBlock = selection ? blocks[selection.block] : undefined
    const selChars = selection && selBlock ? selBlock.chars.slice(selection.start, selection.end) : []
    const selWord = selChars.join('')
    const entry = dict && selWord ? lookup(dict, selWord) : null

    return (
        <Stack gap="md" className={classes.root}>
            <Stack gap="xs" className={classes.form}>
                <SegmentedControl
                    value={mode}
                    onChange={v => setMode(v as 'link' | 'paste')}
                    data={[{ value: 'link', label: t('reader.modeLink') }, { value: 'paste', label: t('reader.modePaste') }]}
                />
                {mode === 'link' ? (
                    <form onSubmit={e => { e.preventDefault(); submitLink() }} style={{ width: '100%', maxWidth: 'none' }}>
                        <Group gap="xs" wrap="nowrap" w="100%">
                            <Autocomplete
                                style={{ flex: 1 }}
                                inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false}
                                placeholder={t('reader.urlPlaceholder')}
                                value={url}
                                onChange={setUrl}
                                aria-label={t('reader.urlLabel')}
                                data={recent.map(r => r.url)}
                                // Show every recent link when the box is empty or still holds a link from the list.
                                filter={({ options, search }) => {
                                    const q = search.trim().toLowerCase()
                                    if (!q || recent.some(r => r.url.toLowerCase() === q)) return options
                                    return options.filter(o => 'value' in o && (o.value.toLowerCase().includes(q) || (recentTitle(o.value) ?? '').toLowerCase().includes(q)))
                                }}
                                renderOption={({ option }) => (
                                    <Stack gap={0} style={{ minWidth: 0, width: '100%', overflow: 'hidden' }}>
                                        <Text size="sm" lang="zh" truncate="end">{recentTitle(option.value) ?? option.value}</Text>
                                        <Text size="xs" c="dimmed" truncate="end">{hostOf(option.value)}</Text>
                                    </Stack>
                                )}
                                onOptionSubmit={value => { setUrl(value); openLink(value) }}
                                comboboxProps={{ withinPortal: true, zIndex: 1300 }}
                            />
                            <Button type="submit" loading={loading}>{t('reader.read')}</Button>
                        </Group>
                    </form>
                ) : (
                    <Stack gap="xs">
                        <Textarea
                            autosize minRows={4} maxRows={10}
                            placeholder={t('reader.pastePlaceholder')}
                            value={pasted}
                            onChange={e => setPasted(e.currentTarget.value)}
                            aria-label={t('reader.pasteLabel')}
                            lang="zh"
                        />
                        <Button onClick={submitPaste} disabled={!pasted.trim()} style={{ alignSelf: 'flex-end' }}>{t('reader.read')}</Button>
                    </Stack>
                )}
                {!dict && !dictError && (
                    <Group gap="xs"><Loader size="xs" /><Text size="xs" c="dimmed">{t('reader.loadingDictionary')}</Text></Group>
                )}
                {dictError && <Alert color="red" variant="light">{t('reader.dictionaryError')}</Alert>}
                {error && <Alert color="red" variant="light" title={t('reader.fetchError')}>{error}</Alert>}
            </Stack>

            {loading && <Group justify="center" p="lg"><Loader /></Group>}

            {!loading && article && (
                <div ref={containerRef} className={classes.article} onClick={onTextClick} lang="zh">
                    {(article.siteName || article.byline || article.url) && (
                        <Text size="sm" c="dimmed" mb="xs" lang="und">
                            {[article.siteName, article.byline].filter(Boolean).join(' · ')}
                            {article.url && <> {article.siteName || article.byline ? '· ' : ''}<Anchor size="sm" href={article.url} target="_blank" rel="noopener noreferrer">{t('reader.original')}</Anchor></>}
                        </Text>
                    )}
                    {blocks.map((block, b) => (
                        <BlockView key={b} block={block} units={units[b] ?? []} index={b} selection={selection?.block === b ? selection : null} />
                    ))}
                    {selection && dict && (
                        <WordPopup
                            entry={entry}
                            word={selWord}
                            chars={selChars}
                            dict={dict}
                            pos={pos}
                            popupRef={popupRef}
                            onClose={() => setSelection(null)}
                            onPickChar={k => setSelection(s => s && { block: s.block, start: s.start + k, end: s.start + k + 1 })}
                        />
                    )}
                </div>
            )}

            {!article && !loading && (
                <Stack gap={4} className={classes.empty}>
                    <Title order={4}>{t('reader.emptyTitle')}</Title>
                    <Text size="sm" c="dimmed">{t('reader.emptyBody')}</Text>
                </Stack>
            )}

            <Text size="xs" c="dimmed" ta="center">
                {t('reader.credit')}{' '}
                <Anchor size="xs" href="https://cc-cedict.org/wiki/" target="_blank" rel="noopener noreferrer">CC-CEDICT</Anchor>
                {' '}(CC BY-SA 4.0)
            </Text>
        </Stack>
    )
}

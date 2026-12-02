import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from 'react'
import { ActionIcon, Alert, Anchor, Button, Group, Loader, Paper, SegmentedControl, Stack, Text, TextInput, Textarea, Title } from '@mantine/core'
import { IconX } from '@tabler/icons-react'
import { useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import classes from './ReaderTab.module.css'
import { blocksFromText, fetchArticle } from './article.ts'
import type { Article, Block } from './article.ts'
import { loadDictionary, longestMatch, lookup } from './dict.ts'
import type { Entry } from './dict.ts'

const HAN = /\p{Script=Han}/u
const SEGMENTER = typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter('zh', { granularity: 'word' })
    : null

interface PreparedBlock extends Block {
    chars: string[]
    /** For each character, the [start, end) character range of the word the segmenter put it in. */
    segments: [number, number][]
}

interface Selection {
    block: number
    start: number
    end: number
}

function prepare(block: Block): PreparedBlock {
    const chars = Array.from(block.text)
    const segments: [number, number][] = new Array(chars.length)
    const pieces = SEGMENTER ? Array.from(SEGMENTER.segment(block.text), s => s.segment) : chars
    let i = 0
    for (const piece of pieces) {
        const n = Array.from(piece).length
        for (let k = i; k < i + n; k++) segments[k] = [i, i + n]
        i += n
    }
    return { ...block, chars, segments }
}

function selectionFor(dict: Map<string, string>, block: PreparedBlock, b: number, i: number, current: Selection | null): Selection {
    // Tapping inside the current multi-character word narrows to the tapped character.
    if (current && current.block === b && i >= current.start && i < current.end && current.end - current.start > 1) {
        return { block: b, start: i, end: i + 1 }
    }
    const [s, e] = block.segments[i] ?? [i, i + 1]
    const word = block.chars.slice(s, e).join('')
    if (e - s > 1 && block.chars.slice(s, e).every(c => HAN.test(c)) && dict.has(word)) {
        return { block: b, start: s, end: e }
    }
    return { block: b, start: i, end: i + longestMatch(dict, block.chars, i) }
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

const BlockView = memo(function BlockView({ block, index, selection }: { block: PreparedBlock, index: number, selection: Selection | null }) {
    const out: ReactNode[] = []
    let plain = ''
    block.chars.forEach((ch, i) => {
        if (!HAN.test(ch)) {
            plain += ch
            return
        }
        if (plain) { out.push(plain); plain = '' }
        const selected = selection !== null && i >= selection.start && i < selection.end
        out.push(
            <span key={i} data-b={index} data-i={i} className={selected ? `${classes.han} ${classes.selected}` : classes.han}>{ch}</span>,
        )
    })
    if (plain) out.push(plain)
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
            .then(a => setArticle(a))
            .catch((e: unknown) => { if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e)) })
            .finally(() => { if (!ctrl.signal.aborted) setLoading(false) })
        return () => ctrl.abort()
    }, [urlParam])

    const blocks = useMemo(() => {
        if (!article) return []
        return [{ kind: 'heading' as const, text: article.title }, ...article.blocks].map(prepare)
    }, [article])

    const submitLink = () => {
        const trimmed = url.trim()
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
        const b = Number(target.dataset['b'])
        const i = Number(target.dataset['i'])
        const block = blocks[b]
        if (!block || !dict) return
        setSelection(cur => selectionFor(dict, block, b, i, cur))
    }, [blocks, dict])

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
        const spans = container.querySelectorAll<HTMLElement>(`[data-b="${selection.block}"].${classes.selected}`)
        const first = spans[0]
        const last = spans[spans.length - 1]
        if (!first || !last) { setPos(null); return }
        const box = container.getBoundingClientRect()
        const a = first.getBoundingClientRect()
        const z = last.getBoundingClientRect()
        // If the word wraps onto two lines, anchor to its first line.
        const sameLine = Math.abs(a.top - z.top) < 4
        const anchorLeft = a.left
        const anchorRight = sameLine ? z.right : a.right
        const anchorTop = a.top
        const anchorBottom = sameLine ? Math.max(a.bottom, z.bottom) : a.bottom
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
                    <form onSubmit={e => { e.preventDefault(); submitLink() }}>
                        <Group gap="xs" wrap="nowrap">
                            <TextInput
                                style={{ flex: 1 }}
                                type="text" inputMode="url" autoCapitalize="off" autoCorrect="off"
                                placeholder={t('reader.urlPlaceholder')}
                                value={url}
                                onChange={e => setUrl(e.currentTarget.value)}
                                aria-label={t('reader.urlLabel')}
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
                        <BlockView key={b} block={block} index={b} selection={selection?.block === b ? selection : null} />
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

import type { Frame } from '@playwright/test'

export type Finding = { rule: 'break' | 'reading'; word: string; detail: string; where: string }

export type ScanInput = {
    /** Words of the account's cards with their readings, without articles. */
    words: Array<{ word: string; reading: string }>
    /** Own language written in Cyrillic and the study language is not: any Latin text next to a word is its reading. */
    latinIsReading: boolean
    /** Letters of a study language that needs a reading, or null. */
    script: string | null
}

/**
 * Looks at what is on the screen now, in one frame:
 *   break    a word whose letters are on two lines without a hyphen (#779, #908, #987, #991, #1023)
 *   reading  a word of the study language with no reading next to it (#936, #942, #994, #1000, #1008, #1021)
 */
export function scanFrame(frame: Frame, input: ScanInput): Promise<{ findings: Finding[]; words: number; read: number; readings: string[] }> {
    return frame.evaluate(({ words, latinIsReading, script }) => {
        type Hit = { rule: 'break' | 'reading'; word: string; detail: string; where: string }
        const findings: Hit[] = []
        const seen = new Set<string>()
        const add = (hit: Hit) => {
            const key = `${hit.rule}|${hit.word}|${hit.where}`
            if (!seen.has(key)) { seen.add(key); findings.push(hit) }
        }
        const nameOf = (el: Element | null) => {
            const parts: string[] = []
            for (let e = el; e && e !== document.body && parts.length < 3; e = e.parentElement) {
                const cls = [...e.classList].filter((c) => !/\d{3,}|^css-/.test(c)).slice(0, 2).join('.')
                parts.unshift(e.id ? `#${e.id}` : `${e.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`)
            }
            return parts.join(' > ')
        }
        const visible = (el: Element, rect: DOMRect) => {
            if (rect.width < 2 || rect.height < 2 || rect.bottom <= 0 || rect.right <= 0) return false
            if (rect.top >= innerHeight || rect.left >= innerWidth) return false
            if (!(el as HTMLElement).checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false
            // Something on top of it: a dialog over the page, the other side of a card.
            const x = Math.min(Math.max(rect.left + rect.width / 2, 0), innerWidth - 1)
            const y = Math.min(Math.max(rect.top + rect.height / 2, 0), innerHeight - 1)
            return document.elementsFromPoint(x, y).slice(0, 4).some((top) => top === el || el.contains(top) || top.contains(el))
                && (() => { const top = document.elementFromPoint(x, y); return !top || top === el || el.contains(top) || top.contains(el) || getComputedStyle(el).pointerEvents === 'none' })()
        }
        const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/[^\p{L}]/gu, '')
        const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
        const texts: Array<{ node: Text; el: Element; text: string }> = []
        // Everything drawn, also below the edge of the screen: a reading may stand there.
        const drawn: typeof texts = []
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
            const node = walker.currentNode as Text
            const el = node.parentElement
            if (!el || !node.data.trim() || el.closest('script,style,noscript,select')) continue
            const range = document.createRange()
            range.selectNodeContents(node)
            const box = range.getBoundingClientRect()
            // A soft hyphen is not a letter: with it the word would not be found among the words of the account.
            const letters = node.data.replaceAll('\u00ad', '')
            if (box.width > 1 && box.height > 1 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) drawn.push({ node, el, text: letters })
            if (visible(el, box)) texts.push({ node, el, text: letters })
        }

        for (const { node, el } of texts) {
            const text = node.data
            for (const m of text.matchAll(/[\p{L}\p{M}\p{N}'’\u00ad]+/gu)) {
                const word = m[0]
                const len = [...word].length
                if (len < 2) continue
                // Chinese and Japanese lines break between any two characters; only a label that is one word must hold.
                if (cjk.test(word) && (text.trim() !== word || len > 6)) continue
                const range = document.createRange()
                range.setStart(node, m.index)
                range.setEnd(node, m.index + word.length)
                const rects = [...range.getClientRects()].filter((r) => r.width > 0.5)
                if (rects.length < 2) continue
                const first = rects[0]!
                const lower = rects.find((r) => r.top > first.top + first.height * 0.6)
                if (!lower) continue
                // Where the line changed: the letters before it.
                let head = ''
                for (let i = m.index; i < m.index + word.length; i++) {
                    range.setStart(node, i)
                    range.setEnd(node, i + 1)
                    // After a soft hyphen a letter has two boxes, the hyphen's and its own.
                    const r = [...range.getClientRects()].pop()
                    if (r && r.width > 0.5 && r.top > first.top + first.height * 0.6) break
                    head += node.data[i]
                }
                if (head.endsWith('\u00ad')) continue
                // Without permission to cut a word only a hyphen can still end the line inside it.
                if (getComputedStyle(el).hyphens === 'auto') {
                    const style = (el as HTMLElement).style
                    const [wrap, brk] = [style.overflowWrap, style.wordBreak]
                    style.overflowWrap = 'normal'
                    style.wordBreak = 'normal'
                    range.setStart(node, m.index)
                    range.setEnd(node, m.index + word.length)
                    const still = [...range.getClientRects()].some((r) => r.width > 0.5 && r.top > first.top + first.height * 0.6)
                    style.overflowWrap = wrap
                    style.wordBreak = brk
                    if (still) continue
                }
                add({ rule: 'break', word, detail: `«${head}» / «${word.slice(head.length)}»`, where: nameOf(el) })
            }
        }

        if (!script) return { findings, words: texts.length, read: 0, readings: [] }
        const inScript = new RegExp(`[${script}]`, 'u')
        const known = new Map(words.map((w) => [w.word.toLowerCase(), w.reading]))
        const study = texts.filter((t) => inScript.test(t.text))
        const drawnStudy = drawn.filter((t) => inScript.test(t.text))
        const repeats = new Map<string, number>()
        const wordsNear = new Map<string, Set<string>>()
        for (const t of drawn) {
            if (inScript.test(t.text)) continue
            let box: Element | null = t.el
            const inside = () => drawnStudy.filter((x) => box!.contains(x.el)).map((x) => x.text.trim())
            while (box && box !== document.body && !inside().length) box = box.parentElement
            if (!box || box === document.body) continue
            const caption = t.text.trim()
            const words = wordsNear.get(caption) ?? new Set<string>()
            for (const w of inside()) words.add(w)
            wordsNear.set(caption, words)
        }
        for (const [caption, words] of wordsNear) repeats.set(caption, words.size)
        let read = 0
        const readings: string[] = []
        for (const { el, text } of study) {
            const word = text.trim()
            const reading = known.get(word.toLowerCase())
            // Words of the account are checked by their reading. A game's own words can be checked only
            // where Latin letters can be nothing else, and single letters and long texts are not words.
            if (reading === undefined && (!latinIsReading || [...word].length > 24 || (!cjk.test(word) && [...word].length < 2))) continue
            // The widest block that still holds this word alone.
            let block: Element = el
            const others = (e: Element) => drawnStudy.some((t) => t.el !== el && e.contains(t.el) && t.text.trim() !== word)
            while (block.parentElement && block.parentElement !== document.body && !others(block.parentElement)) block = block.parentElement
            // A Latin text that stands next to several words is a caption of the game, not a reading.
            const inBlock = drawn.filter((t) => block.contains(t.el))
            const near = inBlock.filter((t) => (repeats.get(t.text.trim()) ?? 0) < 2).map((t) => t.text).join(' ')
            // One word can be romanized in two ways ("Chīsai", "chiisai"), so any Latin text will do where it can only be a reading.
            const found = reading && plain(inBlock.map((t) => t.text).join(' ')).includes(plain(reading)) || latinIsReading && /[a-zāáǎàēéěèīíǐìōóǒòūúǔùêâîôû]{1,}/iu.test(near)
            if (found) { read++; if (reading === undefined) readings.push(near.slice(0, 60)) }
            else add({ rule: 'reading', word, detail: reading ? `expected «${reading}»` : 'no Latin letters next to it', where: nameOf(el) })
        }
        return { findings, words: texts.length, read, readings }
    }, input)
}

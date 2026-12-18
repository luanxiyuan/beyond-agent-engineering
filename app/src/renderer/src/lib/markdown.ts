// A small, safe Markdown parser. It produces a plain data tree; React renders the tree as elements,
// so no raw input is ever turned into HTML. Only http, https and mailto links are kept.
//
// Supported: headings, paragraphs, bold, italic, strikethrough, inline code, fenced code, links,
// bare URLs, block quotes, bullet / numbered / task lists (nested), tables, horizontal rules.

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'code'; text: string }
  | { t: 'strong'; children: Inline[] }
  | { t: 'em'; children: Inline[] }
  | { t: 'del'; children: Inline[] }
  | { t: 'link'; href: string; children: Inline[] }
  | { t: 'br' }

export interface ListItem {
  /** Set for task list items ("- [ ]" and "- [x]"). */
  checked?: boolean
  children: Block[]
}

export type Align = 'left' | 'center' | 'right' | null

export type Block =
  | { t: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: Inline[] }
  | { t: 'p'; children: Inline[] }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { t: 'code'; lang: string; text: string }
  | { t: 'quote'; children: Block[] }
  | { t: 'hr' }
  | { t: 'table'; align: Align[]; header: Inline[][]; rows: Inline[][][] }

// ------------------------------------------------------------------ links

const SAFE_PROTOCOLS = ['http:', 'https:', 'mailto:']

/** Returns the URL when it is safe to link to, otherwise null. */
export function safeHref(url: string): string | null {
  const u = url.trim()
  if (!u || /[\u0000-\u001f\s]/.test(u)) return null
  const m = /^([a-z][a-z0-9+.-]*:)/i.exec(u)
  if (!m) return null
  return SAFE_PROTOCOLS.includes(m[1].toLowerCase()) ? u : null
}

// ------------------------------------------------------------------ inline

const ESCAPABLE = '\\`*_{}[]()#+-.!|~<>'

function isWordChar(ch: string | undefined): boolean {
  return !!ch && /[\p{L}\p{N}]/u.test(ch)
}

function trimUrl(url: string): string {
  let u = url
  while (/[.,;:!?'"]$/.test(u)) u = u.slice(0, -1)
  // Drop an unbalanced closing parenthesis, as in "(see https://x.y)".
  while (u.endsWith(')') && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0)) u = u.slice(0, -1)
  return u
}

export function parseInline(src: string): Inline[] {
  const out: Inline[] = []
  let buf = ''
  const flush = () => {
    if (buf) {
      out.push({ t: 'text', text: buf })
      buf = ''
    }
  }
  const push = (n: Inline) => {
    flush()
    out.push(n)
  }

  let i = 0
  while (i < src.length) {
    const ch = src[i]

    // hard line break: two spaces then newline, or backslash then newline
    if (ch === '\n') {
      if (/ {2,}$/.test(buf) || buf.endsWith('\\')) {
        buf = buf.replace(/( {2,}|\\)$/, '')
        push({ t: 'br' })
      } else {
        buf = buf.replace(/ +$/, '') + ' '
      }
      i++
      continue
    }

    if (ch === '\\' && i + 1 < src.length && ESCAPABLE.includes(src[i + 1])) {
      buf += src[i + 1]
      i += 2
      continue
    }

    if (ch === '`') {
      let n = 1
      while (src[i + n] === '`') n++
      const fence = '`'.repeat(n)
      const end = src.indexOf(fence, i + n)
      if (end > i + n) {
        let text = src.slice(i + n, end)
        if (text.length > 2 && text.startsWith(' ') && text.endsWith(' ')) text = text.slice(1, -1)
        push({ t: 'code', text })
        i = end + n
        continue
      }
      buf += fence
      i += n
      continue
    }

    if ((ch === '*' || ch === '_') && src[i + 1] === ch) {
      const mark = ch + ch
      const end = findClosing(src, mark, i + 2)
      if (end > i + 2 && !(ch === '_' && isWordChar(src[i - 1]))) {
        push({ t: 'strong', children: parseInline(src.slice(i + 2, end)) })
        i = end + 2
        continue
      }
    }

    if (ch === '~' && src[i + 1] === '~') {
      const end = findClosing(src, '~~', i + 2)
      if (end > i + 2) {
        push({ t: 'del', children: parseInline(src.slice(i + 2, end)) })
        i = end + 2
        continue
      }
    }

    if (ch === '*' || ch === '_') {
      const prev = src[i - 1]
      const next = src[i + 1]
      const canOpen = next !== undefined && !/\s/.test(next) && !(ch === '_' && isWordChar(prev))
      if (canOpen) {
        const end = findClosing(src, ch, i + 1)
        if (end > i + 1 && !/\s/.test(src[end - 1]) && !(ch === '_' && isWordChar(src[end + 1]))) {
          push({ t: 'em', children: parseInline(src.slice(i + 1, end)) })
          i = end + 1
          continue
        }
      }
    }

    if (ch === '!' && src[i + 1] === '[') {
      // Images are never loaded. Show the alt text instead.
      const link = matchLink(src, i + 1)
      if (link) {
        buf += link.label
        i = link.end
        continue
      }
    }

    if (ch === '[') {
      const link = matchLink(src, i)
      if (link) {
        const href = safeHref(link.href)
        const children = parseInline(link.label)
        if (href) push({ t: 'link', href, children })
        else for (const c of children) push(c)
        i = link.end
        continue
      }
    }

    if (ch === '<') {
      const m = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(src.slice(i))
      if (m) {
        const href = safeHref(m[1])
        if (href) {
          push({ t: 'link', href, children: [{ t: 'text', text: m[1] }] })
          i += m[0].length
          continue
        }
      }
    }

    if ((ch === 'h' || ch === 'H') && !isWordChar(src[i - 1])) {
      const m = /^https?:\/\/[^\s<>]+/i.exec(src.slice(i))
      if (m) {
        const url = trimUrl(m[0])
        const href = safeHref(url)
        if (href) {
          push({ t: 'link', href, children: [{ t: 'text', text: url }] })
          i += url.length
          continue
        }
      }
    }

    buf += ch
    i++
  }
  flush()
  return out
}

/** Index of the next unescaped `mark` at or after `from`, skipping inline code spans. */
function findClosing(src: string, mark: string, from: number): number {
  let i = from
  while (i < src.length) {
    if (src[i] === '\\') {
      i += 2
      continue
    }
    if (src[i] === '`') {
      let n = 1
      while (src[i + n] === '`') n++
      const end = src.indexOf('`'.repeat(n), i + n)
      i = end > 0 ? end + n : i + n
      continue
    }
    if (src.startsWith(mark, i)) {
      // For a single "*" do not stop at the first half of "**".
      if (mark.length === 1 && src[i + 1] === mark) {
        i += 2
        continue
      }
      return i
    }
    i++
  }
  return -1
}

function matchLink(src: string, at: number): { label: string; href: string; end: number } | null {
  if (src[at] !== '[') return null
  let depth = 0
  let i = at
  for (; i < src.length; i++) {
    const c = src[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === '[') depth++
    else if (c === ']') {
      depth--
      if (depth === 0) break
    }
  }
  if (depth !== 0 || src[i + 1] !== '(') return null
  const close = findParen(src, i + 1)
  if (close < 0) return null
  let href = src.slice(i + 2, close).trim()
  const titled = /^(\S+)\s+["'][^"']*["']$/.exec(href)
  if (titled) href = titled[1]
  href = href.replace(/^<|>$/g, '')
  return { label: src.slice(at + 1, i), href, end: close + 1 }
}

function findParen(src: string, open: number): number {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '\\') {
      i++
      continue
    }
    if (src[i] === '(') depth++
    else if (src[i] === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

// ------------------------------------------------------------------ blocks

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)/
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/
const HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const QUOTE = /^\s{0,3}>\s?(.*)$/
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/

function indentOf(line: string): number {
  let n = 0
  for (const c of line) {
    if (c === ' ') n++
    else if (c === '\t') n += 4
    else break
  }
  return n
}

function startsBlock(line: string, next: string | undefined): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    HR.test(line) ||
    QUOTE.test(line) ||
    LIST.test(line) ||
    (line.includes('|') && next !== undefined && TABLE_SEP.test(next) && next.includes('-'))
  )
}

function splitRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|'
      i++
    } else if (s[i] === '|') {
      cells.push(cur.trim())
      cur = ''
    } else cur += s[i]
  }
  cells.push(cur.trim())
  return cells
}

function alignOf(cell: string): Align {
  const c = cell.trim()
  const l = c.startsWith(':')
  const r = c.endsWith(':')
  return l && r ? 'center' : r ? 'right' : l ? 'left' : null
}

export function parseMarkdown(src: string): Block[] {
  return parseBlocks(src.replace(/\r\n?/g, '\n').split('\n'))
}

function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }

    const fence = FENCE.exec(line)
    if (fence) {
      const [, indent, marks, lang] = fence
      const body: string[] = []
      i++
      while (i < lines.length) {
        const l = lines[i]
        const close = /^\s*(`{3,}|~{3,})\s*$/.exec(l)
        if (close && close[1][0] === marks[0] && close[1].length >= marks.length) {
          i++
          break
        }
        body.push(l.startsWith(indent) ? l.slice(indent.length) : l.trimStart())
        i++
      }
      blocks.push({ t: 'code', lang, text: body.join('\n') })
      continue
    }

    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push({ t: 'heading', level: heading[1].length as 1 | 2 | 3 | 4 | 5 | 6, children: parseInline(heading[2]) })
      i++
      continue
    }

    if (HR.test(line)) {
      blocks.push({ t: 'hr' })
      i++
      continue
    }

    if (QUOTE.test(line)) {
      const inner: string[] = []
      while (i < lines.length && (QUOTE.test(lines[i]) || (lines[i].trim() && !startsBlock(lines[i], lines[i + 1]) && inner.length))) {
        const m = QUOTE.exec(lines[i])
        inner.push(m ? m[1] : lines[i])
        i++
      }
      blocks.push({ t: 'quote', children: parseBlocks(inner) })
      continue
    }

    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const header = splitRow(line)
      const sep = splitRow(lines[i + 1])
      if (sep.length === header.length) {
        const rows: Inline[][][] = []
        i += 2
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          const cells = splitRow(lines[i])
          rows.push(header.map((_, c) => parseInline(cells[c] ?? '')))
          i++
        }
        blocks.push({ t: 'table', align: sep.map(alignOf), header: header.map(parseInline), rows })
        continue
      }
    }

    const list = LIST.exec(line)
    if (list) {
      const res = parseList(lines, i)
      blocks.push(res.block)
      i = res.next
      continue
    }

    const para: string[] = [line]
    i++
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1])) {
      para.push(lines[i])
      i++
    }
    blocks.push({ t: 'p', children: parseInline(para.map((l, idx) => (idx === 0 ? l.trimStart() : l.trimStart())).join('\n')) })
  }
  return blocks
}

function parseList(lines: string[], start: number): { block: Extract<Block, { t: 'list' }>; next: number } {
  const first = LIST.exec(lines[start]) as RegExpExecArray
  const baseIndent = indentOf(first[1])
  const ordered = /\d/.test(first[2])
  const startNum = ordered ? parseInt(first[2], 10) : 1
  const items: ListItem[] = []

  let i = start
  while (i < lines.length) {
    const m = LIST.exec(lines[i])
    if (!m || indentOf(m[1]) !== baseIndent || /\d/.test(m[2]) !== ordered) break

    const contentIndent = baseIndent + m[2].length + 1
    const itemLines: string[] = [m[3]]
    i++
    while (i < lines.length) {
      const l = lines[i]
      if (!l.trim()) {
        // A blank line stays in the item only when the next non-blank line is indented under it.
        let j = i + 1
        while (j < lines.length && !lines[j].trim()) j++
        if (j < lines.length && indentOf(lines[j]) >= contentIndent) {
          for (let k = i; k < j; k++) itemLines.push('')
          i = j
          continue
        }
        break
      }
      const ind = indentOf(l)
      if (ind >= contentIndent) {
        itemLines.push(stripIndent(l, contentIndent))
        i++
        continue
      }
      const sibling = LIST.exec(l)
      if (sibling && indentOf(sibling[1]) <= baseIndent) break
      if (sibling && ind > baseIndent) {
        // A nested list written with less indentation than the item text.
        itemLines.push(stripIndent(l, baseIndent + 1))
        i++
        continue
      }
      if (startsBlock(l, lines[i + 1])) break
      itemLines.push(l.trimStart()) // lazy continuation of the item text
      i++
    }

    let checked: boolean | undefined
    const task = /^\[([ xX])\]\s+(.*)$/s.exec(itemLines[0])
    if (task) {
      checked = task[1] !== ' '
      itemLines[0] = task[2]
    }
    items.push({ checked, children: parseBlocks(itemLines) })
  }
  return { block: { t: 'list', ordered, start: startNum, items }, next: i }
}

function stripIndent(line: string, n: number): string {
  let removed = 0
  let idx = 0
  while (idx < line.length && removed < n) {
    if (line[idx] === ' ') removed++
    else if (line[idx] === '\t') removed += 4
    else break
    idx++
  }
  return line.slice(idx)
}

/** Plain text of an inline tree, for aria labels and tests. */
export function inlineText(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.t) {
        case 'text':
        case 'code':
          return n.text
        case 'br':
          return '\n'
        default:
          return inlineText(n.children)
      }
    })
    .join('')
}

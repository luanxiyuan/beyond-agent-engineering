import { describe, expect, it } from 'vitest'
import { inlineText, parseInline, parseMarkdown, safeHref } from '../../src/renderer/src/lib/markdown'

describe('safeHref', () => {
  it('keeps http, https and mailto', () => {
    expect(safeHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1')
    expect(safeHref('http://example.com')).toBe('http://example.com')
    expect(safeHref('mailto:a@b.co')).toBe('mailto:a@b.co')
  })
  it('rejects script-like and relative targets', () => {
    expect(safeHref('javascript:alert(1)')).toBeNull()
    expect(safeHref('JaVaScRiPt:alert(1)')).toBeNull()
    expect(safeHref('data:text/html;base64,AAAA')).toBeNull()
    expect(safeHref('file:///etc/passwd')).toBeNull()
    expect(safeHref('/relative/path')).toBeNull()
    expect(safeHref('https://exa mple.com')).toBeNull()
    expect(safeHref('')).toBeNull()
  })
})

describe('parseInline', () => {
  it('parses emphasis, strong, code and strike', () => {
    const n = parseInline('a **b** *c* `d` ~~e~~')
    expect(n.map((x) => x.t)).toEqual(['text', 'strong', 'text', 'em', 'text', 'code', 'text', 'del'])
  })
  it('does not treat snake_case as emphasis', () => {
    expect(inlineText(parseInline('use snake_case_name here'))).toBe('use snake_case_name here')
    expect(parseInline('use snake_case_name here').every((x) => x.t === 'text')).toBe(true)
  })
  it('keeps raw HTML as text', () => {
    const n = parseInline('<script>alert(1)</script> <img src=x onerror=y>')
    expect(n.every((x) => x.t === 'text')).toBe(true)
    expect(inlineText(n)).toContain('<script>')
  })
  it('turns unsafe links into plain text and safe ones into links', () => {
    const bad = parseInline('[click](javascript:alert(1))')
    expect(bad.some((x) => x.t === 'link')).toBe(false)
    expect(inlineText(bad)).toBe('click')
    const ok = parseInline('[docs](https://example.com/x_(y))')
    expect(ok).toEqual([{ t: 'link', href: 'https://example.com/x_(y)', children: [{ t: 'text', text: 'docs' }] }])
  })
  it('links bare URLs without trailing punctuation', () => {
    const n = parseInline('See https://github.com/a/b/pull/12.')
    const link = n.find((x) => x.t === 'link')
    expect(link && link.t === 'link' && link.href).toBe('https://github.com/a/b/pull/12')
  })
  it('never loads images, it shows the alt text', () => {
    const n = parseInline('![logo](https://example.com/x.png)')
    expect(n.some((x) => x.t === 'link')).toBe(false)
    expect(inlineText(n)).toBe('logo')
  })
  it('honours escapes and code spans', () => {
    expect(inlineText(parseInline('\\*not em\\*'))).toBe('*not em*')
    const n = parseInline('`a * b * c`')
    expect(n).toEqual([{ t: 'code', text: 'a * b * c' }])
  })
  it('supports hard breaks', () => {
    expect(parseInline('one  \ntwo').map((x) => x.t)).toEqual(['text', 'br', 'text'])
  })
})

describe('parseMarkdown', () => {
  it('parses headings and paragraphs', () => {
    const b = parseMarkdown('# Title\n\nSome *text*\nmore text\n\n### Sub')
    expect(b.map((x) => x.t)).toEqual(['heading', 'p', 'heading'])
    expect(b[0]).toMatchObject({ t: 'heading', level: 1 })
    expect(b[2]).toMatchObject({ t: 'heading', level: 3 })
    expect(b[1].t === 'p' && inlineText(b[1].children)).toBe('Some text more text')
  })
  it('parses fenced code verbatim', () => {
    const b = parseMarkdown('```ts\nconst a = 1 < 2 && "<b>"\n```\nafter')
    expect(b[0]).toEqual({ t: 'code', lang: 'ts', text: 'const a = 1 < 2 && "<b>"' })
    expect(b[1].t).toBe('p')
  })
  it('closes an unterminated fence at the end of input', () => {
    const b = parseMarkdown('```\nline1\nline2')
    expect(b).toEqual([{ t: 'code', lang: '', text: 'line1\nline2' }])
  })
  it('parses nested and task lists', () => {
    const b = parseMarkdown('- one\n  - nested\n- [x] done\n- [ ] todo\n\n1. a\n2. b')
    expect(b[0].t).toBe('list')
    if (b[0].t !== 'list') return
    expect(b[0].items).toHaveLength(3)
    expect(b[0].items[0].children.map((c) => c.t)).toEqual(['p', 'list'])
    expect(b[0].items[1].checked).toBe(true)
    expect(b[0].items[2].checked).toBe(false)
    expect(b[1]).toMatchObject({ t: 'list', ordered: true, start: 1 })
  })
  it('parses tables with alignment', () => {
    const b = parseMarkdown('| A | B |\n|:--|--:|\n| 1 | 2 |\n| 3 | 4 |')
    expect(b).toHaveLength(1)
    const t = b[0]
    expect(t.t).toBe('table')
    if (t.t !== 'table') return
    expect(t.align).toEqual(['left', 'right'])
    expect(t.rows).toHaveLength(2)
  })
  it('parses quotes and rules', () => {
    const b = parseMarkdown('> quoted\n> text\n\n---\n\nend')
    expect(b.map((x) => x.t)).toEqual(['quote', 'hr', 'p'])
  })
  it('handles empty input and CRLF', () => {
    expect(parseMarkdown('')).toEqual([])
    expect(parseMarkdown('a\r\n\r\nb').map((x) => x.t)).toEqual(['p', 'p'])
  })
  it('does not interpret HTML blocks', () => {
    const b = parseMarkdown('<div onclick="x()">hi</div>')
    expect(b).toHaveLength(1)
    expect(b[0].t).toBe('p')
    expect(b[0].t === 'p' && inlineText(b[0].children)).toBe('<div onclick="x()">hi</div>')
  })
  it('stays fast on large input', () => {
    const big = Array.from({ length: 5000 }, (_, i) => `- item ${i} with **bold** and \`code\``).join('\n')
    const t = Date.now()
    const b = parseMarkdown(big)
    expect(Date.now() - t).toBeLessThan(2000)
    expect(b[0].t === 'list' && b[0].items.length).toBe(5000)
  })
})

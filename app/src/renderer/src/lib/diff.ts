// Line diff for the side-by-side compare of two attempts.

export type DiffKind = 'same' | 'add' | 'del' | 'change'

export interface DiffRow {
  kind: DiffKind
  /** Text on the left (previous attempt). Undefined for added lines. */
  left?: string
  /** Text on the right (current attempt). Undefined for removed lines. */
  right?: string
  leftNo?: number
  rightNo?: number
}

const MAX_CELLS = 4_000_000

function splitLines(text: string): string[] {
  if (text === '') return []
  return text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
}

/** Row-aligned diff. Removed and added runs that sit together are paired as "change" rows. */
export function diffLines(before: string, after: string): DiffRow[] {
  const a = splitLines(before)
  const b = splitLines(after)

  // Trim the common head and tail so the table stays small for similar texts.
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++

  const am = a.slice(head, a.length - tail)
  const bm = b.slice(head, b.length - tail)

  const ops: ('same' | 'add' | 'del')[] = []
  if (am.length * bm.length > MAX_CELLS) {
    for (let i = 0; i < am.length; i++) ops.push('del')
    for (let i = 0; i < bm.length; i++) ops.push('add')
  } else {
    const n = am.length
    const m = bm.length
    const w = m + 1
    const table = new Uint32Array((n + 1) * w)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * w + j] = am[i] === bm[j] ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (am[i] === bm[j]) {
        ops.push('same')
        i++
        j++
      } else if (table[(i + 1) * w + j] >= table[i * w + j + 1]) {
        ops.push('del')
        i++
      } else {
        ops.push('add')
        j++
      }
    }
    while (i < n) {
      ops.push('del')
      i++
    }
    while (j < m) {
      ops.push('add')
      j++
    }
  }

  const rows: DiffRow[] = []
  let l = 1
  let r = 1
  for (let k = 0; k < head; k++) rows.push({ kind: 'same', left: a[k], right: b[k], leftNo: l++, rightNo: r++ })

  let ai = 0
  let bi = 0
  let k = 0
  while (k < ops.length) {
    if (ops[k] === 'same') {
      rows.push({ kind: 'same', left: am[ai], right: bm[bi], leftNo: l++, rightNo: r++ })
      ai++
      bi++
      k++
      continue
    }
    const dels: string[] = []
    const adds: string[] = []
    while (k < ops.length && ops[k] !== 'same') {
      if (ops[k] === 'del') dels.push(am[ai++])
      else adds.push(bm[bi++])
      k++
    }
    const paired = Math.min(dels.length, adds.length)
    for (let p = 0; p < paired; p++) rows.push({ kind: 'change', left: dels[p], right: adds[p], leftNo: l++, rightNo: r++ })
    for (let p = paired; p < dels.length; p++) rows.push({ kind: 'del', left: dels[p], leftNo: l++ })
    for (let p = paired; p < adds.length; p++) rows.push({ kind: 'add', right: adds[p], rightNo: r++ })
  }

  for (let t = a.length - tail; t < a.length; t++) {
    rows.push({ kind: 'same', left: a[t], right: b[b.length - (a.length - t)], leftNo: l++, rightNo: r++ })
  }
  return rows
}

export function diffStats(rows: DiffRow[]): { added: number; removed: number; changed: number } {
  let added = 0
  let removed = 0
  let changed = 0
  for (const r of rows) {
    if (r.kind === 'add') added++
    else if (r.kind === 'del') removed++
    else if (r.kind === 'change') changed++
  }
  return { added, removed, changed }
}

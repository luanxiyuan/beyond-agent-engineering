import { describe, expect, it } from 'vitest'
import type { AskMessage, AskThread } from '@shared/types'
import { MAX_QUOTE, isAnswering, quoteOf, redoText, suggestions, threadTitle, upsertThread } from '../../src/renderer/src/lib/ask'

const msg = (role: AskMessage['role'], text: string, status?: AskMessage['status']): AskMessage => ({ id: `${role}-${text}`, role, text, at: '2026-01-01T00:00:00Z', status })
const thread = (id: string, messages: AskMessage[], createdAt = '2026-01-01T00:00:00Z'): AskThread => ({ id, createdAt, updatedAt: createdAt, agent: 'claude', outputHash: 'h', messages })

describe('quoteOf', () => {
  it('trims, keeps the line breaks and cuts a very long passage', () => {
    expect(quoteOf('  one\r\ntwo \n')).toBe('one\ntwo')
    expect(quoteOf('x'.repeat(MAX_QUOTE + 50))).toHaveLength(MAX_QUOTE)
    expect(quoteOf('   ')).toBe('')
  })
})

describe('threadTitle and isAnswering', () => {
  it('names a conversation by its first question on one line', () => {
    expect(threadTitle(thread('a', [msg('user', 'Why\n  a   queue?')]))).toBe('Why a queue?')
    expect(threadTitle(thread('a', [msg('user', 'x'.repeat(100))]), 10)).toBe('xxxxxxxxx…')
  })
  it('is answering while the last message is streaming', () => {
    expect(isAnswering(thread('a', [msg('user', 'q'), msg('assistant', '', 'streaming')]))).toBe(true)
    expect(isAnswering(thread('a', [msg('user', 'q'), msg('assistant', 'a', 'done')]))).toBe(false)
    expect(isAnswering(undefined)).toBe(false)
  })
})

describe('upsertThread', () => {
  const q = msg('user', 'q')
  it('adds a new conversation in the order they were started', () => {
    const later = thread('b', [q], '2026-02-01T00:00:00Z')
    const earlier = thread('a', [q], '2026-01-01T00:00:00Z')
    expect(upsertThread([later], earlier).map((t) => t.id)).toEqual(['a', 'b'])
  })
  it('replaces a conversation with a newer copy of it', () => {
    const streaming = thread('a', [q, msg('assistant', 'par', 'streaming')])
    const longer = thread('a', [q, msg('assistant', 'partial', 'streaming')])
    const done = thread('a', [q, msg('assistant', 'partial answer', 'done')])
    expect(upsertThread([streaming], longer)[0]).toBe(longer)
    expect(upsertThread([longer], done)[0]).toBe(done)
  })
  it('never lets an older copy replace a newer one', () => {
    const start = thread('a', [q, msg('assistant', '', 'streaming')])
    const done = thread('a', [q, msg('assistant', 'answer', 'done')])
    const list = [done]
    expect(upsertThread(list, start)).toBe(list)
    const follow = thread('a', [q, msg('assistant', 'answer', 'done'), msg('user', 'more'), msg('assistant', '', 'streaming')])
    expect(upsertThread([follow], done)[0]).toBe(follow)
  })
})

describe('redoText and suggestions', () => {
  it('puts the question and the answer into the feedback', () => {
    expect(redoText('Why  a\nqueue?', ' Because. ')).toBe('About "Why a queue?": Because.')
  })
  it('suggests different questions with and without a selected passage', () => {
    expect(suggestions(true)).not.toEqual(suggestions(false))
    expect(suggestions(true).length).toBeGreaterThan(0)
  })
})

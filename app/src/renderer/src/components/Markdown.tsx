import { memo, useMemo, type ReactNode } from 'react'
import { parseMarkdown, type Block, type Inline } from '../lib/markdown'

function renderInline(nodes: Inline[]): ReactNode {
  return nodes.map((n, i) => {
    switch (n.t) {
      case 'text':
        return n.text
      case 'code':
        return <code key={i}>{n.text}</code>
      case 'strong':
        return <strong key={i}>{renderInline(n.children)}</strong>
      case 'em':
        return <em key={i}>{renderInline(n.children)}</em>
      case 'del':
        return <del key={i}>{renderInline(n.children)}</del>
      case 'br':
        return <br key={i} />
      case 'link':
        return (
          <a key={i} href={n.href} target="_blank" rel="noopener noreferrer">
            {renderInline(n.children)}
          </a>
        )
    }
  })
}

function renderBlocks(blocks: Block[]): ReactNode {
  return blocks.map((b, i) => {
    switch (b.t) {
      case 'heading': {
        const Tag = `h${Math.min(6, b.level + 1)}` as 'h2'
        return <Tag key={i}>{renderInline(b.children)}</Tag>
      }
      case 'p':
        return <p key={i}>{renderInline(b.children)}</p>
      case 'hr':
        return <hr key={i} />
      case 'code':
        return (
          <pre key={i} className="code-block" tabIndex={0} aria-label={b.lang ? `${b.lang} code` : 'code'}>
            <code>{b.text}</code>
          </pre>
        )
      case 'quote':
        return <blockquote key={i}>{renderBlocks(b.children)}</blockquote>
      case 'list': {
        const items = b.items.map((it, j) => (
          <li key={j} className={it.checked === undefined ? undefined : 'task-item'}>
            {it.checked !== undefined && (
              <span className="task-box" role="img" aria-label={it.checked ? 'Done' : 'Not done'}>
                {it.checked ? '☑' : '☐'}
              </span>
            )}
            {renderBlocks(it.children)}
          </li>
        ))
        return b.ordered ? (
          <ol key={i} start={b.start}>
            {items}
          </ol>
        ) : (
          <ul key={i}>{items}</ul>
        )
      }
      case 'table':
        return (
          <div key={i} className="table-wrap">
            <table>
              <thead>
                <tr>
                  {b.header.map((h, c) => (
                    <th key={c} style={{ textAlign: b.align[c] ?? undefined }}>
                      {renderInline(h)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, ri) => (
                  <tr key={ri}>
                    {r.map((cell, c) => (
                      <td key={c} style={{ textAlign: b.align[c] ?? undefined }}>
                        {renderInline(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
    }
  })
}

/** Renders Markdown as React elements. Raw HTML in the input is shown as text, never interpreted. */
export const Markdown = memo(function Markdown({ source }: { source: string }) {
  const blocks = useMemo(() => parseMarkdown(source), [source])
  if (!blocks.length) return <p className="muted">This file is empty.</p>
  return <div className="markdown">{renderBlocks(blocks)}</div>
})

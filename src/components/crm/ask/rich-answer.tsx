'use client'

import Link from 'next/link'
import { ArrowRight, Reply } from 'lucide-react'
import { cn } from '@/lib/utils'



/** Where each order code mentioned in an answer leads. */
export type AnswerLinks = Record<string, { href: string; reply: boolean }>

const DEAL = /\bACC-[A-Z0-9]{4,10}\b/g
const BULLET = /^\s*(?:[-•*]|\d+[.)])\s+/

/** Deal numbers inside a sentence become links. */
function Inline({ text, links }: { text: string; links: AnswerLinks }) {
  const parts: React.ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(DEAL)) {
    const link = links[m[0]]
    if (!link) continue
    parts.push(text.slice(last, m.index))
    parts.push(
      <Link key={m.index} href={link.href} className="font-medium text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary">
        {m[0]}
      </Link>,
    )
    last = m.index! + m[0].length
  }
  parts.push(text.slice(last))
  return <>{parts}</>
}

/**
 * An assistant answer with its list lines turned into clickable rows: a row
 * that names a deal opens the reply box for that customer (or the deal), so
 * "who is waiting for a reply" leads straight to replying.
 */
export function RichAnswer({ text, links = {}, centered = false }: { text: string; links?: AnswerLinks; centered?: boolean }) {
  // Group consecutive bullet lines into one list; everything else is a paragraph.
  const blocks: ({ kind: 'p'; text: string } | { kind: 'list'; items: string[] })[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd()
    if (BULLET.test(line)) {
      const item = line.replace(BULLET, '')
      const prev = blocks[blocks.length - 1]
      if (prev?.kind === 'list') prev.items.push(item)
      else blocks.push({ kind: 'list', items: [item] })
    } else if (line.trim()) {
      const prev = blocks[blocks.length - 1]
      if (prev?.kind === 'p') prev.text += `\n${line}`
      else blocks.push({ kind: 'p', text: line })
    }
  }

  return (
    <div className="space-y-3">
      {blocks.map((b, i) =>
        b.kind === 'p' ? (
          <p key={i} className="whitespace-pre-wrap">
            <Inline text={b.text} links={links} />
          </p>
        ) : (
          <ul key={i} className={cn('overflow-hidden rounded-xl border bg-background/60 text-left', centered && 'mx-auto max-w-xl')}>
            {b.items.map((item, j) => {
              const deal = item.match(DEAL)?.[0]
              const link = deal ? links[deal] : undefined
              const row = 'flex items-center gap-3 border-b border-border/50 px-3.5 py-2.5 text-sm last:border-0'
              return (
                <li key={j}>
                  {link ? (
                    <Link href={link.href} className={cn(row, 'group transition-colors hover:bg-primary/5')}>
                      <span className="min-w-0 flex-1">{item}</span>
                      <span className="flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary opacity-80 transition-opacity group-hover:opacity-100">
                        {link.reply ? <Reply className="size-3" /> : <ArrowRight className="size-3" />}
                        {link.reply ? 'Reply' : 'Open order'}
                      </span>
                    </Link>
                  ) : (
                    <div className={row}>
                      <Inline text={item} links={links} />
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        ),
      )}
    </div>
  )
}

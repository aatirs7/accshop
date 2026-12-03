'use client'

import { RichAnswer, type AnswerLinks } from './rich-answer'
import { useEffect, useRef, useState, useTransition } from 'react'
import { ArrowUp, Bot, RotateCcw, X, Sparkles } from 'lucide-react'
import { askTheCrm } from '@/actions/admin/ask'
import { cn } from '@/lib/utils'

/** Fills {name} placeholders (the CRM is English-only). */
const tr = (s: string, v?: Record<string, string | number>) => (v ? s.replace(/{(w+)}/g, (_, k) => String(v[k] ?? '')) : s)


interface Turn {
  q: string
  a: string
  ok: boolean
  lookups: string[]
  links?: AnswerLinks
}

const STORE = 'crm_assistant_chat_v1'
const STARTERS = [
  'What needs my attention today?',
  'How much profit this month?',
  'Which orders are paid but not delivered?',
  'Who are my top affiliates?',
  'How do I confirm a payment?',
]

/**
 * The CRM assistant: a small chat button on every staff page. Answers come
 * from the CRM's own data through fixed read-only lookups (lib/ops/ask.ts).
 * The conversation is kept for this browser tab, so it survives page changes.
 */
export function AssistantWidget({ aiOn }: { aiOn: boolean }) {
  const [open, setOpen] = useState(false)
  const [turns, setTurns] = useState<Turn[]>([])
  const [q, setQ] = useState('')
  const [asking, setAsking] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(STORE)
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (saved) setTurns(JSON.parse(saved) as Turn[])
    } catch {
      /* ignore a damaged saved chat */
    }
  }, [])
  useEffect(() => {
    try {
      sessionStorage.setItem(STORE, JSON.stringify(turns.slice(-20)))
    } catch {
      /* storage full or blocked */
    }
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [turns, asking])
  useEffect(() => {
    if (open) inputRef.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])


  const send = (text: string) => {
    const question = text.trim()
    if (!question || pending) return
    setQ('')
    setAsking(question)
    start(async () => {
      try {
        const r = await askTheCrm(question, turns.slice(-6).map((t) => ({ q: t.q, a: t.a })))
        setTurns((t) => [...t, { q: question, a: r.answer, ok: r.ok, lookups: r.lookups, links: r.links }])
      } catch {
        setTurns((t) => [...t, { q: question, a: tr('Something went wrong. Try again.'), ok: false, lookups: [] }])
      } finally {
        setAsking(null)
      }
    })
  }

  return (
    <>
      <div className="fixed bottom-10 right-8 z-50 flex items-center gap-3">
        {!open && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="hidden rounded-full border bg-popover px-4 py-2 text-sm font-semibold shadow-lg transition hover:-translate-y-0.5 sm:block"
          >
            {tr('Ask AI')}
          </button>
        )}
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label={open ? tr('Close the assistant') : tr('Ask the CRM assistant')}
          className={cn(
            'relative grid size-16 place-items-center rounded-full bg-gradient-to-br from-primary to-primary/75 text-primary-foreground shadow-xl shadow-primary/40 ring-4 ring-background transition hover:scale-105 active:scale-95',
            open && 'rotate-90',
          )}
        >
          {!open && <span className="absolute inset-0 animate-ping rounded-full bg-primary/30 [animation-duration:2.5s]" aria-hidden />}
          {open ? <X className="relative size-6" /> : <Bot className="relative size-7" />}
        </button>
      </div>

      {open && (
        <div
          role="dialog"
          aria-label={tr('CRM assistant')}
          className="fixed bottom-30 right-8 z-50 flex h-[min(38rem,calc(100dvh-10rem))] w-[min(26rem,calc(100vw-4rem))] flex-col overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-2xl animate-in fade-in-0 slide-in-from-bottom-3"
        >
          <div className="flex items-center gap-3 border-b bg-gradient-to-r from-primary/10 to-transparent px-4 py-3">
            <span className="grid size-9 place-items-center rounded-full bg-primary text-primary-foreground">
              <Bot className="size-4.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold">{tr('CRM assistant')}</div>
              <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">{tr('answers from your live data')}</div>
            </div>
            {turns.length > 0 && (
              <button
                type="button"
                onClick={() => setTurns([])}
                aria-label={tr('Start a new chat')}
                title={tr('New chat')}
                className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <RotateCcw className="size-4" />
              </button>
            )}
          </div>

          <div ref={listRef} className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
            {!aiOn ? (
              <p className="pt-8 text-center text-sm text-muted-foreground">
                {tr('Ask AI is not set up yet.')}
              </p>
            ) : turns.length === 0 && !asking ? (
              <div className="flex h-full flex-col items-center justify-center gap-5 text-center">
                <span className="grid size-14 place-items-center rounded-2xl bg-primary/10 text-primary">
                  <Sparkles className="size-7" />
                </span>
                <div className="space-y-1.5">
                  <div className="font-heading text-xl font-semibold">{tr('Ask me anything')}</div>
                  <p className="mx-auto max-w-[19rem] text-sm text-muted-foreground">
                    {tr('Orders, customers, affiliates, partners, stock or daily ops. I only answer from what is in the CRM.')}
                  </p>
                </div>
                <div className="flex flex-wrap justify-center gap-2">
                  {STARTERS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => send(tr(s))}
                      className="rounded-full border bg-card px-3.5 py-1.5 text-sm transition hover:border-primary/40 hover:bg-primary/5 hover:text-primary"
                    >
                      {tr(s)}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                {turns.map((t, i) => (
                  <div key={i} className="space-y-2">
                    <Bubble side="me">{t.q}</Bubble>
                    <Bubble side="bot" error={!t.ok}>
                      {t.ok ? <RichAnswer text={t.a} links={t.links} /> : t.a}
                      {t.lookups.length > 0 && (
                        <span className="mt-2 block font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                          {tr('from')} {[...new Set(t.lookups)].join(' · ')}
                        </span>
                      )}
                    </Bubble>
                  </div>
                ))}
                {asking && (
                  <div className="space-y-2">
                    <Bubble side="me">{asking}</Bubble>
                    <Bubble side="bot">
                      <span className="inline-flex gap-1" aria-label={tr('Thinking')}>
                        <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.3s]" />
                        <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.15s]" />
                        <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground" />
                      </span>
                    </Bubble>
                  </div>
                )}
              </>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault()
              send(q)
            }}
            className="flex items-end gap-2 border-t p-3"
          >
            <textarea
              ref={inputRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  send(q)
                }
              }}
              rows={1}
              maxLength={500}
              disabled={!aiOn}
              placeholder={aiOn ? tr('Ask a question…') : tr('Not set up yet')}
              aria-label={tr('Your question')}
              className="max-h-28 min-h-11 flex-1 resize-none rounded-2xl border bg-background px-4 py-3 text-sm outline-none transition focus:border-primary/50 focus:ring-2 focus:ring-primary/15"
            />
            <button
              type="submit"
              disabled={!aiOn || pending || q.trim().length < 2}
              aria-label={tr('Send')}
              className="grid size-11 shrink-0 place-items-center rounded-2xl bg-primary text-primary-foreground transition hover:bg-primary/90 disabled:opacity-40"
            >
              <ArrowUp className="size-4" />
            </button>
          </form>
        </div>
      )}
    </>
  )
}

function Bubble({ side, error, children }: { side: 'me' | 'bot'; error?: boolean; children: React.ReactNode }) {
  return (
    <div className={cn('flex', side === 'me' ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed',
          side === 'me' ? 'rounded-br-md bg-primary text-primary-foreground' : 'rounded-bl-md bg-muted',
          error && 'text-red-600 dark:text-red-400',
        )}
      >
        {children}
      </div>
    </div>
  )
}

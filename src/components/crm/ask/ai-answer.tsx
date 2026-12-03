'use client'

import { useEffect, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { askTheCrm } from '@/actions/admin/ask'
import { cn } from '@/lib/utils'
import { RichAnswer, type AnswerLinks } from './rich-answer'

/** Fills {name} placeholders (the CRM is English-only). */
const t = (s: string, v?: Record<string, string | number>) => (v ? s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? '')) : s)


type State = { status: 'loading' } | { status: 'done'; ok: boolean; answer: string; lookups: string[]; links?: AnswerLinks }

/** The AI's answer to a question, worked out from the CRM's own data. */
export function AiAnswer({ question }: { question: string }) {
  const [state, setState] = useState<State>({ status: 'loading' })

  useEffect(() => {
    let live = true
    askTheCrm(question)
      .then((r) => live && setState({ status: 'done', ok: r.ok, answer: r.answer, lookups: r.lookups, links: r.links }))
      .catch(() => live && setState({ status: 'done', ok: false, answer: t('Something went wrong. Try again.'), lookups: [] }))
    return () => {
      live = false
    }
  }, [question])

  const loading = state.status === 'loading'
  return (
    <div className={cn('relative mx-auto w-full overflow-hidden rounded-2xl border bg-card px-6 py-7 text-center shadow-sm transition-colors', loading ? 'border-primary/40' : 'border-primary/25')}>
      <div className={cn('pointer-events-none absolute left-1/2 top-0 size-64 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/15 blur-3xl', loading && 'animate-pulse')} aria-hidden />
      <div className="relative mb-4 flex flex-col items-center gap-2">
        <span className="relative grid size-10 place-items-center rounded-full bg-primary/10 text-primary">
          {loading && <span className="absolute inset-0 animate-ping rounded-full bg-primary/25" aria-hidden />}
          <Sparkles className={cn('relative size-5', loading && 'animate-pulse')} />
        </span>
        <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-primary">{t('answer from your crm')}</span>
      </div>
      {state.status === 'loading' ? (
        <div className="relative flex flex-col items-center gap-2.5" aria-busy>
          <div className="h-3.5 w-3/4 animate-pulse rounded-full bg-primary/10" />
          <div className="h-3.5 w-1/2 animate-pulse rounded-full bg-primary/10 [animation-delay:150ms]" />
          <div className="h-3.5 w-2/3 animate-pulse rounded-full bg-primary/10 [animation-delay:300ms]" />
          <p className="flex items-center gap-1.5 pt-2 text-sm text-muted-foreground">
            {t('Looking through orders, customers and affiliates…').replace(/…$/, '')}
            <span className="flex gap-0.5" aria-hidden>
              <span className="size-1 animate-bounce rounded-full bg-primary" />
              <span className="size-1 animate-bounce rounded-full bg-primary [animation-delay:150ms]" />
              <span className="size-1 animate-bounce rounded-full bg-primary [animation-delay:300ms]" />
            </span>
          </p>
        </div>
      ) : (
        <div className="relative animate-in fade-in slide-in-from-bottom-1 duration-500">
          {state.ok ? (
            <div className="mx-auto max-w-2xl text-[16px] leading-relaxed">
              <RichAnswer text={state.answer} links={state.links} centered />
            </div>
          ) : (
            <div className="text-sm text-red-600 dark:text-red-400">{state.answer}</div>
          )}
          {state.lookups.length > 0 && (
            <div className="mt-5 flex flex-wrap justify-center gap-1.5">
              {[...new Set(state.lookups)].map((l) => (
                <span key={l} className="rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
                  {l}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

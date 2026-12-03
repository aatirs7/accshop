'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Sparkles, ArrowRight, Languages, LayoutGrid, Search, MessageCircle, Radar } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'

const t = (s: string, v?: Record<string, string | number>) => (v ? s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? '')) : s)


// Bump this key when there is a new tour so it auto-shows again.
const SEEN_KEY = 'accshop_crm_whatsnew_v1'

type Step = {
  icon: React.ComponentType<{ className?: string }>
  title: string
  body: string
  href?: string
  cta?: string
  /** Only shown when that AI feature is switched on for this user. */
  ai?: 'chat'
}

const STEPS: Step[] = [
  {
    icon: Sparkles,
    title: 'Your admin got a new look',
    body: 'A cleaner menu across the top, centred pages, and a light or dark theme. Everything you had is still here. Here is a quick tour.',
  },
  {
    icon: MessageCircle,
    title: 'Ask AI, on every page',
    body: 'Press Ask AI in the bottom corner and ask in plain words. For example: how much profit this month, which orders are not delivered yet, who are my top affiliates. Answers come from your real data.',
    ai: 'chat',
  },
  {
    icon: Search,
    title: 'Ask, in the middle of the menu',
    body: 'Type a question, or an order code, email or name. Order codes in an answer are clickable and open the order.',
    href: '/admin/ask',
    cta: 'Open Ask',
  },
  {
    icon: LayoutGrid,
    title: 'A simpler menu',
    body: 'Overview, Operations, Daily Ops, Orders and Customers sit on the left. Partners and More open small menus with a one-line note on each page.',
  },
  {
    icon: Radar,
    title: 'Operations',
    body: 'One page for the day: payments to confirm, paid orders not delivered, warranty claims, affiliate commissions, open Daily Ops tasks and new applications. Tap any row to deal with it.',
    href: '/admin/operations',
    cta: 'Open Operations',
  },
  {
    icon: Languages,
    title: 'Light or dark',
    body: 'Use the moon or sun at the top right to switch. Your choice is remembered on this device.',
  },
]

export function WhatsNew({ aiOn = false }: { aiOn?: boolean }) {
  const role = 'admin'
  const steps = STEPS.filter((s) => !s.ai || aiOn)
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const [i, setI] = useState(0)
  const [dontShow, setDontShow] = useState(true)

  // Auto-open for admins outside the login screen, unless it has been
  // permanently dismissed (localStorage) or already seen this session.
  useEffect(() => {
    if ((role !== 'admin' && role !== 'owner') || pathname === '/admin/login') return
    try {
      if (!localStorage.getItem(SEEN_KEY) && !sessionStorage.getItem(SEEN_KEY)) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setOpen(true)
      }
    } catch {
      /* storage unavailable */
    }
  }, [role, pathname])

  // Let the nav button reopen the tour from the start.
  useEffect(() => {
    function reopen() {
      setI(0)
      setOpen(true)
    }
    window.addEventListener('open-whatsnew', reopen)
    return () => window.removeEventListener('open-whatsnew', reopen)
  }, [])

  function close() {
    setOpen(false)
    try {
      // "Don't show again" persists forever; otherwise just skip the rest of
      // this browser session so it can resurface on a later visit.
      if (dontShow) localStorage.setItem(SEEN_KEY, '1')
      else sessionStorage.setItem(SEEN_KEY, '1')
    } catch {
      /* ignore */
    }
  }

  if (role !== 'admin' && role !== 'owner') return null

  const step = steps[Math.min(i, steps.length - 1)]
  const Icon = step.icon
  const last = i === steps.length - 1

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      <DialogContent className="w-[92vw] max-w-[720px] sm:max-w-[720px]">
        <div className="flex min-h-[360px] flex-col items-center justify-center gap-6 px-4 py-8 text-center sm:px-10 sm:py-12">
          <span className="grid size-20 place-items-center rounded-2xl bg-primary/10 text-primary">
            <Icon className="size-10" />
          </span>
          <div className="space-y-4">
            <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted-foreground">
              {t("what's new · {step} of {total}", { step: i + 1, total: steps.length })}
            </p>
            <h2 className="font-heading text-3xl font-semibold tracking-tight sm:text-4xl">
              {t(step.title)}
            </h2>
            <p className="mx-auto max-w-xl text-base leading-relaxed text-muted-foreground sm:text-lg">
              {t(step.body)}
            </p>
          </div>

          {step.href && (
            <Link
              href={step.href}
              onClick={close}
              className="inline-flex items-center gap-2 text-base font-medium text-primary hover:underline"
            >
              {t(step.cta ?? 'Open page')}
              <ArrowRight className="size-4" />
            </Link>
          )}

          {/* progress dots */}
          <div className="flex items-center gap-2 pt-1">
            {steps.map((_, d) => (
              <button
                key={d}
                aria-label={t('Step {n}', { n: d + 1 })}
                onClick={() => setI(d)}
                className={cn(
                  'size-2 rounded-full transition-colors',
                  d === i ? 'bg-primary' : 'bg-muted-foreground/30 hover:bg-muted-foreground/60'
                )}
              />
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-border/60 px-4 pt-4 sm:px-10">
          <label className="flex cursor-pointer items-center justify-center gap-2 text-sm text-muted-foreground select-none">
            <input
              type="checkbox"
              checked={dontShow}
              onChange={(e) => setDontShow(e.target.checked)}
              className="size-4 accent-[var(--primary)]"
            />
            {t("Don't show me this again")}
          </label>
          <div className="flex items-center justify-between gap-3">
            <Button variant="ghost" onClick={close}>
              {t('Skip')}
            </Button>
            <div className="flex items-center gap-2">
              {i > 0 && (
                <Button variant="outline" onClick={() => setI((v) => v - 1)}>
                  {t('Back')}
                </Button>
              )}
              {last ? (
                <Button onClick={close}>{t('Done')}</Button>
              ) : (
                <Button onClick={() => setI((v) => v + 1)}>{t('Next')}</Button>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

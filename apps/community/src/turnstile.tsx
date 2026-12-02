import { useEffect, useRef, useState } from 'react'
import { useApp } from './context'

let clientPromise: Promise<NonNullable<Window['turnstile']>> | undefined
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  clientPromise ??= new Promise<NonNullable<Window['turnstile']>>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.async = true
    const failed = () => {
      script.remove()
      reject(new Error('Turnstile could not load'))
    }
    const timeout = window.setTimeout(failed, 15_000)
    script.addEventListener('load', () => {
      window.clearTimeout(timeout)
      if (window.turnstile) resolve(window.turnstile)
      else failed()
    }, { once: true })
    script.addEventListener('error', () => { window.clearTimeout(timeout); failed() }, { once: true })
    document.head.appendChild(script)
  }).catch((error: unknown) => { clientPromise = undefined; throw error })
  return clientPromise
}

export function useChallenge() {
  const { caps } = useApp()
  const [token, setToken] = useState<string>()
  const [cycle, setCycle] = useState(0)
  const siteKey = caps?.turnstile ?? undefined
  return {
    siteKey, token, cycle, onToken: setToken,
    ready: !siteKey || Boolean(token),
    reset: () => { setToken(undefined); setCycle((value) => value + 1) },
  }
}

export function Turnstile({ action, siteKey, cycle, onToken }: {
  action: string; siteKey?: string; cycle: number; onToken: (token?: string) => void
}) {
  const { t, theme, lang: locale } = useApp()
  const container = useRef<HTMLDivElement>(null)
  const widget = useRef<string | undefined>(undefined)
  const previousCycle = useRef(cycle)
  const [failure, setFailure] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (!siteKey) return
    let active = true
    let client: Window['turnstile']
    onToken(undefined)
    setFailure(false)
    void loadTurnstile().then((instance) => {
      client = instance
      instance.ready(() => {
        if (!active || !container.current) return
        widget.current = instance.render(container.current, {
          sitekey: siteKey, action, theme: theme === 'system' ? 'auto' : theme, language: locale === 'zh' ? 'zh-CN' : 'en',
          size: window.matchMedia('(max-width: 420px)').matches ? 'compact' : 'normal', 'response-field': false,
          callback: (token) => { if (active) { setFailure(false); onToken(token) } },
          'expired-callback': () => { if (active) onToken(undefined) },
          'error-callback': () => {
            if (active) { onToken(undefined); setFailure(true) }
            return true
          },
          'timeout-callback': () => { if (active) { onToken(undefined); setFailure(true) } },
        })
      })
    }).catch(() => { if (active) setFailure(true) })
    return () => {
      active = false
      if (widget.current) client?.remove(widget.current)
      widget.current = undefined
    }
  }, [action, locale, onToken, retry, siteKey, theme])

  useEffect(() => {
    if (previousCycle.current !== cycle) {
      previousCycle.current = cycle
      if (widget.current) window.turnstile?.reset(widget.current)
    }
  }, [cycle])

  if (!siteKey) return null
  return <div className="form-stack">
    <div className="widget" ref={container} aria-label={t('人机验证', 'Bot protection')} />
    {failure && <div className="notice error" role="alert">{t('人机验证未能完成。', 'The verification widget could not complete.')}{' '}
      <button className="text-button" type="button" onClick={() => setRetry((value) => value + 1)}>{t('重试验证', 'Retry verification')}</button>
    </div>}
  </div>
}

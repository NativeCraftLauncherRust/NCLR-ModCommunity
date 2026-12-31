import { execFile } from 'node:child_process'
import { config } from './config.ts'

export type MailEvent = 'verification' | 'notification' | 'review'

/**
 * Pass one event to the small SMTP renderer. It owns the branded HTML/text
 * templates and reads the NetEase credentials from a protected server file,
 * so secrets never enter this process, SQLite, logs, or the source tree.
 */
export async function sendTemplatedMail(to: string, event: MailEvent, data: Record<string, unknown>): Promise<void> {
  const mailer = config.mailer
  if (!mailer) throw new Error('mail_unavailable')
  await new Promise<void>((resolve, reject) => {
    const child = execFile(mailer.command, [], {
      timeout: 45_000,
      maxBuffer: 1024 * 1024,
      env: { PATH: process.env.PATH, HOME: process.env.HOME ?? '/tmp' },
    }, error => {
      if (!error) return resolve()
      const detail = String((error as { stderr?: string }).stderr ?? error.message).trim().replace(/\s+/g, ' ')
      reject(new Error('mail_delivery_failed: '+detail.slice(-700)))
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(JSON.stringify({ to, event, data, from: mailer.from }), 'utf8')
  })
}

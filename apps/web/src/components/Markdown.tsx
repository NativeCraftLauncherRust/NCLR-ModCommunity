import ReactMarkdown from 'react-markdown'
import { safeLink } from '../lib/api'

export function Markdown({ children }: { children: string }) {
  return <div className="markdown"><ReactMarkdown
    skipHtml
    disallowedElements={['img']}
    urlTransform={(value) => value.startsWith('#') ? value : safeLink(value) ?? ''}
    components={{
      a: ({ href, children: label }) => href
        ? <a href={href} rel={href.startsWith('https:') ? 'noopener noreferrer' : undefined} target={href.startsWith('https:') ? '_blank' : undefined}>{label}</a>
        : <span>{label}</span>,
    }}
  >{children}</ReactMarkdown></div>
}

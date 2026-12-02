import Markdown from 'react-markdown'

export default function Rich({text}:{text:string}) {
  return <div className="markdown"><Markdown disallowedElements={['img']} components={{a:({href,children})=>href&&/^(https?:\/\/|\/mods\/)/.test(href)?
    <a href={href} rel="noopener noreferrer ugc">{children}</a>:<span>{children}</span>}}>{text}</Markdown></div>
}

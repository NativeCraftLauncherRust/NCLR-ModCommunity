import { useState,type FormEvent } from 'react'
import { Link,useNavigate,useSearchParams } from 'react-router-dom'
import { api,bytes,type Session,type User } from './api'
import { useApp } from './context'
import { DateText,Head,Pending,SubmitState,useAction,useData } from './ui'
import { Turnstile,useChallenge } from './turnstile'
import { compressAvatar } from './image'

// eslint-disable-next-line no-control-regex -- Reject control characters before using this value.
const safeReturn=(value:string|null)=>value&&/^\/mods\/(?![/\\])[^\x00-\x20\\]*$/.test(value)?value.slice(5):'/'
function Codes({codes}:{codes:string[]}) {
  const {t}=useApp()
  return <section className="panel recovery" role="status"><h2>{t('保存恢复码','Save your recovery codes')}</h2>
    <p>{t('每个恢复码可使用一次。这些代码只显示一次，请保存在密码管理器中。','Each recovery code works once. Store these codes in your password manager. They are shown once.')}</p>
    <pre>{codes.join('\n')}</pre></section>
}
export function Account({mode}:{mode:'login'|'register'|'recover'}) {
  const {t,caps,setSession}=useApp(),[params]=useSearchParams(),nav=useNavigate()
  const [codes,setCodes]=useState<string[]>([]), action=useAction(), challenge=useChallenge()
  const back=safeReturn(params.get('return'))
  const [modeTitle,button]=mode==='login'?[t('登录','Sign in'),t('登录','Sign in')]:mode==='register'?[t('创建社区账户','Create a community account'),t('注册','Register')]:[t('恢复账户','Recover account'),t('重设密码','Reset password')]
  const submit=(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault()
    const data=new FormData(e.currentTarget)
    void action.call(async()=>{
      const value=await api<Session>('/api/auth/'+mode,{method:'POST',data:{username:data.get('username'),password:data.get('password'),code:data.get('code')??undefined,captcha:challenge.token}})
      if(mode==='recover'){nav('/login',{replace:true});return}
      setSession(value)
      if(value.recoveryCodes?.length)setCodes(value.recoveryCodes)
      else nav(back,{replace:true})
    }).then(x=>{if(x===undefined&&mode==='register')challenge.reset()})
  }
  const extra=params.get('return')?'?return='+encodeURIComponent(params.get('return')??''):''
  return <div className="account-page"><Head title={modeTitle}/>
    {codes.length?<><Codes codes={codes}/><button className="primary" onClick={()=>nav(back,{replace:true})}>{t('我已保存恢复码','I saved my recovery codes')}</button></>:
    <form className="panel stack" onSubmit={submit}><label>{t('用户名','Username')}<input name="username" autoComplete="username" required minLength={3} maxLength={32}/></label>
      {mode==='recover'&&<label>{t('一次性恢复码','Single-use recovery code')}<input name="code" required minLength={24} maxLength={24} autoComplete="off"/></label>}
      <label>{mode==='recover'?t('新密码','New password'):t('密码','Password')}<input type="password" name="password"
        autoComplete={mode==='login'?'current-password':'new-password'} required minLength={mode==='login'?1:8} maxLength={256}/></label>
      {mode==='register'&&<><p className="dim">{t('密码至少 8 位。用户名可使用英文字母、数字、下划线与连字符。','Use at least 8 password characters. Usernames use English letters, numbers, underscores and hyphens.')}</p>
        <p className="dim"><Link to="/terms">{t('服务条款','Terms')}</Link> · <Link to="/privacy">{t('隐私政策','Privacy')}</Link></p>
        <Turnstile action="register" siteKey={challenge.siteKey} cycle={challenge.cycle} onToken={challenge.onToken}/>
        {caps?.features.registration===false&&<p className="notice">{t('当前暂停注册。','Registration is currently closed.')}</p>}</>}
      <SubmitState action={action}/><button className="primary" disabled={action.busy||(mode==='register'&&(caps?.features.registration===false||!challenge.ready))}>{button}</button>
      {mode==='login'&&caps?.oauth&&<a className="button" href={'/api/auth/github/start?return='+encodeURIComponent('/mods'+back)}>{t('通过 GitHub 登录','Continue with GitHub')}</a>}
    </form>}
    <nav className="stack account-nav">
      {mode!=='login'&&<Link to={'/login'+extra}>{t('已有账户，前往登录','Sign in to your account')}</Link>}
      {mode==='login'&&<><Link to={'/register'+extra}>{t('创建账户','Create an account')}</Link><Link to="/recover">{t('使用恢复码重置密码','Reset password with a recovery code')}</Link></>}
    </nav></div>
}
type Device={id:string;kind:string;label:string;createdAt:string;expires:number}
const prefKeys=[['review_result','审核结果','Review results'],['published','发布成功','Publication'],['version_update','版本更新','Version updates'],
  ['comment_reply','评论回复','Comment replies'],['new_follower','新关注者','New followers'],['feedback_result','反馈结果','Feedback results'],
  ['feedback_received','新反馈','New feedback'],['version_revoked','版本撤销','Revocations']] as const
export function SettingsPage() {
  const {t,session,caps,refresh,setSession}=useApp(),nav=useNavigate()
  const request=useData<{items:Device[]}>('/api/auth/sessions')
  const profileAction=useAction(),security=useAction(),emailAction=useAction(),deviceAction=useAction(),closure=useAction()
  const [codes,setCodes]=useState<string[]>([])
  const user=session?.user as User
  const [avatar,setAvatar]=useState(user.avatar)
  const [photo,setPhoto]=useState<File>()
  const [photoError,setPhotoError]=useState<string>()
  const profile=(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault()
    const data=new FormData(e.currentTarget)
    void profileAction.call(async()=>{
      const hash=photo?(await api<{hash:string}>('/media/avatar',{method:'POST',raw:photo})).hash:avatar
      await api('/api/auth/profile',{method:'PATCH',data:{displayName:data.get('displayName'),bio:data.get('bio'),private:data.has('private'),avatar:hash,
        preferences:Object.fromEntries(prefKeys.map(([key])=>[key,data.has(key)]))}})
      setAvatar(hash);setPhoto(undefined);await refresh()
    })
  }
  const chooseAvatar=async(input:HTMLInputElement)=>{
    const file=input.files?.[0]
    setPhotoError(undefined)
    if(!file)return setPhoto(undefined)
    try {setPhoto(await compressAvatar(file))}
    catch(error){input.value='';setPhoto(undefined);setPhotoError(t('无法压缩这张图片。'+(error instanceof Error&&error.message?' '+error.message:''),
      'This image could not be compressed.'+(error instanceof Error&&error.message?' '+error.message:'')))}
  }
  const form=(e:FormEvent<HTMLFormElement>,action:ReturnType<typeof useAction>,path:string,method:string,after?:(value:{recoveryCodes?:string[]})=>void)=>{
    e.preventDefault();const node=e.currentTarget;const data=Object.fromEntries(new FormData(node))
    void action.call(async()=>{const value=await api<{recoveryCodes?:string[]}>('/api/auth/'+path,{method,data});node.reset();after?.(value)})
  }
  return <><Head title={t('账户设置','Account settings')} description={'@'+user.username}/>
    <div className="settings-grid">
      <section className="panel"><h2>{t('个人资料','Profile')}</h2><form className="stack" onSubmit={profile}>
        <label>{t('显示名称','Display name')}<input name="displayName" defaultValue={user.displayName} required maxLength={80}/></label>
        <label>{t('个人介绍','Bio')}<textarea name="bio" maxLength={1000} defaultValue={user.bio}/></label>
        <label>{t('头像','Avatar')}<input name="avatar" type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>void chooseAvatar(e.currentTarget)}/></label>
        <p className="dim" role={photoError?'alert':undefined}>{photoError??(photo?t('已压缩到 '+bytes(photo.size),'Compressed to '+bytes(photo.size)):
          t('PNG、JPEG 或 WebP，上传前自动压缩，最大 150 KiB。','PNG, JPEG or WebP. Compressed before upload, maximum 150 KiB.'))}</p>
        {(photo||avatar)&&<button type="button" onClick={()=>{setAvatar(null);setPhoto(undefined);setPhotoError(undefined)}}>{t('移除头像','Remove avatar')}</button>}
        <label className="check"><input type="checkbox" name="private" defaultChecked={!!user.private}/>{t('隐藏个人主页的资料与活动','Hide profile details and activity')}</label>
        <details><summary>{t('通知偏好','Notification preferences')}</summary>
          {prefKeys.map(([key,zh,en])=><label key={key} className="check"><input type="checkbox" name={key} defaultChecked={user.preferences[key]!==false}/>{t(zh,en)}</label>)}</details>
        <SubmitState action={profileAction}/><button className="primary" disabled={profileAction.busy}>{t('保存资料','Save profile')}</button>
      </form></section>
      <section className="panel"><h2>{t('登录安全','Sign-in security')}</h2>
        <form className="stack" onSubmit={e=>form(e,security,'password','PATCH',()=>{request.reload();void refresh()})}>
          {user.passwordConfigured ? <label>{t('当前密码','Current password')}<input name="current" type="password" autoComplete="current-password" required/></label> :
            <p>{t('首次设置密码需要在 GitHub 登录后五分钟内完成。','Set your first password within five minutes of signing in with GitHub.')}</p>}
          <label>{t('新密码','New password')}<input name="password" type="password" autoComplete="new-password" minLength={8} maxLength={256} required/></label>
          <button disabled={security.busy}>{t('修改密码','Change password')}</button></form>
        <form className="stack separated" onSubmit={e=>form(e,security,'recovery-codes','POST',x=>setCodes(x.recoveryCodes??[]))}>
          <label>{t('输入密码以生成新的恢复码','Enter your password to regenerate recovery codes')}<input type="password" name="password" autoComplete="current-password" required/></label>
          <button disabled={security.busy}>{t('生成恢复码','Regenerate recovery codes')}</button></form>
        <SubmitState action={security}/>{codes.length>0&&<Codes codes={codes}/>}
        <div className="separated stack"><h3>GitHub</h3>{user.githubBound?<p>{t('已绑定 GitHub 账户。','A GitHub account is linked.')}</p>:caps?.oauth?
          <button disabled={security.busy} onClick={()=>void security.call(async()=>{
            const x=await api<{url:string}>('/api/auth/github/link',{method:'POST'});window.location.assign(x.url)
          })}>{t('绑定 GitHub','Link GitHub account')}</button>:<p>{t('此环境尚未配置 GitHub OAuth。','GitHub OAuth is unavailable in this environment.')}</p>}</div>
      </section>
      <section className="panel"><h2>{t('已登录设备','Signed-in devices')}</h2>
        <Pending {...request}>{request.data&&<ul className="plain-list">{request.data.items.map(x=><li key={x.id}>
          <span>{x.label} · {x.kind} · <DateText value={x.createdAt}/>{session?.sessionId===x.id&&(' · '+t('当前设备','Current device'))}</span>
          {session?.sessionId!==x.id&&<button type="button" onClick={()=>void deviceAction.call(async()=>{
            await api('/api/auth/sessions/'+x.id,{method:'DELETE'});request.reload()
          })}>{t('注销','Revoke')}</button>}</li>)}</ul>}</Pending>
        <SubmitState action={deviceAction}/><button type="button" onClick={()=>void deviceAction.call(async()=>{
          await api('/api/auth/sessions',{method:'DELETE'});request.reload()
        })}>{t('注销其他设备','Revoke other devices')}</button></section>
      <section className="panel"><h2>{t('验证邮箱','Verify email')}</h2>
        {user.email&&<p>{user.email} {user.emailVerified?t('已验证','Verified'):''}</p>}
        {caps?.email?<><form className="stack" onSubmit={e=>form(e,emailAction,'email','POST')}>
          <label>{t('邮箱地址','Email address')}<input type="email" name="email" required maxLength={254}/></label><button disabled={emailAction.busy}>{t('发送验证邮件','Send verification email')}</button></form>
          <form className="stack separated" onSubmit={e=>form(e,emailAction,'email/verify','POST',()=>void refresh())}>
          <label>{t('邮件验证码','Email verification code')}<input name="code" required autoComplete="one-time-code"/></label><button disabled={emailAction.busy}>{t('验证','Verify')}</button></form>
          <SubmitState action={emailAction}/></>:<p>{t('此环境暂未配置邮件发送。请妥善保管账户恢复码。','Email delivery is unavailable. Keep your recovery codes in a safe place.')}</p>}</section>
      <section className="panel"><h2>{t('停用或删除账户','Deactivate or delete account')}</h2>
        <form className="stack" onSubmit={e=>{e.preventDefault();const data=new FormData(e.currentTarget);void closure.call(async()=>{
          await api('/api/auth/close-account',{method:'POST',data:{action:data.get('action'),confirm:true}})
          setSession({user:null,csrf:null});nav('/')
        })}}>
          <label>{t('请求类型','Request type')}<select name="action"><option value="disable">{t('停用账户','Deactivate')}</option><option value="request-deletion">{t('申请删除账户','Request deletion')}</option></select></label>
          <label className="check"><input type="checkbox" required/>{t('我确认停用此账户并注销所有设备。','I confirm account deactivation and revocation of all sessions.')}</label>
          <button className="danger" disabled={closure.busy}>{t('提交申请','Submit request')}</button><SubmitState action={closure}/>
        </form></section>
    </div>
  </>
}
export function Policy({page}:{page:'terms'|'privacy'|'guidelines'}) {
  const {t,caps}=useApp()
  const titles={terms:t('服务条款','Terms of service'),privacy:t('隐私政策','Privacy policy'),guidelines:t('社区规范','Community guidelines')}
  const content={
    terms:[t('上传文件前，请确认你拥有发布和授权分发的权利，并选择适用许可证。','Before uploading a file, confirm that you have permission to publish and distribute it and choose the applicable license.'),
      t('模组需要通过格式检查和人工审核才可发布。请根据版本平台、Horizon API 和文件哈希判断适用性。','Mods go through format checks and manual review before publication. Check the platform, Horizon API and file hash before use.')],
    privacy:[t('系统存储你的公开资料、内容、账户凭据的哈希和会话记录。已绑定邮箱仅在账户设置中可见。','The service stores your public profile, content, credential hashes and session records. Verified email is visible in your account settings.'),
      t('可在账户设置中调整公开资料、通知偏好、设备会话，或申请删除账户。','Manage profile visibility, notification preferences, device sessions and account deletion requests in Settings.')],
    guidelines:[t('尊重其他用户，请勿上传恶意内容、冒用身份、刷屏或泄露个人资料。','Respect other members. Malicious uploads, impersonation, spam and disclosure of personal information are prohibited.'),
      t('请使用项目、版本、动态、评论或用户页面中的举报入口提交问题。','Use the report control on project, version, activity, comment or user pages to flag a problem.')],
  }
  return <article className="reading"><Head title={titles[page]}/>{content[page].map(x=><p key={x}>{x}</p>)}
    {caps?.operator&&<p>{caps.operator}</p>}{caps?.contact?<p>{t('运营联系与版权投诉','Operator contact and copyright reports')} {caps.contact}</p>:
    <p className="notice">{t('此环境尚未登记运营主体和版权联系信息。','Operator and copyright contact details have not been configured in this environment.')}</p>}</article>
}

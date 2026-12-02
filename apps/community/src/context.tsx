import { createContext,useContext,useEffect,useMemo,useState,useCallback,type ReactNode } from 'react'
import { api,setCSRF,type Capabilities,type Lang,type Session } from './api'

type Theme='system'|'light'|'dark'
type Global={lang:Lang;t:(zh:string,en:string)=>string;theme:Theme;setTheme:(value:Theme)=>void;setLang:(lang:Lang)=>void;
  session:Session|undefined;caps?:Capabilities;setSession:(session:Session)=>void;refresh:()=>Promise<void>;error?:Error }
const Context=createContext<Global|null>(null)
export function Providers({children}:{children:ReactNode}) {
  const [lang,setLanguage]=useState<Lang>(()=>localStorage.getItem('nclr-mods-language')==='en'?'en':'zh')
  const [theme,setMode]=useState<Theme>(()=>localStorage.getItem('nclr-theme')==='dark'?'dark':localStorage.getItem('nclr-theme')==='light'?'light':'system')
  const [session,setValue]=useState<Session>()
  const [caps,setCaps]=useState<Capabilities>()
  const [error,setError]=useState<Error>()
  const setSession=useCallback((s:Session)=>{setCSRF(s.csrf);setValue(s)},[])
  const refresh=useCallback(async()=>{setSession(await api<Session>('/api/auth/session'))},[setSession])
  useEffect(()=>{
    Promise.all([refresh(),api<Capabilities>('/capabilities').then(setCaps)]).catch(setError)
  },[refresh])
  useEffect(()=>{document.documentElement.lang=lang==='en'?'en':'zh-CN';localStorage.setItem('nclr-mods-language',lang)},[lang])
  useEffect(()=>{
    if(theme==='system') document.documentElement.removeAttribute('data-theme')
    else document.documentElement.dataset.theme=theme
    localStorage.setItem('nclr-theme',theme)
  },[theme])
  const value=useMemo(()=>({lang,t:(zh:string,en:string)=>lang==='zh'?zh:en,theme,setTheme:setMode,setLang:setLanguage,session,caps,setSession,refresh,error}),
    [lang,theme,session,caps,setSession,refresh,error])
  return <Context.Provider value={value}>{children}</Context.Provider>
}
export function useApp(){const ctx=useContext(Context);if(!ctx)throw new Error('Missing application context');return ctx}

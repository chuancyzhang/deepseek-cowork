import {createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode} from 'react';
import {operation, rpc} from '../managementApi';

type Status = {
  connection?: {platform_name:string; platform_url:string};
  previous_connection?: {platform_name:string; platform_url:string};
  member?: {name?:string; display_name?:string; username?:string};
  expires_at?:number; connection_error?:string;
  chat_audit_sync?: {pending?:number; failed?:number};
};
type Controls = {confirm:(title:string, detail:string, choices:string[])=>Promise<number>; onError:(message:string)=>void};

function useAccountController({confirm,onError}:Controls) {
  const [state,setState]=useState<Status|null>(null);
  const [statusFailure,setStatusFailure]=useState(''), [failure,setFailure]=useState('');
  const [busy,setBusy]=useState(false), [job,setJob]=useState<any>(null);
  const lock=useRef(false), reading=useRef(0);
  const load=useCallback(async()=>{
    const id=++reading.current;
    try {
      const status=await rpc<Status>('enterprise.status');
      if(id===reading.current){setState(status);setStatusFailure('');}
    } catch(reason) {
      if(id===reading.current){setState(null);setStatusFailure((reason as Error).message);}
    }
  },[]);
  useEffect(()=>{
    void load();
    const off=window.cowork.onEvents(events=>{
      if(events.some(e=>e.event==='enterprise_changed'||e.event==='service_reconnected')) void load();
    });
    return ()=>{reading.current++;off();};
  },[load]);
  const expires=(state?.expires_at || 0)*1000;
  const [clock,setClock]=useState(0);
  useEffect(()=>{
    const delay=expires-Date.now();
    if(delay<=0)return;
    const timer=setTimeout(()=>setClock(n=>n+1),Math.min(delay,2147483647));
    return ()=>clearTimeout(timer);
  },[expires,clock]);
  const signedIn=Boolean(state?.member && expires>Date.now());
  async function act(method:string,params:Record<string,unknown>={}) {
    if(lock.current)return;
    lock.current=true;setBusy(true);setFailure('');
    let browserStarted=false;
    try {
      const result=await operation(method,params,value=>{
        setJob(value);
        if(method==='enterprise.login' && value.url && value.status==='running' && !browserStarted){
          browserStarted=true;
          void rpc('external.open',{url:value.url}).catch(()=>setFailure('暂时无法打开浏览器，请点击“打开登录页”重试。'));
        }
      });
      setFailure('');await load();return result;
    } catch(reason){setFailure((reason as Error).message);}
    finally {lock.current=false;setBusy(false);setJob(null);}
  }
  async function logout(origin:HTMLElement|null) {
    if(lock.current)return;
    lock.current=true;setBusy(true);
    try {
      if(await confirm('退出企业账号？','企业模型和空间将暂停使用。已有对话、草稿和文件会保留。',['取消','退出'])!==1)return;
      setFailure('');
      try {await operation('enterprise.logout');}
      finally {await load();}
    } catch(reason){onError((reason as Error).message);}
    finally {
      lock.current=false;setBusy(false);
      requestAnimationFrame(()=>origin?.isConnected && origin.focus({preventScroll:true}));
    }
  }
  return {state,statusFailure,failure,busy,job,signedIn,load,act,logout};
}
const Context=createContext<ReturnType<typeof useAccountController>|null>(null);
export function EnterpriseAccountProvider({children,...controls}:Controls & {children:ReactNode}) {
  const value=useAccountController(controls);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useEnterpriseAccount(){
  const value=useContext(Context);
  if(!value)throw new Error('企业账号宿主尚未启动');
  return value;
}

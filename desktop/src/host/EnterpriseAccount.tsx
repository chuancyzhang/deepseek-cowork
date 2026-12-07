import {createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode} from 'react';
import {operation, rpc} from '../managementApi';
import {useBrand} from '../branding';
import {useHost} from './context';
import type {EnterpriseStatus} from './enterpriseIdentity';

type AccountAction = 'login'|'refresh'|'bind'|'switch'|'logout';
const actionMethods = {'enterprise.login':'login','enterprise.refresh':'refresh','enterprise.bind':'bind'} as const;

type Controls = {confirm:(title:string, detail:string, choices:string[])=>Promise<number>; onError:(message:string)=>void};

function useAccountController({confirm,onError}:Controls) {
  const host=useHost();
  const brand=useBrand();
  const [state,setState]=useState<EnterpriseStatus|null>(null);
  const [activeAction,setActiveAction]=useState<AccountAction|null>(null);
  const loggingOut=activeAction==='logout';
  const [statusFailure,setStatusFailure]=useState(''), [failure,setFailure]=useState('');
  const [busy,setBusy]=useState(false), [job,setJob]=useState<any>(null);
  const lock=useRef(false), reading=useRef(0);
  const load=useCallback(async()=>{
    const id=++reading.current;
    try {
      const status=await rpc<EnterpriseStatus>('enterprise.status');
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
  const signedIn=Boolean(state?.member && expires>Date.now());
  const [clock,setClock]=useState(0);
  useEffect(()=>{
    if(!signedIn)return;
    const delay=Math.max(0,expires-Date.now());
    const tick=()=>setClock(n=>n+1);
    const onResume=()=>{
      if(Date.now()>=expires) tick();
    };
    const onVisibility=()=>{if(!document.hidden) onResume();};
    const timer=setTimeout(tick,Math.min(delay,2147483647));
    window.addEventListener('focus',onResume);
    document.addEventListener('visibilitychange',onVisibility);
    return ()=>{
      clearTimeout(timer);
      window.removeEventListener('focus',onResume);
      document.removeEventListener('visibilitychange',onVisibility);
    };
  },[expires,clock,signedIn]);

  function reportFailure(message:string) {
    setFailure(message);
    const route=host.get<string>('navigation:route','chat');
    if(route!=='enterprise' && route!=='team') onError('企业账号：'+message);
  }

  async function exclusive<T>(task:()=>Promise<T>, report=reportFailure) {
    if(lock.current)return;
    lock.current=true;
    setBusy(true);
    try {return await task();}
    catch(reason){report((reason as Error).message);}
    finally {lock.current=false;setBusy(false);setJob(null);setActiveAction(null);}
  }

  async function run(method:keyof typeof actionMethods,params:Record<string,unknown>={},action:AccountAction=actionMethods[method]) {
    setActiveAction(action);
    setJob(null);
    let browserStarted=false;
    setFailure('');
    const result=await operation(method,params,value=>{
      setJob(value);
      if(method==='enterprise.login' && value.url && value.status==='running' && !browserStarted){
        browserStarted=true;
        void rpc('external.open',{url:value.url}).catch(()=>reportFailure('浏览器未能打开，可点击“重新打开登录页”重试。'));
      }
    });
    setFailure('');
    await load();
    return result;
  }

  const act=(method:keyof typeof actionMethods,params?:Record<string,unknown>)=>exclusive(()=>run(method,params));

  async function switchEnterprise() {
    await exclusive(async()=>{
      setActiveAction('switch');
      const choice=await confirm('切换企业连接？','切换后需要重新登录。已有对话、草稿和文件会保留。',['取消','切换']);
      if(choice!==1)return;
      await run('enterprise.bind',{use_package:true,confirm_switch:true},'switch');
      await run('enterprise.login');
    });
  }

  async function logout(origin:HTMLElement|null) {
    await exclusive(async()=>{
      if(await confirm('退出企业账号？','企业模型和空间将暂停使用。已有对话、草稿和文件会保留。',['取消','退出'])!==1){
        requestAnimationFrame(()=>origin?.focus({preventScroll:true}));
        return;
      }
      setFailure('');
      setActiveAction('logout');
      await operation('enterprise.logout').finally(load);
    },onError);
  }
  async function reopenLogin() {
    if (activeAction !== 'login' || !job?.url) return;
    try {await rpc('external.open',{url:job.url});setFailure('');}
    catch {reportFailure('浏览器未能打开，可点击“重新打开登录页”重试。');}
  }
  async function cancelLogin() {
    if (activeAction !== 'login' || !job?.id) return;
    try {await rpc('jobs.cancel',{id:job.id});}
    catch(reason){reportFailure((reason as Error).message);}
  }
  const packageBrandName = state?.connection_source === 'package' ? brand.name : undefined;
  return {activeAction,reopenLogin,cancelLogin,state,packageBrandName,statusFailure,failure,busy,job,signedIn,loggingOut,load,act,switchEnterprise,logout};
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

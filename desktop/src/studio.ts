import {useCallback,useEffect,useRef,useState} from 'react';
import {rpc} from './managementApi';
import {useWorkbench} from './host/Host';
import {conversationAt} from './host/conversations';
import {useHost,useHostField} from './host/context';
import type {Conversation,Settings} from './types';
import {homeScope} from './homeLayout';

export function useStudioModel(source?:string){
  const host=useHost();
  const [active]=useHostField('navigation:selected','');
  const cid=source||active;
  const [chat]=useHostField<Conversation|null>(host.sessionKey('current',cid),null);
  const [settings]=useHostField<Settings|null>('settings',null);
  const id=chat?.meta.selected_model_id||settings?.selected_model_id;
  const model=settings?.models.find(item=>item.id===id);
  return {route:{conversation_id:cid||undefined,model_id:id},label:model?.label||id||'当前模型'};
}

export function useStudioScope(){
  const c=useWorkbench();
  // Editing an app can start from its project page while the return chat belongs elsewhere.
  const meta=c.current?.meta;
  const origin=meta?.workbench_project_path||meta?.creation_app_id?undefined:meta?.creation_source_id;
  const [restored,setRestored]=useState<Conversation>();
  const cid=c.current?.id;
  const cached=origin ? conversationAt(c.host,origin)||c.sidebarConversations.find(v=>v.id===origin)||
    c.conversations.find(v=>v.id===origin) : c.current;
  const current=cached||(origin&&restored?.id===origin?restored:null);
  const [originError,fail]=useState('');
  useEffect(()=>{
    if(!origin||current||!cid)return;
    let alive=true;
    fail('');
    rpc<Conversation>('studio.origin',{conversation_id:cid}).then(v=>{if(alive)setRestored(v);})
      .catch(e=>{if(alive)fail(e.message);});
    return ()=>{alive=false;};
  },[origin,cid,!!current]);
  const binding=homeScope(current||null,c.settings?.projects||[]);
  const unavailable=!!(origin&&!current||current?.meta.team_space_required||current?.meta.workspace_source==='team_space');
  return {...binding,originError:current?'':originError,scope:unavailable?'':binding.scope};
}

type Shelf<T>={revision:number;value:T[]};
export function useStudioShelf<T>(kind:'boards'|'kits'|'subscriptions'|'examples',scope:string){
  const [data,setData]=useState<(Shelf<T>&{scope:string})>();
  const [failure,setFailure]=useState('');
  const [attempt,reload]=useState(0);
  const saving=useRef(false);
  const refresh=useCallback(()=>reload(n=>n+1),[]);
  useEffect(()=>{
    if(!scope)return;
    let active=true;
    rpc<Shelf<T>>('studio.get',{kind,scope}).then(record=>{
      if(active){setData({...record,scope});setFailure('');}
    }).catch(error=>{if(active)setFailure(error.message);});
    const off=window.cowork.onEvents(events=>{
      if(events.some(e=>e.event==='studio_changed'&&(e as any).kind===kind)&&!saving.current)refresh();
    });
    return ()=>{active=false;off();};
  },[kind,scope,attempt,refresh]);
  const current=data?.scope===scope?data:undefined;
  async function save(value:T[]){
    if(!current||saving.current)throw Error('还在读取或保存，请稍后重试。');
    saving.current=true;
    try{
      const result=await rpc<Shelf<T>>('studio.set',{scope,kind,value,revision:current.revision});
      setData({...result,scope});setFailure('');
    }finally{saving.current=false;}
  }
  return {ready:!!current,value:current?.value||[],failure,refresh,save,revision:current?.revision};
}

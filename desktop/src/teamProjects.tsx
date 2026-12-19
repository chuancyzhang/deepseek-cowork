import {useEffect, useState} from 'react';
import {ChevronDown, LoaderCircle, MessageSquare} from 'lucide-react';
import {useHost, useHostField} from './host/context';
import {useEnterpriseAccount} from './host/EnterpriseAccount';
import {useWorkbench} from './host/Host';
import {operation} from './managementApi';
import type {TeamFile} from './types';
import type {WorkspaceView} from './Workspace';
import './management/team.css';

export type TeamChat = {id:string; title:string; updated_at:number; sequence?:number};
export type Team = {id:string; name:string; key:string; role:string; description:string; updated_at:number;
  private?:TeamChat[]; event_version:number; state:string};
export type Destination = {id?:string; section?:string; file?:TeamFile; thread?:TeamChat; mode?:'create'|'join'|'thread'|'settings'|'invite'};
type Directory = {items:Team[]; failure?:string};
export const editable = (team:Team) => team.state!=='archived' && ['admin','owner','member'].includes(team.role);
export const manager = (team:Team) => ['owner','admin'].includes(team.role);
export const teamParams = (team:Team) => ({space_id:team.id,project_key:team.key});
export const roleName = (role:string) => role==='viewer'?'可查看':role==='member'?'可编辑':'管理者';

export function SharedIcon({size=17}:{size?:number}) {
  return <svg aria-label="共享对话" role="img" width={size} height={size} className="team-symbol" viewBox="0 0 24 24" fill="currentColor">
    <path d="M6 2.75h12A4.25 4.25 0 0 1 22.25 7v8A4.25 4.25 0 0 1 18 19.25H9L3 22v-4a4 4 0 0 1-1.25-3V7A4.25 4.25 0 0 1 6 2.75Z"/>
    <g fill="var(--bg)"><circle cx="9" cy="9" r="2.25"/><circle cx="15.5" cy="9" r="2"/>
      <path d="M4.8 15a4.25 3.3 0 0 1 8.5 0zm9.6 0q0-1.65-1.3-2.85 5.8-1.3 6.2 2.85z"/></g>
  </svg>;
}

export function useTeams() {
  const {state,signedIn}=useEnterpriseAccount();
  const identity=state?.member;
  const account=signedIn ? JSON.stringify([state?.connection?.platform_url,identity?.id||identity?.member_id||identity?.username||identity?.name]) : '';
  const [directory,setDirectory]=useHostField<Directory>('teams:directory:'+account,{items:[]});
  const [destination,select]=useHostField<Destination>('teams:route:'+account,{});
  const [version,refresh]=useHostField('teams:version',0);
  return {account,directory,setDirectory,destination,select,version,refresh:()=>refresh(v=>v+1)};
}

export function useTeamIndex(selected:string,updated?:number) {
  const {account,setDirectory,version}=useTeams();
  const host=useHost();
  const c=useWorkbench();
  useEffect(()=>{
    const previous=host.get<string>('teams:activeAccount','');
    host.set('teams:activeAccount',account);
    if(previous&&previous!==account){
      host.set('teams:directory:'+previous,{items:[]});
      host.set('teams:route:'+previous,{});
      if(c.current?.meta.team_space_required)void c.switchConversation('',undefined,false,true,true);
    }
  },[host,account]);
  useEffect(()=>{
    if(!account)return;
    const ctrl=new AbortController();
    let timer:number;
    async function load() {
      try {
        const result=await operation('team.list',{sidebar:true},undefined,ctrl.signal);
        if(!ctrl.signal.aborted)setDirectory({items:result.items.map((team:Team)=>({...team,key:team.key||'team:'+team.id}))});
      } catch(e) {
        if(!ctrl.signal.aborted)setDirectory({items:[],failure:(e as Error).message});
      }
      if(!ctrl.signal.aborted)timer=window.setTimeout(load,45000);
    }
    void load();
    return ()=>{ctrl.abort();clearTimeout(timer);};
  },[account,setDirectory,version,selected,updated]);
}

export function useTeamActions() {
  const c=useWorkbench(), host=useHost();
  const model=useTeams();
  async function open(next:Destination){
    if(c.route==='team'&&!await c.leaveManagement.current())return;
    if(!await c.goRoute('team'))return;
    model.select(next);
  }
  async function start(team:Team,prompt='',asset?:TeamFile) {
    const account=model.account;
    const result=await operation('team.conversation',{...teamParams(team),project_chat:true,prompt,asset});
    model.refresh();
    if(host.get('teams:activeAccount','')!==account)return;
    host.set<Record<string,boolean>>('sidebar:expanded',old=>({...old,['project:'+team.key]:true}));
    await c.switchConversation(result.conversation_id);
    if(result.asset&&host.get('teams:activeAccount','')===account){
      host.set<WorkspaceView>(host.sessionKey('workspaceView',result.conversation_id),old=>({...old,selected:'team-file',teamFile:result.asset}));
      host.set(host.sessionKey('workspaceOpen',result.conversation_id),true);
    }
  }
  return {...model,open,start};
}

export function TeamChildren({team,selected,running,route,onSelect}:{team:Team;selected:string;running:Set<string>;
  route:string;onSelect:(id:string)=>void}) {
  const {destination,open,version}=useTeamActions();
  const [threads,setThreads]=useState<TeamChat[]>([]);
  const [more,setMore]=useState(false),[limit,setLimit]=useState(5);
  const [error,setError]=useState(''),[retry,reload]=useState(0);
  useEffect(()=>{
    const ctrl=new AbortController();
    async function load(){
      try{
        const rows:TeamChat[]=[];
        let page;
        do {
          page=await operation('team.collection',{...teamParams(team),collection:'threads',
            filters:{offset:rows.length,limit:Math.min(limit,100)}},undefined,ctrl.signal);
          rows.push(...page.items);
        }while(page.has_more&&page.items.length&&rows.length<limit);
        if(ctrl.signal.aborted)return;
        setThreads(rows); setMore(page.has_more);setError('');
      }catch(e){if(!ctrl.signal.aborted){setError((e as Error).message);setThreads([]);}}
    }
    void load();
    return ()=>ctrl.abort();
  },[team.key,team.event_version,version,retry,limit]);
  const chats=[...threads.map(t=>({...t,shared:true})),...(team.private||[]).map(t=>({...t,shared:false}))]
    .sort((a,b)=>b.updated_at-a.updated_at);
  return <div className="project-conversations">
    {chats.slice(0,limit).map(({shared,...chat})=>{
      const current=shared?route==='team'&&destination.id===team.id&&destination.thread?.id===chat.id:route==='chat'&&selected===chat.id;
      return <div className={'history-row'+(current?' selected':'')} key={(shared?'shared':'private')+chat.id}>
        <button className="history-select" aria-current={current||undefined} title={chat.title+(shared?' · 项目成员可见':' · 仅自己可见')}
          onClick={()=>shared?void open({id:team.id,thread:chat,section:'threads'}):onSelect(chat.id)}>
          {shared?<SharedIcon/>:running.has(chat.id)?<LoaderCircle className="spin" size={14}/>:<MessageSquare size={14}/>}
          <span>{chat.title}</span>
        </button>
      </div>;
    })}
    {error?<button className="sidebar-more" title={error} onClick={()=>reload(n=>n+1)}>共享对话加载失败 · 重试</button>:
      (more||chats.length>limit)?<button className="sidebar-more" onClick={()=>setLimit(n=>n===5?100:n+100)}><ChevronDown size={13}/>查看全部</button>:
      !chats.length&&<span className="sidebar-empty">暂无对话</span>}
  </div>;
}

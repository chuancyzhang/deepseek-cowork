import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowUp,AtSign,LoaderCircle,LockKeyhole,RefreshCw,Users} from 'lucide-react';
import {useWorkbench} from '../host/Host';
import {useHostField} from '../host/context';
import {useEnterpriseAccount} from '../host/EnterpriseAccount';
import {operation,rpc} from '../managementApi';
import {editable,SharedIcon,teamParams,useTeams,type TeamChat} from '../teamProjects';
import type {Detail} from './TeamEditor';
import {ErrorState} from '../Management';

type Entry={id:string;sequence:number;author_name:string;author_id:string;body:string;reply_to?:string;created_at:number};
type Draft={body:string;operation:string};
const blank=():Draft=>({body:'',operation:crypto.randomUUID()});
const mention=(body:string)=>/@cowork(?![a-z0-9_])/i.test(body);

export default function TeamThread({team,thread,back}:{team:Detail;thread:TeamChat;back:()=>void}){
  const {settings,host}=useWorkbench(),{refresh,account}=useTeams();
  const identity=useEnterpriseAccount().state?.member;
  const me=identity?.id||identity?.member_id;
  const scope='team:thread:'+team.key+':'+thread.id;
  const [draft,setDraft]=useHostField(scope+':draft',blank);
  const [busy,busySet]=useHostField(scope+':busy','');
  const [error,fail]=useHostField(scope+':failure','');
  const [rows,update]=useState<Entry[]>([]);
  const [readFailure,readError]=useState(''),[loaded,ready]=useState(false);
  const [more,hasMore]=useState(false),[limit,increase]=useState(50);
  const [cycle,check]=useHostField(scope+':sync',0);
  const [job,progress]=useHostField<any>(scope+':job',null);
  const [model,choose]=useHostField('team:model:'+team.key,'');
  const list=useRef<HTMLDivElement>(null),input=useRef<HTMLTextAreaElement>(null);
  const following=useRef(true);
  const canWrite=editable(team);
  function sync(){check(n=>n+1);}
  useEffect(()=>{
    let timer:number;
    const ctrl=new AbortController();
    async function read(){
      try{
        const all:Entry[]=[];
        let result;
        do {
          result=await operation('team.collection',{...teamParams(team),collection:'messages',
            filters:{target_id:thread.id,offset:all.length,limit:50}},undefined,ctrl.signal);
          all.push(...result.items);
        } while(result.has_more&&result.items.length&&all.length<limit);
        if(ctrl.signal.aborted)return;
        update(old=>old.length===all.length&&old.at(-1)?.id===all[0]?.id?old:[...new Map(all.map(m=>[m.id,m])).values()].reverse());
        hasMore(result.has_more);ready(true);readError('');
      }catch(e){
        if(!ctrl.signal.aborted){readError((e as Error).message);update([]);hasMore(false);}
      }
      if(!ctrl.signal.aborted)timer=window.setTimeout(read,6000);
    }
    void read();
    return ()=>{ctrl.abort();clearTimeout(timer);};
  },[cycle,limit,thread.id,team.key]);
  useEffect(()=>{if(following.current&&list.current)list.current.scrollTop=list.current.scrollHeight;},[rows,busy]);
  const change=(body:string)=>setDraft({...blank(),body});
  const models=(settings?.models||[]).filter(m=>m.configured&&m.chat_supported!==false&&(team.allow_personal||m.id.startsWith('enterprise:')));
  const modelId=models.find(m=>m.id===model)?.id||models.find(m=>m.id===settings?.selected_model_id)?.id||models[0]?.id;
  async function send(retry?:string){
    if(host.get(scope+':busy','')||!canWrite||(!retry&&!draft.body.trim()))return;
    const body=draft.body.trim(),ai=retry||mention(body);
    if(ai&&!modelId){fail('请先在设置中配置项目允许的模型，提问已保留。');return;}
    fail('');busySet('正在发送…');
    try{
      let id=retry;
      if(!id){
        const receipt=await operation('team.execute',{...teamParams(team),action:'message.send',
          payload:{thread_id:thread.id,body},operation_id:draft.operation});
        id=receipt.id;
        setDraft(old=>old.operation===draft.operation?blank():old);
        following.current=true;sync();refresh();
      }
      if(ai&&host.get('teams:activeAccount','')===account){
        busySet('Cowork 正在回答…');
        await operation('team.execute',{...teamParams(team),action:'thread.answer',thread_id:thread.id,message_id:id,model_id:modelId},progress);
        sync();refresh();
      }
    }catch(e){fail((e as Error).message);sync();}
    finally{busySet('');progress(null);}
  }
  return <section className="team-thread">
    <header><button className="icon-button" aria-label="返回项目" onClick={back}><ArrowLeft size={17}/></button>
      <SharedIcon size={21}/><div className="grow"><h2>{thread.title}</h2><small>{team.name}</small></div>
      <button title="刷新对话" className="icon-button" onClick={sync}><RefreshCw size={15}/></button></header>
    <div className="team-log" ref={list} onScroll={e=>{const node=e.currentTarget;following.current=node.scrollHeight-node.scrollTop-node.clientHeight<65;}}>
      {readFailure?<ErrorState message={readFailure} retry={sync}/>:!loaded?<p role="status">正在同步对话…</p>:!rows.length&&
        <div className="team-zero"><SharedIcon size={36}/><h2>{thread.title}</h2>{canWrite&&<span>发言或 @Cowork 一起讨论</span>}</div>}
      {more&&<button className="text-link" onClick={()=>increase(v=>v+50)}>查看更早消息</button>}
      {rows.map(m=>{
        const mine=m.author_id===me&&!m.reply_to,author=m.reply_to?'Cowork':m.author_name;
        return <article key={m.id} className={mine?'own':m.reply_to?'assistant':''}>
          <i className="team-avatar">{author.slice(0,1)}</i>
          <div><div className="team-byline"><strong>{author}</strong><time title={new Date(m.created_at*1000).toLocaleString()}>
            {new Date(m.created_at*1000).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time></div>
            <div className="team-bubble">{m.body}</div>
            {mine&&canWrite&&!busy&&mention(m.body)&&!rows.some(r=>r.reply_to===m.id)&&
              <button className="text-link" onClick={()=>void send(m.id)}>请 Cowork 回答</button>}
          </div>
        </article>;
      })}
      {busy&&<div className="button-row" role="status"><LoaderCircle className="spin" size={14}/>{busy}
        {job?.id&&<button onClick={()=>void rpc('jobs.cancel',{id:job.id}).catch(e=>fail(e.message))}>停止</button>}</div>}
    </div>
    <footer>
      {error&&<ErrorState message={error}/>}
      {canWrite&&!readFailure?<div className="team-input">
        <textarea ref={input} aria-label="共享消息" rows={2} value={draft.body} maxLength={60000} placeholder="发送消息，输入 @Cowork 邀请 AI 参与"
          onChange={e=>change(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void send();}}}/>
        <div><button onClick={()=>{if(!mention(draft.body))change('@Cowork '+draft.body);input.current?.focus();}}><AtSign size={15}/>Cowork</button>
          {mention(draft.body)&&<select value={modelId||''} aria-label="本次模型" onChange={e=>choose(e.target.value)}>
            {!models.length&&<option value="">暂无可用模型</option>}{models.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}</select>}
          <button className="primary" disabled={!draft.body.trim()||!!busy} title="发送到共享对话" onClick={()=>void send()}><ArrowUp size={16}/></button>
        </div>
      </div>:<p className="muted"><LockKeyhole size={14}/> 仅可查看</p>}
      <small><Users size={14}/>共享对话 · {team.members.length} 人可见</small>
    </footer>
  </section>;
}

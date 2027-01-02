import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {ArrowUpRight,Eye,MessageSquare,X} from 'lucide-react';
import {chatTitle,CopyChat} from './ChatLinks';
import {CompactComposer} from './Composer';
import MessageBubble,{AssistantTurn,RunStatus} from './MessageBubble';
import {useTurnPresentation} from './useTurnPresentation';
import {useDraft} from './host/draftState';
import {useHost,useHostField} from './host/context';
import {receiveConversation} from './host/conversations';
import {reviewId} from './reviews';
import type {Draft,Drafts} from './drafts';
import type {Attachment,Conversation,Message,Run,RuntimeEvent} from './types';
import {interactionRecords,isActive,mergeWindowEvents,messageGroups,MessageProjection,unwrapEvents,type HistoryBack} from './runtime';
import {updateSideTabs,type SideTab} from './sideChats';

const call=<T,>(method:string,params:unknown)=>window.cowork.call<T>(method,params);
export type SideControls={drafts:Drafts;send:(id:string,input?:Draft)=>Promise<void>;stop:(id:string,run:string)=>Promise<void>;promoted:(id:string)=>void;sources:Conversation[];focusMain:()=>void;openSource:(action:string,message:Message)=>void};

type Background = {message_id:string;title:string;turn:number;questions:string[];partial?:boolean};
type BackgroundTurn = {question:string;answers:{role:string;text:string}[]};

function BackgroundQuestions({query,initial}: {query:Record<string,string>;initial?:Background}) {
  const [rows,setRows]=useState(initial);
  const [turn,setTurn]=useState<BackgroundTurn>();
  const [index,select]=useState<number>();
  const [error,fail]=useState('');
  const [retry,reload]=useState(0);
  useEffect(()=>{
    let alive=true;
    fail('');setTurn(undefined);
    if(index!==undefined)void call<BackgroundTurn>('conversation.side_context',{...query,index})
      .then(item=>{if(alive)setTurn(item)},reason=>{if(alive)fail(reason.message)});
    else if(!rows)void call<Background>('conversation.side_context',query)
      .then(info=>{if(alive)setRows(info)},reason=>{if(alive)fail(reason.message)});
    return ()=>{alive=false};
  },[index,retry]);
  return <div className="side-questions">
    {rows?.questions.map((q,i)=><div key={i}>
      <button type="button" aria-expanded={i===index} onClick={()=>{setTurn(undefined);select(i===index?undefined:i)}}>
        <span>{i+1}</span><span>{q}</span>
      </button>
      {index===i && turn && <div className="side-answer">{turn.question!==q&&<p>{turn.question}</p>}
        {turn.answers.map((a,n)=><p key={n}>{a.role==='AI'?'':a.role+' · '}{a.text}</p>)}</div>}
    </div>)}
    {error?<div role="alert" className="error-text">{error} <button className="text-link" onClick={()=>reload(v=>v+1)}>重试</button></div>:
      (!rows || index!==undefined&&!turn)&&<small role="status">正在读取…</small>}
    <small>后续讨论各自独立。{rows?.partial?'最后一轮未完成，已带入保留的回答。':''}</small>
  </div>;
}

export default function SideChat({owner,tab,controls,openFile,onTask,onReview,onMain,confirm,error}:{
  owner:Conversation;tab:SideTab;controls:SideControls;openFile:(path:string)=>Promise<void>;
  onTask:(id:string,agent:boolean,callId?:string,runId?:string,agentId?:string)=>void;onReview:(id:string)=>void;onMain:()=>void;
  confirm:(title:string,detail:string,choices:string[])=>Promise<number>;error:(message:string)=>void;
}){
  const id=tab.id,host=useHost(),{drafts}=controls,entry=useDraft(drafts,id);
  const [current]=useHostField<Conversation|null>(host.sessionKey('current',id),null);
  const [events]=useHostField<RuntimeEvent[]>(host.sessionKey('events',id),[]);
  const [runs]=useHostField<Record<string,Run>>('runs',{}),run=runs[id]||current?.run;
  const active=isActive(run?.status),[busy,setBusy]=useState(false),[failure,setFailure]=useState('');
  const editedPending=entry.pending?.submitted&&JSON.stringify(entry.pending.submitted)!==JSON.stringify(entry.value);
  const [rename,setRename]=useState<string|null>(null),[menu,setMenu]=useState(false);
  const menuRoot=useRef<HTMLDivElement>(null),menuButton=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!menu)return;
    const outside=(event:PointerEvent)=>{if(!menuRoot.current?.contains(event.target as Node))setMenu(false)};
    document.addEventListener('pointerdown',outside);
    return ()=>document.removeEventListener('pointerdown',outside);
  },[menu]);
  const [limit,setLimit]=useState(80);
  const [back,setBack]=useHostField<HistoryBack|null>('history:back',null);
  const around=back?.side?.conversation_id===id ? back.side.message_id : undefined;
  const patch=(value:Partial<SideTab>)=>updateSideTabs(host,owner.id,view=>({sideTabs:view.sideTabs?.map(t=>t.id===id?{...t,...value}:t)}));
  const serial=useRef(0);
  const refresh=useCallback(async()=>{
    const seq=++serial.current;
    const result=await call<Conversation>('conversation.get',{conversation_id:id,display_window:true,limit,around});
    if(seq===serial.current){receiveConversation(host,id,result);setFailure('')}
  },[host,id,limit,around]);
  useEffect(()=>{
    if(!tab.created)return;
    const load=()=>void refresh().catch(e=>setFailure(e.message));
    load();host.set(host.sessionKey('sideReading',id),true);
    const off=window.cowork.onEvents(batch=>{
      if(batch.some(e=>e.event==='service_reconnected'||e.conversation_id===id&&['conversation_changed','run_changed'].includes(e.event)))load();
    });
    return ()=>{off();serial.current++;host.set(host.sessionKey('sideReading',id),false)};
  },[id,refresh,tab.created,run?.status]);
  const projection=useMemo(()=>new MessageProjection(),[id]);
  const turnEvents=useMemo(()=>mergeWindowEvents(unwrapEvents(current?.events||[]),events),[current?.events,events]);
  const {visible,waitingFor}=useMemo(()=>{
    const base=(current?.render_messages||current?.messages||[]).filter(m=>!m.meta?.original_message_id);
    const messages=projection.project(base,turnEvents,active?run?.id:undefined);
    const questions=interactionRecords(turnEvents,messages);
    const waitingFor=questions.findLast(q=>q.runId===run?.id&&!q.outcome)?.request.request_id;
    return {visible:messageGroups(messages,questions),waitingFor};
  },[current,turnEvents,active,run?.id,projection]);
  const turns=useTurnPresentation(id,visible,turnEvents,run,waitingFor);
  const sources=[owner,...controls.sources.filter(c=>c.id!==owner.id&&!c.meta.owner_conversation_id&&!c.meta.archived&&!c.meta.team_space_required&&!c.meta.creation_session&&c.meta.workspace_dir===owner.meta.workspace_dir)];
  const snapshot=current?.meta.side_snapshot;
  const watch=current?.supervision;
  const [preview,setPreview]=useState<Background>();
  const [previewFailure,setPreviewFailure]=useState('');
  const [attempt,retry]=useState(0);
  const [expanded,expand]=useState(false);
  const [planning,plan]=useState(false);
  const source=tab.created?undefined:tab.sourceId;
  const ready=!!source && !!preview && preview.message_id===tab.answerId;
  useEffect(()=>{
    if(!source || ready)return;
    let alive=true;
    setPreviewFailure('');
    void call<Background>('conversation.side_context',{conversation_id:owner.id,source_id:source,message_id:tab.answerId})
      .then(value=>{
        if(!alive)return;
        if(!tab.answerId)patch({answerId:value.message_id});
        setPreview(value);
      },e=>{if(alive)setPreviewFailure(e.message)});
    return ()=>{alive=false};
  },[source,tab.answerId,attempt,ready]);
  function changeSource(sourceId?:string){
    setPreview(undefined);setPreviewFailure('');plan(false);patch({sourceId,answerId:undefined});
  }
  const fromOwner=snapshot && current?.meta.branch_origin?.session_id===owner.id;
  const latest=owner.messages?.findLast(m=>m.role==='assistant' && m.content && !m.tool_calls?.length);
  const updated=fromOwner && (isActive(owner.run?.status)||(!owner.has_newer&&latest&&latest.id!==snapshot.message_id));
  function openChat(peer_id:string){
    if(peer_id===owner.id)onMain();
    else controls.openSource('peer',{id:'',role:'user',meta:{peer_id}});
  }
  async function perform(task:()=>Promise<void>){
    if(host.get(host.sessionKey('sideBusy',id),false))return;
    host.set(host.sessionKey('sideBusy',id),true);setBusy(true);setFailure('');
    try{await task()}catch(e){setFailure((e as Error).message)}finally{host.set(host.sessionKey('sideBusy',id),false);setBusy(false)}
  }
  async function submit(){
    let input=entry.value;
    if(editedPending){
      const receipt=await drafts.recoverSubmission(id,true);
      if(receipt?.accepted){await refresh();setFailure('原消息已接收，编辑后的文字已保留。');return}
    }
    if(!tab.created){
      const title=chatTitle(entry.value.text)||'侧边聊天';
      if(source&&!ready)throw Error('请先核对带入的范围，或清除来源后从空白开始。');
      await call('conversation.side_open',{conversation_id:owner.id,draft_id:id,title,source_id:tab.sourceId,message_id:tab.answerId});
      patch({created:true,title});
      await refresh();
    }
    const staged=input.attachments.filter(file=>file.draftOwnerId===owner.id);
    if(staged.length){
      const files=await call<Attachment[]>('workspace.attach',{conversation_id:id,paths:staged.map(a=>a.path)});
      const copied=new Map(staged.map((file,index)=>[file.path,{...files[index],name:file.name}]));
      const transfer=(files:Attachment[])=>files.map(file=>copied.get(file.path)||file);
      const latest=drafts.get(id).value;
      drafts.change(id,{text:latest.text,attachments:transfer(latest.attachments)});
      input={...input,attachments:transfer(input.attachments)};
    }
    await controls.send(id,input);
    await refresh();
  }
  async function remove(promote:boolean){
    if(!promote&&await confirm('移到回收站？',tab.title+' 将从工作区移除，共享文件会保留。',['取消','移到回收站'])!==1)return;
    await call(promote?'conversation.promote_sidebar':'conversation.delete',{conversation_id:id});
    updateSideTabs(host,owner.id,view=>({sideTabs:view.sideTabs?.filter(t=>t.id!==id),...(view.selected==='side:'+id?{selected:'new',newOpen:true}:{})}));
    if(promote)controls.promoted(id);
  }
  function action(kind:string,message:Message){
    if(kind==='history-source')return controls.openSource(kind,message);
    if(kind==='peer'){
      openChat(message.meta?.peer_id);
      return;
    }
    const review=reviewId(message.result_obj||message.content);
    if(kind==='tool'&&review)onReview(review);
    else if(kind==='tool')onTask(id,false,message.tool_call_id,message.meta?.request_id||message.meta?.turn_id||message.meta?.ui_turn_id);
    else if(kind==='agent')onTask(id,true,undefined,undefined,message.meta?.ui_agent_target);
  }
  const feed=useRef<HTMLDivElement>(null),following=useRef(true),focused=useRef<HistoryBack|null>(null);
  useEffect(()=>{
    if (around) {
      if(focused.current===back)return;
      const hit=visible.flatMap(group=>group.messages).find(m=>m.id===around || m.meta?.ui_source_message_id===around);
      const row=hit && feed.current?.querySelector('#message-'+CSS.escape(hit.id));
      if(row){row.scrollIntoView({block:'center'});focused.current=back;}
    } else if(following.current&&feed.current)feed.current.scrollTop=feed.current.scrollHeight;
  },[visible,around,back]);
  return <section className="side-chat" aria-label="侧边聊天">
    {tab.created&&<header className="side-chat-bar">{rename===null?<strong>{tab.title}</strong>:<form onSubmit={e=>{e.preventDefault();void perform(async()=>{const title=rename.trim();await call('conversation.rename',{conversation_id:id,title});patch({title});setRename(null)})}}>
      <input autoFocus aria-label="侧边聊天名称" value={rename} onChange={e=>setRename(e.target.value)} onBlur={()=>setRename(null)}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return;
          if(e.key==='Enter'){e.preventDefault();e.currentTarget.form?.requestSubmit()}
          if(e.key==='Escape'){e.stopPropagation();setRename(null);menuButton.current?.focus()}
        }}/></form>}
      <button disabled={busy} onClick={()=>void perform(()=>remove(true))}><ArrowUpRight size={15}/>移入左侧栏</button>
      <div ref={menuRoot} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setMenu(false)}}
        onKeyDown={e=>{if(menu&&e.key==='Escape'){e.stopPropagation();setMenu(false);menuButton.current?.focus()}}}>
        <button ref={menuButton} aria-label="更多侧边聊天操作" aria-expanded={menu} onClick={()=>setMenu(!menu)}>⋯</button>
        {menu&&<div className="side-menu"><button onClick={()=>{setMenu(false);setRename(tab.title)}}>重命名</button><CopyChat id={id} close={()=>setMenu(false)} notify={error}/>
          <button onClick={()=>{setMenu(false);void perform(()=>remove(false))}}>删除</button></div>}
      </div></header>}
    {watch&&<div className="side-watch">
      <Eye size={15} aria-hidden="true"/><span role="status" title={watch.focus}>{watch.error?'监督检查未完成':'正在监督主聊天'}</span>
      <button className="text-link" disabled={busy} onClick={()=>void perform(async()=>{
        await call('conversation.end_supervision',{conversation_id:id,subscription_id:watch.id});
        await refresh();
      })}>结束监督</button>
      {watch.error&&<span className="error-text" role="alert">{watch.error} 可重新发送检查要求。</span>}
    </div>}
    <div ref={feed} className="side-feed" onScroll={()=>{const el=feed.current!;following.current=el.scrollHeight-el.clientHeight-el.scrollTop<50}}>
      {around && <button className="text-link" onClick={()=>{following.current=true;setBack(value=>value&&{...value,side:undefined});}}>回到最新</button>}
      {snapshot&&<details className="side-origin" onToggle={e=>expand(e.currentTarget.open)}>
        <summary>已带入《{snapshot.title}》前 {snapshot.turn} 轮对话{snapshot.partial?'（末轮未完成）':''} {expanded?'⌃':'⌄'}</summary>
        {expanded&&<BackgroundQuestions query={{conversation_id:id}}/>}
      </details>}
      {tab.created && current && (!fromOwner || updated) && <div className="side-owner">
        {updated?'主聊天有更新':'主聊天 · '+owner.title} <button className="text-link"
          onClick={()=>{onMain();controls.openSource('main-latest',{id:'',role:'user'});}}>查看最新进展</button>
      </div>}
      {current?.has_more&&Number(current.ledger_start)>(snapshot?.count||0)&&<button onClick={()=>setLimit(n=>n+80)}>载入较早消息</button>}
      {!visible.length&&!tab.created&&<MessageSquare className="side-empty" size={22}/>}
      {visible.map(g=>g.assistant?<AssistantTurn key={g.id} cid={id} openChat={openChat} messages={g.messages} questions={g.questions} {...turns.forGroup(g)} showProcessingLabel readOnly allowAgents onAction={action} onFile={p=>void openFile(p).catch(e=>error(e.message))}/>:<MessageBubble key={g.id} cid={id} message={g.messages[0]} active={active} readOnly onAction={action} onFile={p=>void openFile(p).catch(e=>error(e.message))}/>)}
      {active&&!turns.activeGroup&&<RunStatus label={turns.runLabel}/>}
      {turns.userStopped&&!turns.stoppedGroup&&<RunStatus label="已停止"/>}
    </div>
    {run&&['failed','interrupted','stopped'].includes(run.status)&&<div className={turns.userStopped?'side-resume':'inline-error'}>{!turns.userStopped&&<span role="status">{run.error||'这次任务未完成。'}</span>}{!entry.value.text&&!entry.pending&&<button onClick={()=>drafts.change(id,{...entry.value,text:'请继续上一轮未完成的任务，先核对已经完成的操作。'})}>继续任务</button>}</div>}
    {failure&&<div role="alert" className="inline-error">{failure}{tab.created&&<button onClick={()=>void perform(refresh)}>刷新</button>}</div>}
    {entry.pending&&!busy&&<div className="inline-error">首句接收状态待确认。<button onClick={()=>void perform(async()=>{const r=await drafts.recoverSubmission(id);if(!r?.accepted&&!r?.rejected)setFailure('尚未找到回执，可重试原消息。');await refresh()})}>核对</button><button onClick={()=>void perform(async()=>{await drafts.submit(id,JSON.parse(entry.pending.signature));await refresh()})}>重试原消息</button></div>}
    {planning&&ready&&preview&&source&&<div className="side-plan"><BackgroundQuestions initial={preview}
      query={{conversation_id:owner.id,source_id:source,message_id:preview.message_id}}/></div>}
    <CompactComposer cid={tab.created?id:undefined} openChat={openChat} value={entry.value} change={v=>drafts.change(id,v)} active={active} stopping={run?.status==='stopping'} busy={busy} disabled={!!entry.pending&&!editedPending||!!tab.created&&!current||!!source&&!ready} submit={()=>void perform(submit)} stop={()=>{if(run)void controls.stop(id,run.id).catch(reason=>setFailure(reason.message))}}
      attach={()=>void perform(async()=>{const files=await call<Attachment[]>('dialog.attach',{conversation_id:tab.created?id:owner.id});const value=drafts.get(id).value;drafts.change(id,{...value,attachments:[...value.attachments,...files.filter(f=>!value.attachments.some(a=>a.path===f.path)).map(f=>tab.created?f:{...f,draftOwnerId:owner.id})]})})}>
      {!tab.created&&<div className="side-source">{source?<><select disabled={busy} aria-label="继承来源" value={source} onChange={e=>changeSource(e.target.value)}>
        {sources.map(c=><option key={c.id} value={c.id}>{c.id===owner.id?'主聊天':c.title||'未命名聊天'}</option>)}</select>
        {ready?<button className="text-link" aria-expanded={planning} onClick={()=>plan(!planning)}>将带入前 {preview!.turn} 轮{preview!.partial?'（末轮未完成）':''} {planning?'⌃':'⌄'}</button>
          :previewFailure?<span className="error-text" role="alert">{previewFailure} <button onClick={()=>retry(v=>v+1)}>重试</button></span>:<small>正在核对范围…</small>}
        <button disabled={busy} aria-label="清除继承来源" onClick={()=>changeSource()}><X size={13}/></button>
      </>:<button disabled={busy} onClick={()=>changeSource(owner.id)}>＋ 添加对话背景</button>}</div>}
    </CompactComposer>
  </section>;
}

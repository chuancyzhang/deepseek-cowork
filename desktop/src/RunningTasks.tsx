import {useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject} from 'react';
import {CheckCircle2, ChevronRight, Clock3, Ellipsis, Folder, Layers, LoaderCircle, MessageCircleQuestion, MessageSquare, PanelRight, RefreshCw, Square, Users, X} from 'lucide-react';
import SidebarMenu, {type MenuAnchor} from './SidebarMenu';
import {emptyWorkspace, type WorkspaceView} from './Workspace';
import {useWorkbench} from './host/Host';
import {useHost} from './host/context';
import {receiveRun} from './host/conversations';
import type {TaskTarget} from './host/taskNotices';
import {stateLog} from './host/workspaceSaves';
import {chatWorkspace, pathKey, projectPaths} from './projects';
import {elapsedTime, EventSelection, interactionRecords, mergeEvents, mergeWindowEvents, unwrapEvents} from './runtime';
import {useTeams, type Team} from './teamProjects';
import type {Conversation, Run, RuntimeEvent} from './types';

export function usePendingAnswer(runs:Run[]) {
  const host = useHost();
  const subscribe = useCallback((notify:()=>void) => {
    const subscriptions = runs.map(run => host.subscribe(host.sessionKey('interaction',run.conversation_id),notify));
    return () => subscriptions.forEach(remove => remove());
  },[host,runs]);
  return useSyncExternalStore(subscribe,() => runs.some(run => {
    const request = host.get<{run_id?:string;metadata?:{run_id?:string}}|null>(host.sessionKey('interaction',run.conversation_id),null);
    return (request?.run_id || request?.metadata?.run_id) === run.id;
  }));
}

type Menu = {id:string; anchor:MenuAnchor};
type Open = (run:Run, details:boolean, target?:TaskTarget)=>Promise<void>;
type Props = {
  runs:Run[]; trigger:RefObject<HTMLButtonElement|null>; inline:boolean;
  close:()=>void; onMenuOpen:(open:boolean)=>void;
};
export default function RunningTasks({runs,trigger,inline,close,onMenuOpen}:Props) {
  const c = useWorkbench(), root = useRef<HTMLElement>(null);
  const {directory} = useTeams();
  const [menu,setMenu] = useState<Menu|null>(null);
  const [priority,setPriority] = useState<Record<string,number>>({});
  const rank = useCallback((id:string,value?:number) => {
    setPriority(previous => {
      if (previous[id] === value) return previous;
      if (value != null) return {...previous,[id]:value};
      const next = {...previous};
      delete next[id];
      return next;
    });
  },[]);
  const ordered = [...runs].sort((a,b) => (priority[a.id] ?? 2) - (priority[b.id] ?? 2));
  const firstRegular = ordered.findIndex(run => (priority[run.id] ?? 2) === 2);
  const view = c.workspaceView;
  const side = view.selected.startsWith('side:') ? view.selected.slice(5) : view.selected === 'side-detail' ? view.sideDetail?.id : '';
  const current = c.route === 'chat' && (c.workspaceOpen && side || c.current?.id);
  const dismiss = () => {close();trigger.current?.focus({preventScroll:true});};

  const menuVisible = !!menu && runs.some(run=>run.id===menu.id);
  useLayoutEffect(() => {
    if (!menuVisible) {setMenu(null);return;}
    onMenuOpen(true);
    return () => onMenuOpen(false);
  },[menuVisible,onMenuOpen]);
  useLayoutEffect(() => {
    root.current?.querySelector<HTMLButtonElement>('header button')?.focus({preventScroll:true});
    if (inline) return;
    function position() {
      const box = trigger.current?.getBoundingClientRect(), element = root.current;
      if (!box || !element) return;
      element.style.top = (box.bottom + 8) + 'px';
      element.style.left = Math.max(12, Math.min(box.right - element.offsetWidth, innerWidth - element.offsetWidth - 12)) + 'px';
      element.style.maxHeight = Math.max(0, innerHeight - box.bottom - 20) + 'px';
    }
    position();
    const outside = (event:PointerEvent) => {
      if (!root.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('pointerdown',outside);
    window.addEventListener('resize',position);
    window.addEventListener('blur',close);
    return () => {
      document.removeEventListener('pointerdown',outside);
      window.removeEventListener('resize',position);
      window.removeEventListener('blur',close);
    };
  },[inline,trigger,close]);

  const open:Open = async (run,details,target) => {
    if (!inline) close();
    const id = run.conversation_id;
    await c.switchConversation(id,target);
    const owner = c.selectedId.current;
    if (c.host.get('navigation:route') !== 'chat' || !owner ||
        c.host.get<Conversation|null>(c.host.sessionKey('current',owner),null)?.id !== owner) return;
    const workspace = c.host.get<WorkspaceView>(c.host.sessionKey('workspaceView',owner),emptyWorkspace);
    if (owner !== id && workspace.selected !== 'side:'+id) return;
    if (!details) {
      if (owner === id) {
        c.setWorkspaceExpanded(false);
        if (workspace.selected.startsWith('side:') || workspace.selected==='side-detail') c.setWorkspaceOpen(false);
      }
      return;
    }
    if (c.host.get<Record<string,Run>>('runs',{})[id]?.id !== run.id) return;
    c.changeWorkspace(owner === id
      ? {selected:'tasks',tasksPinned:true,tasksOpen:false,task:{section:'calls',runId:run.id}}
      : {selected:'side-detail',sideDetail:{id,section:'calls',runId:run.id}});
    c.setWorkspaceOpen(true);
  };
  function navigate(event:KeyboardEvent) {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') {event.preventDefault();dismiss();return;}
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = [...root.current!.querySelectorAll<HTMLButtonElement>('.running-task-open')];
    if (!buttons.length) return;
    event.preventDefault();
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown' ? index+1 : index<=0 ? buttons.length-1 : index-1;
    buttons[next % buttons.length].focus();
  }
  const back = inline ? '返回项目列表' : '关闭运行任务';
  return <section ref={root} className={'running-tasks'+(inline?'':' floating')} role={inline?'region':'dialog'} aria-label="运行任务" onKeyDown={navigate}>
    <header><h2>运行任务</h2><button className="icon-button" title={back} aria-label={back} onClick={dismiss}><X size={17}/></button></header>
    <div className="running-task-list" onScroll={()=>setMenu(null)}>
      {ordered.map((run,index) => <RunningTask key={run.id} run={run} teams={directory.items} current={current===run.conversation_id}
        divider={index>0 && index===firstRegular} rank={rank} open={open} anchor={menu?.id===run.id?menu.anchor:null} setMenu={setMenu}/>)}
      {!runs.length && <div className="running-tasks-empty"><CheckCircle2 size={22}/><span role="status">暂无运行任务</span><button onClick={dismiss}>{back}</button></div>}
    </div>
    <footer><button onClick={()=>{close();void c.openSettings('jobs');}}><Layers size={16}/><span>后台操作</span><ChevronRight size={15}/></button></footer>
  </section>;
}

const interaction = (event:RuntimeEvent) => event.type === 'interaction_request' || event.type === 'interaction_finished'
  || event.type === 'tool_result' && Boolean(event.data?.result_obj?.interaction_response);

// Output can resume long before the provider emits a finish event. Keep only the
// last boundary and its sequence, never the generated content or the retry reason.
function retryStatus(events:RuntimeEvent[],runId:string) {
  const last = events.findLast(event => event.run_id===runId && (
    event.type==='thinking' || event.type==='content' || event.type==='content_snapshot' ||
    event.type==='observability' && ['provider_retry','provider_request_start','provider_request_finish','provider_request_error'].includes(event.data?.type)));
  if (!last) return;
  const {sequence,data} = last;
  if (last.type!=='observability' || data.type!=='provider_retry') return {sequence,label:''};
  const attempt = data.attempt ?? data.retry;
  if (!Number.isInteger(attempt) || attempt<1) return {sequence,label:'正在重试'};
  const total = Number.isInteger(data.max_retries) && data.max_retries>=attempt ? '/'+data.max_retries : '';
  return {sequence,label:'重试 '+attempt+total};
}
function useActivity(run:Run) {
  const host = useHost(), id = run.conversation_id;
  const [item,setItem] = useState<Conversation>();
  const [pending,setPending] = useState<TaskTarget>(), [retry,setRetry] = useState('');
  const [failure,setFailure] = useState(''), [revision,setRevision] = useState(0);
  useEffect(() => {
    let valid = true;
    setFailure('');
    // The host trims background event buffers. Retain receipts and the latest
    // retry boundary for this row so a stale snapshot can't re-open a question.
    const key = host.sessionKey('events',id);
    const relevant = (event:RuntimeEvent) => event.run_id===run.id && interaction(event);
    const selection = new EventSelection(relevant);
    let known:RuntimeEvent[] = [], previous:RuntimeEvent[] = [];
    let latest:ReturnType<typeof retryStatus>;
    function observe(events:RuntimeEvent[],snapshot=false) {
      const selected = snapshot ? events.filter(relevant) : selection.read(events);
      if (selected!==previous) {
        if (!snapshot) previous = selected;
        known = snapshot ? mergeWindowEvents(selected,known) : mergeEvents(known,selected);
        const request = interactionRecords(known).findLast(record=>!record.outcome)?.request;
        setPending(request ? {conversationId:id,runId:run.id,kind:request.kind==='approval'?'approval':'question',requestId:request.request_id} : undefined);
      }
      const marker = retryStatus(events,run.id);
      if (!marker || latest && (marker.sequence ?? 0) < (latest.sequence ?? 0)) return;
      if (marker.label!==latest?.label) setRetry(marker.label);
      latest = marker;
    }
    const readLive = () => observe(host.get<RuntimeEvent[]>(key,[]));
    const unsubscribe = host.subscribe(key,readLive);
    readLive();
    // Reading the last turn must not activate a background chat or replace its live interaction.
    void window.cowork.call<Conversation>('conversation.get',{conversation_id:id,display_window:true,activate:false,limit:1}).then(value => {
      if (!valid) return;
      setItem({id,title:value.title,display_title:value.display_title,meta:value.meta,updated_at:value.updated_at});
      observe(unwrapEvents(value.events || []),true);
      receiveRun(host,value.run || null,id);
    }).catch(reason => {
      if (!valid) return;
      stateLog('task_read_failed',id,{run_id:run.id,reason:reason.name});
      setFailure('任务信息暂时无法读取：'+reason.message);
    });
    return () => {valid=false;unsubscribe();};
  },[host,id,run.id,revision]);
  return {pending,retry,item,failure,refresh:()=>setRevision(value=>value+1)};
}

function Duration({start}:{start?:number}) {
  const [now,setNow] = useState(()=>Date.now()/1000);
  useEffect(() => {
    const timer = setInterval(()=>setNow(Date.now()/1000),1000);
    return () => clearInterval(timer);
  },[]);
  const seconds = start && start>0 ? elapsedTime(start,now) : undefined;
  if (seconds == null) return <>运行中</>;
  return <>{String(Math.floor(seconds/60)).padStart(2,'0')}:{String(Math.floor(seconds%60)).padStart(2,'0')}</>;
}

function RunningTask({run,teams,current,divider,rank,open,anchor,setMenu}:{
  run:Run; teams:Team[]; current:boolean; divider:boolean; rank:(id:string,value?:number)=>void; open:Open;
  anchor:MenuAnchor|null; setMenu:(menu:Menu|null)=>void;
}) {
  const c = useWorkbench(), id = run.conversation_id;
  const activity = useActivity(run);
  const [busy,setBusy] = useState(false), [failure,setFailure] = useState('');
  const item = c.conversations.find(row=>row.id===id) || c.sidebarConversations.find(row=>row.id===id) || activity.item;
  const title = item?.display_title || item?.title || (activity.failure?'未能读取聊天名称':'正在读取聊天…');
  const meta = item?.meta, path = item && chatWorkspace(item);
  const team = meta?.team_space_required || meta?.workspace_source==='team_space';
  const project = path ? c.settings?.projects.find(project=>projectPaths(project).some(p=>pathKey(p)===path)) : undefined;
  const folder = path && (meta?.workbench_project_path || meta?.workspace_dir || meta?.workspace_path)?.split(/[\\/]/).filter(Boolean).at(-1);
  const source = team ? teams.find(t=>t.key===meta?.team_project_key || t.private?.some(row=>row.id===id))?.name || '团队项目'
    : project?.name || meta?.project_name || folder;
  const context = source || (item?'独立聊天':''), ContextIcon = team ? Users : source ? Folder : MessageSquare;
  const pending = activity.pending;
  const state = busy || run.status==='stopping' ? 'stopping' : pending ? 'waiting' : run.status==='queued' ? 'queued' : activity.retry ? 'retry' : 'running';
  const label = {stopping:'正在停止',waiting:'等你回答',queued:'等待开始',retry:activity.retry,running:'正在运行'}[state];
  const Icon = {stopping:Square,waiting:MessageCircleQuestion,queued:Clock3,retry:RefreshCw,running:LoaderCircle}[state];
  useLayoutEffect(()=>{
    if (state!=='waiting' && state!=='retry') return;
    rank(run.id,state==='waiting'?0:1);
    return ()=>rank(run.id);
  },[rank,run.id,state]);
  async function stop() {
    setMenu(null);setBusy(true);setFailure('');
    stateLog('task_stop',id,{run_id:run.id});
    try {await c.stopRun(id,run.id);}
    catch (reason) {
      stateLog('task_stop_failed',id,{run_id:run.id,reason:(reason as Error).name});
      setFailure('停止未完成：'+(reason as Error).message);
    } finally {setBusy(false);}
  }
  function toggleMenu(button:HTMLButtonElement) {
    const box = button.getBoundingClientRect();
    setMenu(anchor?null:{id:run.id,anchor:{trigger:button,x:box.right-168,above:box.top-4,below:box.bottom+4}});
  }
  return <>
    {divider && <div className="running-task-divider" role="separator"/>}
    <article className={'running-task '+state+(current?' current':'')} data-run-id={run.id}>
      <button className="running-task-open" aria-current={current || undefined} aria-label={[title,context,label,'查看对话'].filter(Boolean).join('，')}
        onClick={()=>void open(run,false,state==='waiting'?pending:undefined)}>
        <span className="running-task-icon" title={label}><Icon size={16} className={state==='running'?'spin':''}/></span>
        <span className="running-task-info">
          <span className="running-task-title" title={title}>{title}</span>
          <span className="running-task-meta" title={context}>{context && <ContextIcon size={12}/>}<span>{context}</span></span>
        </span>
        <span className="running-task-status" title={label}>{state==='running'?<Duration start={run.created_at}/>:label}</span>
      </button>
      <button className="running-task-more icon-button" aria-haspopup="menu" aria-expanded={!!anchor} title="更多操作" aria-label={title+'的更多操作'}
        onClick={event=>toggleMenu(event.currentTarget)}><Ellipsis size={16}/></button>
      {activity.failure && <p role="alert" className="error-text">{activity.failure}<button onClick={activity.refresh}>重试</button></p>}
      {failure && <p role="alert" className="error-text">{failure}</p>}
    </article>
    {anchor && <SidebarMenu anchor={anchor} label={title+'的操作'} className="running-task-menu" onClose={()=>setMenu(null)} first={<>
      <button role="menuitem" onClick={()=>{setMenu(null);void open(run,true);}}><PanelRight size={15}/>任务详情</button>
      <button role="menuitem" className="running-task-stop" disabled={state==='stopping'} onClick={()=>void stop()}><Square size={14}/>停止任务</button>
    </>}/>}
  </>;
}

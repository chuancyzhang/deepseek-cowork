import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, BookOpen, Check, ChevronDown, ChevronRight, FileDiff, FileText, Folder, Globe, ListChecks, Maximize2, MessageSquare, Minimize2, Pin, PinOff, Plus, RefreshCw, Search, Terminal, Users, X } from 'lucide-react';
import type { Conversation, FileSession, TurnFile } from './types';
import WorkspaceFolder from './WorkspaceFolder';
import {folderLabel} from './projects';
import PluginSlot from './plugins/PluginSlot';
import {useHostField} from './host/context';
import BrowserWorkspace from './BrowserWorkspace';
import TerminalWorkspace from './TerminalWorkspace';
import ReviewWorkspace from './ReviewWorkspace';
import {reviewTitle, type ReviewEdit} from './reviews';
import TaskWorkspace, { type TaskView } from './TaskWorkspace';
import {agentStatuses} from './subagents';

const call = <T = any,>(method: string, params?: any) => window.cowork.call<T>(method, params);
export type WorkbenchTab = { id: string; kind: string; title: string; cwd: string; url?: string; owner: string; control_revision: number; status: string };
export type WorkspaceView = { selected: string; newOpen: boolean; filesOpen: boolean; filesPinned: boolean; tasksOpen: boolean; tasksPinned: boolean; fileQuery: string; task: TaskView; agentsOpen?: boolean; agents?: TaskView; width?: number; changesOpen?: boolean; fileHistory?: {files: TurnFile[]; selected: string}; libraryOpen?: boolean; reviewOpen?: string[]; reviewClosed?: string[]; reviewEdits?: Record<string, ReviewEdit>; browserPresentedRun?: string; browserPresentationSuppressed?: boolean };
export const emptyWorkspace = (): WorkspaceView => ({ selected: 'new', newOpen: false, filesOpen: false, filesPinned: false, tasksOpen: false, tasksPinned: false, fileQuery: '', task: { section: 'calls' } });
type Props = {
  conversation: Conversation; value: WorkspaceView; change: (value: Partial<WorkspaceView>) => void;
  expanded: boolean; expand: () => void; close: () => void; obscured: boolean; dark: boolean;
  editors: { file: FileSession; text: string; saved: string }[]; fileTree: any; fileContent: ReactNode; libraryContent: ReactNode;
  selectFile: (path: string) => Promise<void>; openFile: (path: string) => Promise<void>; closeFile: (path: string) => Promise<void>;
  refreshFiles: (id?: string, path?: string) => Promise<void>; createDocument: () => Promise<void>;
  preserve: () => Promise<void>;
  canViewChanges: boolean; openChanges: () => void; changesContent: ReactNode; historyContent?: ReactNode; videoTasks?: ReactNode;
  openReview: (id: string) => void; registerEditorFlush: (path: string, flush?: () => Promise<string>) => void;
  error: (message: string) => void; confirm: (title: string, detail: string, choices: string[]) => Promise<number>;
};

export default function Workspace(props: Props) {
  const { conversation, value, change, expanded, editors, error } = props;
  const cid = conversation.id;
  const roots: string[] = conversation.meta.workspace_roots || [];
  const multi = roots.length > 1;
  const [tabs, setTabs] = useState<WorkbenchTab[]>([]), [profiles, setProfiles] = useState<{id: string; name: string}[]>([]);
  const reviews = conversation.reviews || [];
  const [address, setAddress] = useHostField('workspace:'+cid+':address',''), [shell, setShell] = useHostField('workspace:'+cid+':shell',''), [busy, setBusy] = useState(false), [loadError, setLoadError] = useState('');
  const root = useRef<HTMLElement>(null), alive = useRef(true);
  const [tabsOpen, setTabsOpen] = useState(false), [tabQuery, setTabQuery] = useState('');
  const tabPicker = useRef<HTMLDivElement>(null), tabTrigger = useRef<HTMLButtonElement>(null);
  const current = useRef(props); current.current = props;
  const refresh = useCallback(async () => {
    try { const result = await call('workbench.list', { conversation_id: cid }); if (alive.current) { setTabs(result.tabs); setLoadError(''); } }
    catch (failure) { if (alive.current) setLoadError((failure as Error).message); }
  }, [cid]);
  useEffect(() => {
    alive.current = true; void refresh();
    void call('workbench.profiles', { conversation_id: cid }).then(value => { if (alive.current) setProfiles(value); }).catch(failure => { if (alive.current) setLoadError(failure.message); });
    const unsubscribe = window.cowork.onEvents(events => { if (events.some(event => event.event === 'service_reconnected' || event.event === 'workbench_changed' && event.conversation_id === cid)) void refresh(); });
    return () => { alive.current = false; unsubscribe(); };
  }, [cid, refresh]);
  useEffect(() => {
    const dismiss = (event: PointerEvent | KeyboardEvent) => {
      const p = current.current;
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
      if (event instanceof PointerEvent && (event.target as HTMLElement).closest('[data-workspace-flyout], [data-workspace-toggle]')) return;
      p.change({ ...(!p.value.filesPinned ? { filesOpen: false } : {}), tasksOpen: false });
    };
    document.addEventListener('pointerdown', dismiss); document.addEventListener('keydown', dismiss);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', dismiss); };
  }, []);
  const selectedTab = tabs.find(tab => 'workbench:' + tab.id === value.selected);
  const showTasks = value.selected === 'tasks' && value.tasksPinned;
  const showAgents = value.selected === 'agents' && value.agentsOpen;
  useEffect(() => {
    if (value.task.drafts || value.task.agentId || value.task.section === 'agents') {
      const {agentId,drafts,...task}=value.task;
      const showingAgents=task.section==='agents';
      change({agents:{section:'agents',agentId,...value.agents,drafts:{...drafts,...value.agents?.drafts},scroll:{...task.scroll,...value.agents?.scroll},open:{...task.open,...value.agents?.open}},
        ...(showingAgents ? {agentsOpen:value.tasksPinned,...(value.selected==='tasks' ? {selected:'agents'} : {})} : {}),
        task:{...task,section:showingAgents ? 'calls' : task.section}});
    }
  }, [value.task,value.agents]);
  const openReviews = reviews.filter(item => !(value.reviewClosed || []).includes(item.id) || (value.reviewOpen || []).includes(item.id));
  const selectedReview = openReviews.find(item=>'review:'+item.id===value.selected)?.id || '';
  const floating = value.filesOpen && !value.filesPinned;
  const fileSelected = editors.some(editor=>'file:'+editor.file.path===value.selected);
  useEffect(() => {setTabsOpen(false);setTabQuery('');},[cid]);
  useEffect(() => {
    if (!tabsOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (!tabPicker.current?.contains(event.target as Node) && !tabTrigger.current?.contains(event.target as Node)) setTabsOpen(false);
    };
    const blur = () => setTabsOpen(false);
    document.addEventListener('pointerdown',dismiss);window.addEventListener('blur',blur);
    tabPicker.current?.querySelector('input')?.focus();
    return () => {document.removeEventListener('pointerdown',dismiss);window.removeEventListener('blur',blur);};
  },[tabsOpen]);
  useLayoutEffect(() => {
    const list=root.current?.querySelector<HTMLElement>('.workspace-tabs');
    if (!list) return;
    const reveal=()=>{
      const tab=list.querySelector<HTMLElement>('.workspace-tab.active');
      if (!tab) return;
      const bounds=list.getBoundingClientRect(),selected=tab.getBoundingClientRect();
      if(selected.left<bounds.left)list.scrollLeft+=selected.left-bounds.left;
      else if(selected.right>bounds.right)list.scrollLeft+=selected.right-bounds.right;
    };
    reveal();const observer=new ResizeObserver(reveal);observer.observe(list);
    return()=>observer.disconnect();
  },[value.selected,expanded,editors.length,tabs.length,value.tasksPinned,value.agentsOpen,value.newOpen]);
  async function openNative(kind: 'web' | 'terminal') {
    setBusy(true);
    try {
      const result = await call(kind === 'web' ? 'browser.open' : 'workbench.open', { conversation_id: cid, ...(kind === 'web' ? {url: address} : {shell}) });
      if (result.ok === false) throw new Error(result.error);
      if (!alive.current) return;
      await refresh(); change({ selected: 'workbench:' + result.tab.id, newOpen: false });
    } catch (failure) { error((failure as Error).message); } finally { if (alive.current) setBusy(false); }
  }
  async function closeNative(tab: WorkbenchTab) {
    if (tab.kind === 'terminal' && await props.confirm('关闭终端？', '此终端及其启动的进程将结束。', ['取消', '关闭终端']) !== 1) return;
    try {
      await call(tab.kind === 'web' ? 'browser.close' : 'workbench.close', { conversation_id: cid, tab_id: tab.id });
      if (!alive.current) return;
      await refresh();
      if (current.current.value.selected === 'workbench:' + tab.id) change({ selected: 'new', newOpen: false });
    } catch (failure) { error((failure as Error).message); }
  }
  async function navigate(action: () => void) {
    try {if (selectedReview) await props.preserve(); if (alive.current) action();}
    catch (failure) {error((failure as Error).message);}
  }
  function tabButton(id: string, name: string, icon: ReactNode, select: () => void, close?: () => void) {
    return <div className={'workspace-tab ' + (activeTab === id ? 'active' : '')} key={id}>
      <button role="tab" aria-selected={activeTab === id} title={name} onClick={()=>void navigate(select)}>{icon}<span>{name}</span></button>
      {close && <button className="tab-close" aria-label={'关闭 ' + name} onClick={()=>void navigate(close)}><X size={13}/></button>}
    </div>;
  }
  type TabItem = {id:string;name:string;detail?:string;icon:ReactNode;select:()=>void;close?:()=>void};
  const returnToWorkspace = {selected:'new',newOpen:false};
  const contentTabs: TabItem[] = [
    ...(value.tasksPinned ? [{id:'tasks',name:'任务',icon:<ListChecks size={14}/>,select:()=>change({selected:'tasks'}),close:()=>change({tasksPinned:false,...(showTasks ? returnToWorkspace : {})})}] : []),
    ...(value.agentsOpen ? [{id:'agents',name:'子任务',icon:<Users size={14}/>,select:()=>change({selected:'agents'}),close:()=>change({agentsOpen:false,...(showAgents ? returnToWorkspace : {})})}] : []),
    ...(value.changesOpen ? [{id:'changes',name:'变更',icon:<FileDiff size={14}/>,select:props.openChanges,close:()=>change({changesOpen:false,...(value.selected==='changes'?returnToWorkspace:{})})}] : []),
    ...(value.fileHistory ? [{id:'file-history',name:'文件记录',icon:<FileDiff size={14}/>,select:()=>change({selected:'file-history'}),close:()=>change({fileHistory:undefined,...(value.selected==='file-history'?returnToWorkspace:{})})}] : []),
    ...(value.libraryOpen ? [{id:'library',name:'资料库',icon:<BookOpen size={14}/>,select:()=>change({selected:'library'}),close:()=>change({libraryOpen:false,...(value.selected==='library'?returnToWorkspace:{})})}] : []),
    ...openReviews.map(item=>({id:'review:'+item.id,name:reviewTitle(item),icon:<FileText size={14}/>,select:()=>props.openReview(item.id),close:()=>change({reviewOpen:(value.reviewOpen||[]).filter(id=>id!==item.id),reviewClosed:[...new Set([...(value.reviewClosed||[]),item.id])],...(selectedReview===item.id?returnToWorkspace:{})})})),
    ...editors.map(editor=>({id:'file:'+editor.file.path,name:(multi ? folderLabel(editor.file.path, editors.map(item => item.file.path)) : editor.file.name)+(editor.text!==editor.saved ? ' •' : ''),detail:editor.file.path,icon:<FileText size={14}/>,select:()=>void props.selectFile(editor.file.path),close:()=>void props.closeFile(editor.file.path)})),
    ...tabs.map(tab=>({id:'workbench:'+tab.id,name:tab.title,detail:tab.kind==='web'?tab.url:tab.cwd,icon:tab.kind==='web'?<Globe size={14}/>:<Terminal size={14}/>,select:()=>{change({selected:'workbench:'+tab.id});void call('workbench.activate',{conversation_id:cid,tab_id:tab.id}).catch(failure=>error(failure.message));},close:()=>void closeNative(tab)})),
  ];
  const fallbackTab = contentTabs[0];
  useEffect(() => {
    if (fallbackTab && (value.selected === 'empty' || value.selected === 'new' && !value.newOpen)) fallbackTab.select();
  }, [fallbackTab, value.selected, value.newOpen]);
  const showNew = !contentTabs.length || value.selected === 'new' && value.newOpen;
  const [startAgents,setStartAgents]=useState<{status:string}[]|null>(null),[startError,setStartError]=useState(''),[startRevision,setStartRevision]=useState(0);
  useEffect(()=>{
    if(!showNew)return;
    let active=true,timer:ReturnType<typeof setTimeout>;
    setStartAgents(null);setStartError('');
    const update=async()=>{try{const agents=await call<{status:string}[]>('agent.list',{conversation_id:cid});if(!active)return;setStartAgents(agents);setStartError('');if(['running','queued','stopping'].includes(conversation.run?.status||'')||agents.some(item=>['running','queued','stopping'].includes(item.status)))timer=setTimeout(update,2000);}catch(failure){if(active)setStartError((failure as Error).message);}};
    void update();return()=>{active=false;clearTimeout(timer);};
  },[showNew,cid,conversation.run?.id,conversation.run?.status,startRevision]);
  const activeAgents=startAgents?.filter(item=>['running','queued','stopping'].includes(item.status)).length||0;
  const completedAgents=startAgents?.filter(item=>item.status==='completed').length||0;
  const failedAgents=startAgents?.filter(item=>['failed','incomplete'].includes(item.status)).length||0;
  const agentSummary=startAgents===null?'':startAgents.length?[activeAgents?`${activeAgents} 项进行中`:'',failedAgents?`${failedAgents} 项未完成`:'',completedAgents?`${completedAgents} 项已完成`:''].filter(Boolean).join(' · '):'';
  function openTaskTab(agents=false){void navigate(()=>{change({selected:agents?'agents':'tasks',...(agents?{agentsOpen:true}:{tasksPinned:true,tasksOpen:false}),...(!value.filesPinned?{filesOpen:false}:{})});requestAnimationFrame(()=>root.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected=true]')?.focus());});}
  const activeTab = !contentTabs.length && !(expanded && value.selected === 'conversation') ? 'new' : value.selected;
  const tabItems: TabItem[] = [
    ...(expanded ? [{id:'conversation',name:'对话',icon:<MessageSquare size={14}/>,select:()=>change({selected:'conversation'})}] : []),
    ...contentTabs,
    ...(showNew ? [{id:'new',name:'新标签页',icon:<Plus size={14}/>,select:()=>change({selected:'new',newOpen:!!fallbackTab}),close:fallbackTab ? () => {change({newOpen:false});fallbackTab.select();} : undefined}] : []),
  ];
  const matchingTabs=tabItems.filter(tab=>(tab.name+' '+(tab.detail||'')).toLocaleLowerCase().includes(tabQuery.trim().toLocaleLowerCase()));
  const taskContent = <PluginSlot kind="panel" target="tasks" scope={{conversationId:cid}}><TaskWorkspace key={cid+':tasks'} cid={cid} conversation={conversation} value={value.task} change={task => change({task: {...value.task, ...task}})} error={error} openReview={props.openReview} openFile={props.openFile} videoTasks={props.videoTasks}/></PluginSlot>;
  const agentView = value.agents || {section:'agents' as const};
  const agentContent = <TaskWorkspace key={cid+':agents'} cid={cid} conversation={conversation} value={agentView} change={patch=>change({agents:{...agentView,...patch}})} error={error} openFile={props.openFile}/>;
  return <section className="workspace" ref={root} aria-label="工作区">
    <div className="workspace-bar">
      <button data-workspace-toggle className={'icon-button ' + (value.filesOpen ? 'selected' : '')} title="工作区文件" aria-label="工作区文件" aria-expanded={value.filesOpen} onClick={() => { change({filesOpen: !value.filesOpen, tasksOpen: false}); void props.refreshFiles(); }}><Folder size={17}/></button>
      {props.canViewChanges && !value.changesOpen && <button className="icon-button" title="查看工作目录变更" aria-label="查看工作目录变更" onClick={props.openChanges}><FileDiff size={17}/></button>}
      <div className="workspace-tabs" role="tablist" aria-label="工作区标签">
        {tabItems.map(tab=>tabButton(tab.id,tab.name,tab.icon,tab.select,tab.close))}
      </div>
      <button ref={tabTrigger} data-workspace-toggle className={'icon-button '+(tabsOpen?'selected':'')} title="全部标签页" aria-label="全部标签页" aria-haspopup="dialog" aria-expanded={tabsOpen} onClick={()=>{setTabsOpen(!tabsOpen);setTabQuery('');if(!tabsOpen)change({...(!value.filesPinned?{filesOpen:false}:{}),tasksOpen:false});}}><ChevronDown size={17}/></button>
      <button className="icon-button" title="新标签页" onClick={() => void navigate(()=>change({selected: 'new', newOpen: true}))}><Plus size={17}/></button>
      <button className="icon-button" title={expanded ? '恢复分栏' : '展开工作区'} onClick={props.expand}>{expanded ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}</button>
      <button className="icon-button" title="收起工作区" onClick={()=>void navigate(props.close)}><X size={16}/></button>
    </div>
    {tabsOpen && <div ref={tabPicker} data-workspace-flyout className="workspace-tab-picker" role="dialog" aria-label="全部标签页" onKeyDown={event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setTabsOpen(false);tabTrigger.current?.focus();}
      if(['ArrowDown','ArrowUp'].includes(event.key)){
        event.preventDefault();const choices=[...tabPicker.current!.querySelectorAll<HTMLButtonElement>('[role=option]')],index=choices.indexOf(document.activeElement as HTMLButtonElement);
        choices[index<0?(event.key==='ArrowDown'?0:choices.length-1):(index+(event.key==='ArrowDown'?1:choices.length-1))%choices.length]?.focus();
      }
    }}><label className="navigator-search"><Search size={15}/><input aria-label="搜索标签页" placeholder="搜索标签页" value={tabQuery} onChange={event=>setTabQuery(event.target.value)}/></label><div className="workspace-tab-choices" role="listbox" aria-label="打开的标签页">{matchingTabs.map(tab=><button key={tab.id} role="option" aria-selected={value.selected===tab.id} title={tab.detail||tab.name} onClick={()=>void navigate(()=>{tab.select();setTabsOpen(false);requestAnimationFrame(()=>root.current?.querySelector<HTMLButtonElement>('[role=tab][aria-selected=true]')?.focus());})}>{tab.icon}<span>{tab.name}{tab.detail&&<small>{tab.detail}</small>}</span>{value.selected===tab.id&&<Check size={15}/>}</button>)}{!matchingTabs.length&&<p className="muted">{tabItems.length?'没有匹配的标签页':'还没有打开的标签页'}</p>}</div></div>}
    <div className={'workspace-body ' + (value.filesOpen && value.filesPinned ? 'files-pinned' : '')}>
      {value.filesOpen && <PluginSlot kind="panel" target="files" scope={{conversationId:cid}}><aside data-workspace-flyout className={'file-navigator ' + (value.filesPinned ? 'pinned' : 'floating')} aria-label="工作区文件导航">
        <div className="navigator-heading"><strong>工作区文件</strong><small>{props.fileTree.files.length} 项</small><button className="icon-button" title={value.filesPinned ? '取消固定文件导航' : '固定文件导航'} onClick={() => change({filesPinned: !value.filesPinned})}>{value.filesPinned ? <PinOff size={14}/> : <Pin size={14}/>}</button></div>
        <label className="navigator-search"><Search size={14}/><input aria-label={multi ? "筛选已展开的文件" : "搜索当前目录"} placeholder={multi ? "筛选已展开的文件" : "搜索当前目录"} value={value.fileQuery} onChange={event => change({fileQuery: event.target.value})}/></label>
        <div className="file-location">{!multi && <button className="icon-button" title="返回工作目录" onClick={() => void props.refreshFiles()}><ArrowLeft size={14}/></button>}<span title={props.fileTree.folder}>{multi ? '工作区文件夹' : props.fileTree.folder?.split(/[\\/]/).pop()}</span><button className="icon-button" title="刷新文件" onClick={() => void props.refreshFiles(cid, props.fileTree.folder)}><RefreshCw size={14}/></button></div>
        {props.fileTree.error && <div className="inline-error" role="alert"><p>{props.fileTree.error}</p><button onClick={() => void props.refreshFiles(cid)}>重试</button>{!multi && <button disabled={['running','queued','stopping'].includes(conversation.run?.status || '')} onClick={async () => { try {const path = await call('dialog.workspace'); if (!path) return; await call('conversation.workspace', {conversation_id: cid, path}); await props.refreshFiles(cid);} catch (failure) {error((failure as Error).message);} }}>重新选择目录</button>}</div>}
        <div className="navigator-files">{multi ? props.fileTree.files.map((entry: any) => <WorkspaceFolder key={entry.path} cid={cid} path={entry.path}
          name={folderLabel(entry.path, roots)} primary={entry.path === conversation.meta.workspace_dir} unavailable={entry.unavailable}
          query={value.fileQuery} revision={props.fileTree} openFile={props.openFile}/>) : props.fileTree.files.filter((file: any) => file.name.toLocaleLowerCase().includes(value.fileQuery.toLocaleLowerCase())).map((file: any) => <button className="file-row" key={file.path} title={file.path} onClick={() => { if (file.directory) { change({fileQuery: ''}); void props.refreshFiles(cid, file.path); } else void props.openFile(file.path); }}>{file.directory ? <Folder size={15}/> : <FileText size={15}/>}<span>{file.name}</span>{file.directory && <ChevronRight size={13}/>}</button>)}</div>
        {!props.fileTree.files.length && <div className="empty-workspace"><Folder size={28}/><h3>还没有文件</h3><p>在对话中创建文件后，它们会显示在这里。</p></div>}
      </aside></PluginSlot>}
      <div className="workspace-content" hidden={expanded && value.selected === 'conversation'}>
        {loadError && <div className="inline-error" role="alert">{loadError}<button onClick={() => void refresh()}>重试</button></div>}
        {selectedReview ? <ReviewWorkspace key={cid + ':' + selectedReview} cid={cid} id={selectedReview} conversation={conversation} edit={value.reviewEdits?.[selectedReview]} change={edit=>change({reviewEdits:{...value.reviewEdits,[selectedReview]:edit}})} openReview={props.openReview} openFile={props.openFile} register={props.registerEditorFlush} confirm={props.confirm} saved={()=>void props.refreshFiles()}/> : value.selected === 'file-history' && value.fileHistory ? props.historyContent : value.selected === 'library'  && value.libraryOpen ? <div className="workspace-library">{props.libraryContent}</div> : showAgents ? agentContent : showTasks ? taskContent : value.selected === 'changes' && value.changesOpen ? props.changesContent : fileSelected ? props.fileContent : selectedTab?.kind === 'terminal' ? <PluginSlot kind="panel" target="terminal" scope={{conversationId:cid,tabId:selectedTab.id}}><TerminalWorkspace key={selectedTab.id} cid={cid} tab={selectedTab} dark={props.dark} error={error} refresh={refresh}/></PluginSlot> : selectedTab?.kind === 'web' ? <PluginSlot kind="panel" target="browser" scope={{conversationId:cid,tabId:selectedTab.id}}><BrowserWorkspace key={selectedTab.id} cid={cid} tab={selectedTab} obscured={props.obscured || floating || tabsOpen} error={error} refresh={refresh}/></PluginSlot> : <div className="workspace-start">
          <div className="workspace-start-tasks"><button className="workspace-start-entry" aria-label="打开任务" onClick={()=>openTaskTab()}><ListChecks size={18}/><span>任务</span><small>{agentStatuses[conversation.run?.status||'']||''}</small><ChevronRight size={16}/></button><button className="workspace-start-entry" aria-label="打开子任务" onClick={()=>openTaskTab(true)}><Users size={18}/><span>子任务</span><small>{agentSummary}</small><ChevronRight size={16}/></button>{startError&&<div className="inline-error" role="alert">子任务状态读取失败：{startError}<button onClick={()=>setStartRevision(value=>value+1)}>重试</button></div>}</div>
          <form className="new-page-address" onSubmit={event=>{event.preventDefault();void openNative('web');}}><Globe size={17}/><input id={'address-'+cid} aria-label="新网页地址" placeholder="输入网址" value={address} onChange={event=>setAddress(event.target.value)}/><button className="icon-button" title="打开网页" disabled={!address.trim()||busy}><ChevronRight size={17}/></button></form>
          <button className="workspace-start-entry" onClick={()=>void props.createDocument()}><FileText size={18}/><span>新增页面</span><ChevronRight size={16}/></button>
          <section className="workspace-start-row"><div><Terminal size={18}/><span>终端</span></div><div className="workspace-terminal-choice"><select aria-label="新终端类型" value={shell} onChange={event=>setShell(event.target.value)}><option value="">默认终端</option>{profiles.map(profile=><option key={profile.id} value={profile.id}>{profile.name}</option>)}</select><button className="secondary" disabled={busy} onClick={()=>void openNative('terminal')}>打开终端</button></div></section>
        </div>}
      </div>
    </div>
  </section>;
}

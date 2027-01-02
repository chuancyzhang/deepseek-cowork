import TeamPreview from './management/TeamPreview';
import type {TeamFile} from './types';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Blocks, BookOpen, Check, ChevronRight, FileDiff, FileText, Folder, Globe, Layers, ListChecks, Maximize2, MessageSquare, Minimize2, PanelLeftClose, PanelRightClose, Pin, PinOff, Plus, Pencil, LoaderCircle, RefreshCw, Search, Star, Terminal, Users, X } from 'lucide-react';
import type { Conversation, FileSession, Run, TurnFile } from './types';
import {isActive} from './runtime';
import {useDraft} from './host/draftState';
import WorkspaceFolder from './WorkspaceFolder';
import {folderLabel} from './projects';
import PluginSlot from './plugins/PluginSlot';
import {useHostField} from './host/context';
import BrowserWorkspace from './BrowserWorkspace';
import TerminalWorkspace from './TerminalWorkspace';
import ReviewWorkspace from './ReviewWorkspace';
import {reviewTitle, type ReviewEdit} from './reviews';
import TaskWorkspace, { type TaskView } from './TaskWorkspace';
import {useHost} from './host/context';
import SideChat,{type SideControls} from './SideChat';
import {newSideTab,showSideTab,updateSideTabs,type SideTab} from './sideChats';

const call = <T = any,>(method: string, params?: any) => window.cowork.call<T>(method, params);
export type WorkbenchTab = { conversation_id?:string; browser_source?:{agent_id:string;name:string}; id: string; kind: string; title: string; cwd: string; url?: string; owner: string; control_revision: number; status: string };
type NavigatorPanel = 'tabs' | 'files';
export type WorkspaceView = {
  // Only the docked panel persists. Floating panels belong to the mounted workspace.
  navigatorMode: NavigatorPanel | 'closed' | 'floating';
  navigatorSide: 'left' | 'right';
  creationPlan?: import('./plugins/creation/designPlan').DesignPlan;
  sideTabs?:SideTab[]; sideDetail?:TaskView & {id:string;title?:string}; sideReviews?:{cid:string;id:string}[]; selected: string; newOpen: boolean; tasksOpen: boolean; tasksPinned: boolean; fileQuery: string; task: TaskView; agentsOpen?: boolean; agents?: TaskView; width?: number; changesOpen?: boolean; fileHistory?: {files: TurnFile[]; selected: string}; libraryOpen?: boolean; teamFile?:TeamFile; reviewOpen?: string[]; reviewClosed?: string[]; reviewEdits?: Record<string, ReviewEdit>; browserPresentedRun?: string; browserPresentationSuppressed?: boolean };
export const emptyWorkspace = (): WorkspaceView => ({ selected: 'new', newOpen: false, navigatorMode: 'tabs', navigatorSide: 'left', tasksOpen: false, tasksPinned: false, fileQuery: '', task: { section: 'calls' } });
export function restoreWorkspace(saved: Partial<WorkspaceView> & {filesOpen?:boolean;filesPinned?:boolean} = {}): WorkspaceView {
  const {filesOpen, filesPinned, ...view} = saved;
  const defaults = emptyWorkspace();
  if (filesOpen && filesPinned) defaults.navigatorMode = 'files';
  return {...defaults, ...view};
}
type Props = {
  sideControls:SideControls;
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
  const host=useHost(), sideTabs=value.sideTabs||[], sideTab=sideTabs.find(t=>'side:'+t.id===value.selected);
  const [runs]=useHostField<Record<string,Run>>('runs',{});
  const [shellMenu,setShellMenu]=useState(false);
  const [sideRetry,setSideRetry]=useState(0);
  useEffect(()=>{
    let active=true,seq=0;
    async function read(){
      const version=++seq;
      try{
        const saved=await call<{id:string;title:string}[]>('conversation.side_list',{conversation_id:cid});
        if(!active||version!==seq)return;
        updateSideTabs(host,cid,view=>{
          const tabs=(view.sideTabs||[]).filter(t=>!t.created||saved.some(s=>s.id===t.id)).map(t=>{
            const record=saved.find(s=>s.id===t.id);
            return record?{...t,...record,created:true}:t;
          });
          for(const record of saved)if(!tabs.some(t=>t.id===record.id))tabs.push({...record,created:true,closed:true});
          return {sideTabs:tabs,...(view.selected.startsWith('side:')&&!tabs.some(t=>'side:'+t.id===view.selected)?{selected:'new',newOpen:true}:{})};
        });
      }catch(e){if(active)setLoadError((e as Error).message)}
    }
    void read();
    const off=window.cowork.onEvents(batch=>{if(batch.some(e=>e.event==='service_reconnected'||e.event==='conversation_list_changed'||e.event==='conversation_changed'&&e.conversation_id===cid))void read()});
    return ()=>{active=false;off()};
  },[host,cid,sideRetry]);
  const roots: string[] = conversation.meta.workspace_roots || [];
  const multi = roots.length > 1;
  const [tabs, setTabs] = useState<WorkbenchTab[]>([]), [profiles, setProfiles] = useState<{id: string; name: string}[]>([]);
  const reviews = conversation.reviews || [];
  const [address, setAddress] = useHostField('workspace:'+cid+':address',''), [busy, setBusy] = useState(false), [loadError, setLoadError] = useState('');
  const root = useRef<HTMLElement>(null), alive = useRef(true);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  function toggleFolder(path: string, expanded: boolean) {
    setExpandedFolders(previous => ({...previous, [path]: expanded}));
  }
  const [tabQuery, setTabQuery] = useState('');
  const [flyout, setFlyout] = useState<NavigatorPanel | null>(null);
  const [narrow, setNarrow] = useState(false);
  const {navigatorMode, navigatorSide} = value;
  const pinned = !narrow && navigatorMode !== 'floating';
  const panel = !pinned ? flyout : navigatorMode === 'closed' ? null : navigatorMode;
  const tabsOpen = panel === 'tabs', filesOpen = panel === 'files';
  const floating = Boolean(panel && !pinned);
  const fileTrigger = useRef<HTMLButtonElement>(null), tabTrigger = useRef<HTMLButtonElement>(null);
  const navigatorSearch = useRef<HTMLInputElement>(null);
  const navigatorList = useRef<HTMLDivElement>(null);
  function togglePanel(target: NavigatorPanel) {
    const next = panel === target ? null : target;
    if (pinned) change({navigatorMode: next || 'closed'});
    else setFlyout(next);
    if (next === 'files') void props.refreshFiles(cid, multi ? undefined : props.fileTree.folder);
    if (next) requestAnimationFrame(() => navigatorSearch.current?.focus());
  }
  function togglePin() {
    if (!panel) return;
    setFlyout(pinned ? panel : null);
    change({navigatorMode: pinned ? 'floating' : panel});
  }
  function focusTrigger() {
    (filesOpen ? fileTrigger : tabTrigger).current?.focus();
  }
  useLayoutEffect(() => {
    const workspace = root.current!;
    // A narrow split temporarily uses a flyout without changing the saved layout.
    const measure = () => setNarrow(workspace.clientWidth < 390);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { setTabQuery(''); }, [tabsOpen, value.selected]);
  useEffect(() => { if (pinned) setFlyout(null); }, [pinned]);
  useEffect(() => {
    if (!floating) return;
    const dismiss = (event: PointerEvent) => {
      if (!(event.target as Element).closest('[data-workspace-flyout], [data-workspace-toggle]')) setFlyout(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) { setFlyout(null); focusTrigger(); }
    };
    const blur = () => setFlyout(null);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    window.addEventListener('blur', blur);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('blur', blur);
    };
  }, [floating, filesOpen]);
  const current = useRef(props); current.current = props;
  const tabRequest=useRef(0);
  const refresh = useCallback(async () => {
    const version=++tabRequest.current;
    try { const result = await call('workbench.list', { conversation_id: cid,include_side_chats:true }); if (alive.current&&tabRequest.current===version) { setTabs(result.tabs); setLoadError(''); } }
    catch (failure) { if (alive.current&&tabRequest.current===version) setLoadError((failure as Error).message); }
  }, [cid]);
  useEffect(() => {
    alive.current = true; void refresh();
    void call('workbench.profiles', { conversation_id: cid }).then(value => { if (alive.current) setProfiles(value); }).catch(failure => { if (alive.current) setLoadError(failure.message); });
    const unsubscribe = window.cowork.onEvents(events => { if (events.some(event => event.event === 'service_reconnected' || event.event === 'workbench_changed' && (event.conversation_id === cid || event.owner_conversation_id === cid) || event.event==='conversation_list_changed')) void refresh(); });
    return () => { alive.current = false; unsubscribe(); };
  }, [cid, refresh]);
  const selectedTab = tabs.find(tab => 'workbench:' + tab.id === value.selected);
  function openSideTask(id:string,agent:boolean,callId?:string,runId?:string,agentId?:string){
    change({selected:'side-detail',sideDetail:{...(value.sideDetail?.id===id?value.sideDetail:{}),
      id,title:sideTabs.find(t=>t.id===id)?.title,section:agent?'agents':'calls',callId,runId,agentId}});
  }
  function changeSideTask({drafts,...patch}:Partial<TaskView>){
    // Agent ids are unique. Keep unsent text with the other protected drafts,
    // not in the transient layout of the currently selected side tab.
    change({sideDetail:{...value.sideDetail!,...patch},
      ...(drafts?{agents:{section:'agents' as const,...value.agents,drafts}}:{})});
  }
  function browserSource(tab:WorkbenchTab){
    const source=tab.browser_source,chat=sideTabs.find(t=>t.id===tab.conversation_id);
    if(source){
      const open=()=>tab.conversation_id?openSideTask(tab.conversation_id,true,undefined,undefined,source.agent_id):
        change({selected:'agents',agentsOpen:true,agents:{...value.agents,section:'agents',agentId:source.agent_id,callId:undefined,runId:undefined}});
      return <button className="browser-origin" title={'返回子代理 · '+source.name} onClick={open}><Users size={14}/><span>{source.name}</span></button>;
    }
    return chat&&<button className="browser-origin" title={'返回侧边聊天 · '+chat.title} onClick={()=>showSideTab(host,cid,chat)}><MessageSquare size={14}/><span>{chat.title}</span></button>;
  }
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
  const openReviews = reviews.filter(item => value.reviewOpen?.includes(item.id) ||
    (!item.from_answer && !value.reviewClosed?.includes(item.id)));
  const selectedReview = openReviews.find(item=>'review:'+item.id===value.selected)?.id || '';
  const fileSelected = editors.some(editor=>'file:'+editor.file.path===value.selected);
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
  },[value.selected,expanded,tabsOpen,pinned,editors.length,tabs.length,value.tasksPinned,value.agentsOpen,value.newOpen]);
  async function openNative(kind: 'web' | 'terminal', profile='') {
    setBusy(true);
    try {
      const result = await call(kind === 'web' ? 'browser.open' : 'workbench.open', { conversation_id: cid, ...(kind === 'web' ? {url: address} : {shell:profile}) });
      if (result.ok === false) throw new Error(result.error);
      if (!alive.current) return;
      await refresh(); change({ selected: 'workbench:' + result.tab.id, newOpen: false });
    } catch (failure) { error((failure as Error).message); } finally { if (alive.current) setBusy(false); }
  }
  async function closeNative(tab: WorkbenchTab) {
    if (tab.kind === 'terminal' && await props.confirm('关闭终端？', '此终端及其启动的进程将结束。', ['取消', '关闭终端']) !== 1) return;
    try {
      await call(tab.kind === 'web' ? 'browser.close' : 'workbench.close', { conversation_id: tab.conversation_id||cid, tab_id: tab.id });
      if (!alive.current) return;
      await refresh();
      if (current.current.value.selected === 'workbench:' + tab.id) change({ selected: 'new', newOpen: false });
    } catch (failure) { error((failure as Error).message); }
  }
  const sideReview=value.sideReviews?.find(r=>value.selected==='side-review:'+r.id);
  function openSideReview(source:string,id:string){
    updateSideTabs(host,cid,view=>({sideReviews:[...(view.sideReviews||[]).filter(r=>r.id!==id),{cid:source,id}],selected:'side-review:'+id}));
  }
  async function navigate(action: () => void) {
    try {if (selectedReview || sideReview) await props.preserve(); if (alive.current) action();}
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
  const detailSource=sideTabs.find(t=>t.id===value.sideDetail?.id)?.title||value.sideDetail?.title||'侧边聊天';
  const contentTabs: TabItem[] = [
    ...(value.sideDetail?[{id:'side-detail',name:(value.sideDetail.section==='agents'?'子代理':'运行详情')+' · '+detailSource,icon:value.sideDetail.section==='agents'?<Users size={14}/>:<ListChecks size={14}/>,select:()=>change({selected:'side-detail'}),close:()=>change({sideDetail:undefined,...(value.selected==='side-detail'?returnToWorkspace:{})})}]:[]),
    ...(value.sideReviews||[]).map(r=>({id:'side-review:'+r.id,name:'审阅',icon:<FileText size={14}/>,select:()=>openSideReview(r.cid,r.id),close:()=>change({sideReviews:value.sideReviews?.filter(item=>item.id!==r.id),...(sideReview?.id===r.id?returnToWorkspace:{})})})),
    ...sideTabs.filter(t=>!t.closed).map(t=>({id:'side:'+t.id,name:t.title,icon:<SideTabIcon id={t.id} drafts={props.sideControls.drafts} running={isActive(runs[t.id]?.status)}/>,select:()=>change({selected:'side:'+t.id}),close:()=>updateSideTabs(host,cid,view=>{
      const draft=props.sideControls.drafts.get(t.id);
      const retain=t.created||draft.value.text||draft.value.attachments.length||draft.pending||t.answerId||t.sourceId!==cid||host.get(host.sessionKey('sideBusy',t.id),false);
      return {sideTabs:view.sideTabs?.flatMap(item=>item.id!==t.id?[item]:retain?[{...item,closed:true}]:[]),...(view.selected==='side:'+t.id?{selected:'new',newOpen:true}:{})};
    })})),
    ...(value.tasksPinned ? [{id:'tasks',name:'运行详情',icon:<ListChecks size={14}/>,select:()=>change({selected:'tasks'}),close:()=>change({tasksPinned:false,...(showTasks ? returnToWorkspace : {})})}] : []),
    ...(value.agentsOpen ? [{id:'agents',name:'子代理',icon:<Users size={14}/>,select:()=>change({selected:'agents'}),close:()=>change({agentsOpen:false,...(showAgents ? returnToWorkspace : {})})}] : []),
    ...(value.changesOpen ? [{id:'changes',name:'变更',icon:<FileDiff size={14}/>,select:props.openChanges,close:()=>change({changesOpen:false,...(value.selected==='changes'?returnToWorkspace:{})})}] : []),
    ...(value.fileHistory ? [{id:'file-history',name:'文件记录',icon:<FileDiff size={14}/>,select:()=>change({selected:'file-history'}),close:()=>change({fileHistory:undefined,...(value.selected==='file-history'?returnToWorkspace:{})})}] : []),
    ...(value.teamFile ? [{id:'team-file',name:value.teamFile.name,detail:'第 '+value.teamFile.version+' 版',icon:<FileText size={14}/>,
      select:()=>change({selected:'team-file'}),close:()=>change({teamFile:undefined,...(value.selected==='team-file'?returnToWorkspace:{})})}] : []),
    ...(value.libraryOpen ? [{id:'library',name:'资料库',icon:<BookOpen size={14}/>,select:()=>change({selected:'library'}),close:()=>change({libraryOpen:false,...(value.selected==='library'?returnToWorkspace:{})})}] : []),
    ...openReviews.map(item=>({id:'review:'+item.id,name:reviewTitle(item),detail:item.title,icon:item.kind==='task'?<Star size={14}/>:item.kind==='skill'?<Blocks size={14}/>:<FileText size={14}/>,select:()=>props.openReview(item.id),close:()=>change({reviewOpen:(value.reviewOpen||[]).filter(id=>id!==item.id),reviewClosed:[...new Set([...(value.reviewClosed||[]),item.id])],...(selectedReview===item.id?returnToWorkspace:{})})})),
    ...editors.map(editor=>({id:'file:'+editor.file.path,name:(multi ? folderLabel(editor.file.path, editors.map(item => item.file.path)) : editor.file.name)+(editor.text!==editor.saved ? ' •' : ''),detail:editor.file.path,icon:<FileText size={14}/>,select:()=>void props.selectFile(editor.file.path),close:()=>void props.closeFile(editor.file.path)})),
    ...tabs.map(tab=>({id:'workbench:'+tab.id,name:tab.title,detail:tab.kind==='web'?tab.url:tab.cwd,icon:tab.kind!=='web'?<Terminal size={14}/>:tab.browser_source?<Users size={14}/>:tab.conversation_id?<MessageSquare size={14}/>:<Globe size={14}/>,select:()=>{change({selected:'workbench:'+tab.id});void call('workbench.activate',{conversation_id:tab.conversation_id||cid,tab_id:tab.id}).catch(failure=>error(failure.message));},close:()=>void closeNative(tab)})),
  ];
  const fallbackTab = contentTabs[0];
  const previousTab = useRef(value.selected);
  useEffect(() => {
    if (value.selected !== 'conversation') previousTab.current = value.selected;
    else if (!expanded) {
      const previous = contentTabs.find(tab => tab.id === previousTab.current);
      // The conversation overlays the workspace. Restoring its tab needs no new file open or activation.
      if (previous) change({selected: previous.id});
      else if (fallbackTab && !value.newOpen) fallbackTab.select();
      else change({selected:'new'});
    }
    if (fallbackTab && (value.selected === 'empty' || value.selected === 'new' && !value.newOpen)) fallbackTab.select();
  }, [contentTabs, value.selected, value.newOpen, expanded]);
  const showNew = !contentTabs.length || value.selected === 'new' && value.newOpen;
  function openTaskTab(agents=false){void navigate(()=>{change({selected:agents?'agents':'tasks',...(agents?{agentsOpen:true}:{tasksPinned:true,tasksOpen:false})});requestAnimationFrame(()=>root.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected=true]')?.focus());});}
  const activeTab = !contentTabs.length && !(expanded && value.selected === 'conversation') ? 'new' : value.selected;
  const tabItems: TabItem[] = [
    ...(expanded ? [{id:'conversation',name:'对话',icon:<MessageSquare size={14}/>,select:()=>change({selected:'conversation'})}] : []),
    ...contentTabs,
    ...(showNew ? [{id:'new',name:'新标签页',icon:<Plus size={14}/>,select:()=>change({selected:'new',newOpen:!!fallbackTab}),close:fallbackTab ? () => {change({newOpen:false});fallbackTab.select();} : undefined}] : []),
  ];
  const query = tabQuery.trim().toLocaleLowerCase();
  const matchingTabs = query ? tabItems.filter(tab =>
    (tab.name + ' ' + (tab.detail || '')).toLocaleLowerCase().includes(query)) : tabItems;
  const searchLabel = tabsOpen ? '搜索标签页' : multi ? '筛选已展开的文件' : '搜索当前目录';
  const moveLabel = navigatorSide === 'left' ? '移到右侧' : '移到左侧';
  const pinLabel = (pinned ? '取消固定' : '固定') + (tabsOpen ? '标签页导航' : '文件导航');
  function setQuery(text: string) {
    if (tabsOpen) setTabQuery(text);
    else change({fileQuery: text});
    if (navigatorList.current) navigatorList.current.scrollTop = 0;
  }
  function selectTab(tab: TabItem) {
    void navigate(() => {
      tab.select();
      setTabQuery('');
      if (floating) {
        setFlyout(null);
        requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>('.workspace-tab.active [role=tab]')?.focus());
      }
    });
  }
  function openNavigatorFile(path: string) {
    setFlyout(null);
    return props.openFile(path);
  }
  function onNavigatorKey(event: React.KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (tabsOpen ? tabQuery : value.fileQuery) setQuery('');
      else { setFlyout(null); focusTrigger(); }
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'Enter', 'Delete'].includes(event.key) || !navigatorList.current) return;
    const choices = [...navigatorList.current.querySelectorAll<HTMLButtonElement>('.navigator-tab, .file-row:enabled')];
    const index = choices.indexOf(event.target as HTMLButtonElement);
    if (event.key === 'Enter' && event.target === navigatorSearch.current) {
      event.preventDefault();
      choices[0]?.click();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      choices[index < 0 ? (step > 0 ? 0 : choices.length - 1) : (index + step + choices.length) % choices.length]?.focus();
    } else if (event.key === 'Delete' && tabsOpen && index >= 0) {
      event.preventDefault();
      const close = matchingTabs[index].close;
      if (close) void navigate(close);
    }
  }
  useLayoutEffect(() => {
    const list = navigatorList.current;
    if (!tabsOpen || !list) return;
    const reveal = () => {
      const row = list.querySelector('[aria-current=page]')?.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      if (!row) return;
      if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
      else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [tabsOpen, activeTab, matchingTabs.length, query]);
  const taskContent = <PluginSlot kind="panel" target="tasks" scope={{conversationId:cid}}><TaskWorkspace key={cid+':tasks'} cid={cid} conversation={conversation} value={value.task} change={task => change({task: {...value.task, ...task}})} error={error} openReview={props.openReview} openFile={props.openFile} videoTasks={props.videoTasks}/></PluginSlot>;
  const agentView = value.agents || {section:'agents' as const};
  const agentContent = <TaskWorkspace key={cid+':agents'} cid={cid} conversation={conversation} value={agentView} change={patch=>change({agents:{...agentView,...patch}})} error={error} openFile={props.openFile}/>;
  const navigator = panel && <aside data-workspace-flyout
    className={`workspace-navigator ${panel === 'files' ? 'file-navigator' : 'tab-navigator'} ${navigatorSide} ${pinned ? 'pinned' : 'floating'}`}
    aria-label={filesOpen ? '工作区文件导航' : '打开的标签页'} onKeyDown={onNavigatorKey}>
    <div className="navigator-tools">
      <label className="navigator-search"><Search size={14}/>
        <input ref={navigatorSearch} aria-label={searchLabel} placeholder={multi && filesOpen ? '筛选文件' : searchLabel}
          autoComplete="off" spellCheck={false} value={tabsOpen ? tabQuery : value.fileQuery} onChange={event => setQuery(event.target.value)}/>
      </label>
      <button className="icon-button" title={moveLabel} aria-label={moveLabel} onClick={() => change({navigatorSide: navigatorSide === 'left' ? 'right' : 'left'})}>
        {navigatorSide === 'left' ? <PanelRightClose size={19}/> : <PanelLeftClose size={19}/>}
      </button>
      {!narrow && <button className="icon-button" title={pinLabel} aria-label={pinLabel} aria-pressed={pinned} onClick={togglePin}>
        {pinned ? <PinOff size={17}/> : <Pin size={17}/>}
      </button>}
    </div>
    {tabsOpen ? <div className="navigator-tabs" ref={navigatorList}>
      {matchingTabs.map(({close, ...tab}) => <div key={tab.id} className="navigator-tab-row">
        <button className="navigator-tab" aria-current={activeTab === tab.id ? 'page' : undefined} title={tab.detail || tab.name} onClick={() => selectTab(tab)}>
          {tab.icon}<span>{tab.name}</span>{activeTab === tab.id && <Check className="navigator-check" size={15}/>}
        </button>
        {close && <button className="icon-button navigator-tab-close" aria-label={'关闭标签页 ' + tab.name} title={'关闭 ' + tab.name} onClick={() => void navigate(close)}><X size={14}/></button>}
      </div>)}
      {!matchingTabs.length && <p className="muted">没有匹配的标签页</p>}
    </div> : <>
        <div className="file-location">{!multi && <button className="icon-button" title="返回工作目录" onClick={() => void props.refreshFiles()}><ArrowLeft size={14}/></button>}<span title={props.fileTree.folder}>{multi ? '工作区文件夹' : props.fileTree.folder?.split(/[\\/]/).pop()}</span><button className="icon-button" title="刷新文件" onClick={() => void props.refreshFiles(cid, props.fileTree.folder)}><RefreshCw size={14}/></button></div>
        {props.fileTree.error && <div className="inline-error" role="alert"><p>{props.fileTree.error}</p><button onClick={() => void props.refreshFiles(cid)}>重试</button>{!multi && <button disabled={['running','queued','stopping'].includes(conversation.run?.status || '')} onClick={async () => { try {const path = await call('dialog.workspace'); if (!path) return; await call('conversation.workspace', {conversation_id: cid, path}); await props.refreshFiles(cid);} catch (failure) {error((failure as Error).message);} }}>重新选择目录</button>}</div>}
        <div className="navigator-files" ref={navigatorList}>{multi ? props.fileTree.files.map((entry: any) => <WorkspaceFolder key={entry.path} cid={cid} path={entry.path}
          name={folderLabel(entry.path, roots)} primary={entry.path === conversation.meta.workspace_dir} unavailable={entry.unavailable}
          expandedFolders={expandedFolders} toggleFolder={toggleFolder}
          query={value.fileQuery} revision={props.fileTree} openFile={openNavigatorFile}/>) : props.fileTree.files.filter((file: any) => file.name.toLocaleLowerCase().includes(value.fileQuery.toLocaleLowerCase())).map((file: any) => <button className="file-row" key={file.path} title={file.path} onClick={() => { if (file.directory) { change({fileQuery: ''}); void props.refreshFiles(cid, file.path); } else void openNavigatorFile(file.path); }}>{file.directory ? <Folder size={15}/> : <FileText size={15}/>}<span>{file.name}</span>{file.directory && <ChevronRight size={13}/>}</button>)}</div>
        {!props.fileTree.error && !props.fileTree.files.length && <div className="empty-workspace"><Folder size={28}/><h3>还没有文件</h3><p>在对话中创建文件后，它们会显示在这里。</p></div>}
    </>}
  </aside>;
  return <section className="workspace" ref={root} aria-label="工作区">
    <div className="workspace-bar">
      <button ref={fileTrigger} data-workspace-toggle className={'icon-button ' + (filesOpen ? 'selected' : '')} title="工作区文件" aria-label="工作区文件" aria-expanded={filesOpen} onClick={() => togglePanel('files')}><Folder size={17}/></button>
      <button ref={tabTrigger} data-workspace-toggle className={'icon-button ' + (tabsOpen ? 'selected' : '')} title="全部标签页" aria-label="全部标签页" aria-expanded={tabsOpen} onClick={() => togglePanel('tabs')}><Layers size={17}/></button>
      {props.canViewChanges && !value.changesOpen && <button className="icon-button" title="查看工作目录变更" aria-label="查看工作目录变更" onClick={props.openChanges}><FileDiff size={17}/></button>}
      <span className="workspace-bar-separator"/>
      <div className={'workspace-tabs' + (tabsOpen && pinned ? ' current-only' : '')} role="tablist" aria-label="工作区标签">
        {tabItems.map(tab=>tabButton(tab.id,tab.name,tab.icon,tab.select,tab.close))}
      </div>
      <button className="icon-button" title="新标签页" onClick={() => void navigate(()=>change({selected: 'new', newOpen: true}))}><Plus size={17}/></button>
      <button className="icon-button" title={expanded ? '恢复分栏' : '展开工作区'} onClick={props.expand}>{expanded ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}</button>
      <button className="icon-button" title="收起工作区" onClick={()=>void navigate(props.close)}><X size={16}/></button>
    </div>
    <div className="workspace-body">
      {filesOpen ? <PluginSlot kind="panel" target="files" scope={{conversationId:cid}}>{navigator}</PluginSlot> : navigator}
      <div className="workspace-content" hidden={expanded && value.selected === 'conversation'}>
        {loadError && <div className="inline-error" role="alert">{loadError}<button onClick={() => {setSideRetry(n=>n+1);void refresh()}}>重试</button></div>}
        {sideTab ? <SideChat key={sideTab.id} owner={conversation} tab={sideTab} controls={props.sideControls} openFile={props.openFile} confirm={props.confirm} error={error}
          onMain={()=>{if(expanded)change({selected:'conversation'});else props.sideControls.focusMain()}}
          onTask={openSideTask}
          onReview={id=>openSideReview(sideTab.id,id)}/>
          : value.selected==='side-detail'&&value.sideDetail ? <SideTask key={value.sideDetail.id+value.sideDetail.section} detail={{...value.sideDetail,drafts:value.agents?.drafts}} change={changeSideTask} error={error} openFile={props.openFile}/>
          : sideReview ? <ReviewWorkspace key={sideReview.cid+sideReview.id} cid={sideReview.cid} id={sideReview.id} conversation={host.get<Conversation|null>(host.sessionKey('current',sideReview.cid),null)||{id:sideReview.cid,title:'侧边聊天',meta:{},updated_at:0}} edit={value.reviewEdits?.[sideReview.id]} change={edit=>change({reviewEdits:{...value.reviewEdits,[sideReview.id]:edit}})} openReview={id=>openSideReview(sideReview.cid,id)} openFile={props.openFile} register={props.registerEditorFlush} confirm={props.confirm} saved={()=>void props.refreshFiles()}/>
          : value.selected==='team-file'&&value.teamFile?<TeamPreview key={JSON.stringify(value.teamFile)} file={value.teamFile} />
          : selectedReview ? <ReviewWorkspace key={cid + ':' + selectedReview} cid={cid} id={selectedReview} conversation={conversation} edit={value.reviewEdits?.[selectedReview]} change={edit=>change({reviewEdits:{...value.reviewEdits,[selectedReview]:edit}})} openReview={props.openReview} openFile={props.openFile} register={props.registerEditorFlush} confirm={props.confirm} saved={()=>void props.refreshFiles()}/> : value.selected === 'file-history' && value.fileHistory ? props.historyContent : value.selected === 'library'  && value.libraryOpen ? <div className="workspace-library">{props.libraryContent}</div> : showAgents ? agentContent : showTasks ? taskContent : value.selected === 'changes' && value.changesOpen ? props.changesContent : fileSelected ? props.fileContent : selectedTab?.kind === 'terminal' ? <PluginSlot kind="panel" target="terminal" scope={{conversationId:selectedTab.conversation_id||cid,tabId:selectedTab.id}}><div className="terminal-profile-bar"><button aria-expanded={shellMenu} onClick={()=>setShellMenu(!shellMenu)}>使用其他 Shell 新建</button>{shellMenu&&profiles.map(p=><button key={p.id} onClick={()=>{setShellMenu(false);void openNative('terminal',p.id)}}>{p.name}</button>)}</div><TerminalWorkspace key={selectedTab.id} cid={selectedTab.conversation_id||cid} tab={selectedTab} dark={props.dark} error={error} refresh={refresh}/></PluginSlot> : selectedTab?.kind === 'web' ? <PluginSlot kind="panel" target="browser" scope={{conversationId:selectedTab.conversation_id||cid,tabId:selectedTab.id}}><BrowserWorkspace source={browserSource(selectedTab)} key={selectedTab.id} cid={selectedTab.conversation_id||cid} tab={selectedTab} obscured={props.obscured || floating} navigatorSide={navigatorSide} error={error} refresh={refresh}/></PluginSlot> : <div className="workspace-start">
          <div className="workspace-dock">
            <button disabled={!!conversation.meta.team_space_required} title={conversation.meta.team_space_required?'团队空间暂不支持侧边聊天':'侧边聊天'} onClick={()=>newSideTab(host,cid)}><MessageSquare/><span>侧边聊天</span></button>
            <button aria-label="打开运行详情" onClick={()=>openTaskTab()}><ListChecks/><span>运行详情</span></button>
            <button aria-label="打开子代理" onClick={()=>openTaskTab(true)}><Users/><span>子代理</span></button>
            <button onClick={()=>void props.createDocument()}><FileText/><span>新建页面</span></button>
            <button disabled={busy} onClick={()=>void openNative('terminal')}><Terminal/><span>终端</span></button>
          </div>
          <form className="new-page-address" onSubmit={event=>{event.preventDefault();void openNative('web');}}><Globe size={17}/><input id={'address-'+cid} aria-label="新网页地址" placeholder="输入网址" value={address} onChange={event=>setAddress(event.target.value)}/><button className="icon-button" title="打开网页" disabled={!address.trim()||busy}><ChevronRight size={17}/></button></form>
          {sideTabs.filter(t=>t.closed).map(t=>{
            const draft=props.sideControls.drafts.get(t.id).value;
            const status=isActive(runs[t.id]?.status)?'运行中':draft.text||draft.attachments.length?'未发送':'';
            return <button key={t.id} className="closed-side" onClick={()=>showSideTab(host,cid,t)}><MessageSquare size={14}/>{t.title}<small>{status}</small></button>;
          })}
        </div>}
      </div>
    </div>
  </section>;
}

function SideTabIcon({id,drafts,running}:{id:string;drafts:SideControls['drafts'];running:boolean}){
  const {value}=useDraft(drafts,id);
  const status=running?'运行中':value.text||value.attachments.length?'草稿':'';
  if(!status)return <MessageSquare size={14}/>;
  const Icon=running?LoaderCircle:Pencil;
  return <Icon size={14} className={running?'spin':undefined} role="img" aria-label={status}><title>{status}</title></Icon>;
}

function SideTask({detail,change,error,openFile}:{detail:NonNullable<WorkspaceView['sideDetail']>;change:(patch:Partial<TaskView>)=>void;error:(message:string)=>void;openFile:(path:string)=>Promise<void>}){
  const [conversation,setConversation]=useState<Conversation|null>(null);
  useEffect(()=>{let active=true;call<Conversation>('conversation.get',{conversation_id:detail.id,display_window:true}).then(c=>{if(active)setConversation(c)}).catch(e=>{if(active)error(e.message)});return()=>{active=false}},[detail.id,error]);
  return conversation?<TaskWorkspace cid={detail.id} conversation={conversation} value={detail} change={change} openFile={openFile} error={error}/>:<div className="loading">正在打开…</div>;
}

import {editable,useTeamActions,useTeamIndex} from '../teamProjects';
import {LockKeyhole, Users, Files} from 'lucide-react';
import {useEnterpriseAccount} from '../host/EnterpriseAccount';
import ModelSetup from '../ModelSetup';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useMemo, lazy, Suspense, useSyncExternalStore } from 'react';
import HomeWorkspace from '../HomeWorkspace';
import {SlidersHorizontal, ArrowLeft, ChartColumn, ChevronDown, Copy, ExternalLink, FileDiff, Folder, History, LoaderCircle, PanelRight, RefreshCw, Sparkles, X} from 'lucide-react';
import type { Conversation, TurnFile } from '../types';
import { contextRecoveryForRun, displayMessages, messageGroups, isActive, mergeEvents, messageText, runErrorSummary, EventSelection, type HistoryBack } from '../runtime';
import {useTurnPresentation} from '../useTurnPresentation';
import {parallelSubcallProgress} from '../parallelTools';
import PluginSlot from './PluginSlot';
import Usage, {UsageToolbarButton, type UsageView} from '../Usage';
import { Drafts, type Draft } from '../drafts';
import DraftRecovery from '../DraftRecovery';
import Sidebar from '../Sidebar';
import {useApps} from './useApps';
import {SidebarApps} from './AppNavigation';
import MessageBubble, {AssistantTurn, GenerationTaskStatus, RunStatus, ShareAnswer} from '../MessageBubble';
import {BrowserNavigation} from '../BrowserProcess';
import {activeReview} from '../reviews';
import {WindowRow} from '../HistoryWindow';
import HistoryEditor from '../HistoryEditor';
import Dialog from '../Dialog';
import OfficeEditor from '../OfficeEditor';
import FilePreview, {NativePreviewCache,SpreadsheetWorkspace} from '../FilePreview';
import MoreActions, {type MenuAction} from '../MoreActions';
import {FileToolbarControls,FileToolbarProvider} from '../FileToolbar';
import {FileHistoryPanel, ChangesPanel, WorkspaceDiff} from '../WorkspaceChanges';
import {pathKey} from '../projects';
import Workspace, { emptyWorkspace, type WorkspaceView } from '../Workspace';
import Composer from '../Composer';
import HomeComposerFooter from '../HomeComposerFooter';
import { themeStyle } from '../theme';
import ThemePreview from '../ThemePreview';
import {enterpriseExpertModel, type EnterpriseCapability} from '../enterpriseCapabilities';
import {conversationAt} from '../host/conversations';
import {readVideoTaskLayout, videoPathKey} from '../host/videoTasks';
const Library = lazy(() => import('../management/Library'));
const TeamFilePicker=lazy(()=>import('../management/TeamFiles').then(m=>({default:m.FilePicker})));
const TeamEditor = lazy(()=>import('../management/TeamEditor'));
const Management = lazy(() => import('../Management'));
const ChatMediaTasks = lazy(() => import('./multimedia/ChatTasks'));
const VideoTasks = lazy(() => import('./multimedia/ChatTasks').then(module => ({default: module.VideoTasks})));
const CodeEditor = lazy(() => import('../CodeEditor'));
const managementNames: Record<string, string> = { enterprise: '企业账号', settings: '设置', capabilities: '能力', library: '资料库', favorites: '常用任务', team: '团队项目' };

const call = <T = any,>(method: string, params?: any) => window.cowork.call<T>(method, params);
type Ask = { title: string; detail: string; choices: string[]; resolve: (index: number) => void };

import {useWorkbench} from '../host/Host';
import {resolveTaskNotice} from '../host/taskNotices';
import {useHostField, useSessionField} from '../host/context';
import {ProjectPage} from './ProjectPage';
import DesktopControl from './DesktopControl';

export default function BuiltinWorkbench({embedded=false}:{embedded?:boolean}) {
  const account=useEnterpriseAccount();
  const apps=useApps();
  const {
    projectDialog, sidebarLayout, sidebarConversations, changeSidebar, host, usePluginAction,
    creationOpen, creationTab, enterCreation, exitCreation, settings, setSettings,
    conversations, hasMoreConversations, runningConversations, current, setCurrent, events,
    route, loading, serviceError, setServiceError, projectionError, loadConversation, draft, attachments, drafts, sending, sidebar,
    workspaceOpen, setWorkspaceOpen, workspaceExpanded, setWorkspaceExpanded, workspaceView, changeWorkspace,
    fileTree, workspaceChanges, refreshChanges, editors, setEditors, fileChanged, interaction, ask, historyEdit, setHistoryEdit,
    historyUndo, setHistoryUndo, olderLoading, pluginPreview, themeCandidate, setThemeCandidate, themePreview,
    setThemePreview, usageOpen, setUsageOpen, usageView, setUsageView, selectedSkills, showSkills, rename, setRename, title, setTitle,
    scroll, nearBottom, composer, selectedId, registerEditorFlush, theme, registerLeave, active, error, confirm, setNotice,
    setDraft, setAttachments, refreshList, moreConversations, loadOlder, pageHistory, jumpHistory, returnToLatest, following, alignTail, alignReading, trackReading, onMessageAction, onMessageFile, addProject,
    conversationAction, projectAction, saveView, refreshFiles, switchConversation, newConversation, send, stop, stopRun,
    recoverSend, ensureConversation, preferences, attach, browseLibrary, addLibraryReference, openReview,
    activateFile, openFile, saveEditor, reloadFile, saveCopy, changeEditor, closeEditor, createDocument, goRoute, openSettings,
    messages, questions, editor, registry,
  } = useWorkbench();
  const openChat = useCallback((peer_id:string)=>onMessageAction('peer',{id:'',role:'user',meta:{peer_id}}),[onMessageAction]);
  const browserNavigation=useMemo(()=>({
    visible:workspaceOpen?workspaceView.selected:'',
    open:(cid:string,tab:string)=>onMessageAction('browser',{id:'',role:'tool',meta:{browser_cid:cid,browser_tab:tab}}),
  }),[workspaceOpen,workspaceView.selected,onMessageAction]);
  const sidebarTools = useCallback((target: HTMLDivElement | null) => {host.set('navigation:sidebarTools', target);}, [host]);
  const sidebarTasks = useCallback((target: HTMLDivElement | null) => {host.set('navigation:sidebarTasks', target);}, [host]);
  const [homeEditor] = useHostField('home:open', false);
  const [taskOverlay] = useHostField<unknown>('reusableTask:dialog', null);
  const [taskTransfer] = useHostField<unknown>('task:transfer', null);
  const [historyOrigin] = useHostField('history:origin', '');
  const [historyBack,setHistoryBack] = useHostField<HistoryBack|null>('history:back',null);
  const [showHistory, setShowHistory] = useState(false);
  type DirectoryPage = {items:{id:string;text:string}[];before:number|null};
  const [directory,setDirectory]=useState<DirectoryPage>({items:[],before:null});
  const directoryGeneration=useRef(0);
  async function readDirectory(id:string,before?:number) {
    const generation=++directoryGeneration.current;
    try {
      const page=await call<DirectoryPage>('conversation.questions',{conversation_id:id,before});
      if(generation===directoryGeneration.current && selectedId.current===id)
        setDirectory(prior=>({...page,items:before!=null?[...prior.items,...page.items]:page.items}));
    } catch(failure){if(generation===directoryGeneration.current)error((failure as Error).message);}
  }
  useEffect(()=>{
    setDirectory({items:[],before:null});
    if(showHistory && current?.id)void readDirectory(current.id);
    return ()=>{directoryGeneration.current++;};
  },[showHistory,current?.id]);
  const directoryItems=useMemo(()=>{
    const items=new Map(directory.items.map(item=>[item.id,item]));
    if(showHistory) for(const m of messages) if(m.role==='user' && !m.meta?.same_turn_guidance && !items.has(m.id))
      items.set(m.id,{id:m.id,text:messageText(m.meta?.display_content ?? m.content).slice(0,160)});
    return [...items.values()];
  },[directory,showHistory,messages]);
  const [changeSelection, setChangeSelection] = useSessionField<{directory: string; path: string} | null>('workspaceChangeSelection', null);
  const [openError] = useSessionField('openError','');
  const changes = workspaceChanges?.data;
  const selectedChange = changeSelection?.directory === workspaceChanges?.directory ? changeSelection : null;
  const editorPath = editor?.file.path;
  const fileChange = useMemo(() => editorPath ? changes?.files.find(file => pathKey(file.absolute_path) === pathKey(editorPath)) : undefined, [changes, editorPath]);
  const showingDiff = Boolean(editor?.showChanges);
  function selectChange(path: string) {
    setChangeSelection(path ? {directory: workspaceChanges?.directory || '', path} : null);
  }
  async function openChanges(path?: string) {
    if (!current) return;
    const cid = current.id;
    try {
      await saveView(cid);
      if (selectedId.current !== cid) return;
      if (path) selectChange(path);
      changeWorkspace({selected: 'changes', changesOpen: true});
      setWorkspaceOpen(true);
      void refreshChanges(cid);
    } catch (failure) {error((failure as Error).message);}
  }
  async function openFileHistory(files: TurnFile[], selected = files[0]?.id || '') {
    if (!current) return;
    const cid = current.id;
    try {
      await saveView(cid);
      if (selectedId.current !== cid) return;
      changeWorkspace({selected: 'file-history', fileHistory: {files, selected}});
      setWorkspaceOpen(true);
    } catch (failure) {error((failure as Error).message);}
  }
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const historyTrigger = useRef<HTMLButtonElement>(null);
  const usageTrigger = useRef<HTMLButtonElement>(null);
  const usagePanelId = useId();
  const historyPanel = useRef<HTMLDivElement>(null);
  const hasMessages = messages.length > 0 || Boolean(current?.has_more || current?.has_newer);
  const home = !hasMessages && !creationOpen;
  useTeamIndex(current?.id||'',current?.meta.team_space_required&&!active?current.updated_at:undefined);
  const teams=useTeamActions();
  const team=teams.directory.items.find(t=>t.key===current?.meta.team_project_key||t.private?.some(row=>row.id===current?.id));
  const [answer,shareAnswer]=useState('');
  const [teamPicker,chooseTeamFile]=useState(false);
  useEffect(()=>{shareAnswer('');chooseTeamFile(false);},[current?.id,teams.account]);
  const personalHome = !embedded&&home && !current?.meta.team_space_required && current?.meta.workspace_source !== 'team_space';
  useEffect(() => {
    if (!personalHome || route !== 'chat') host.set('home:open', false);
  }, [personalHome, route, host]);
  const chatVisible = !workspaceExpanded || workspaceView.selected === 'conversation';
  const inChat = route === 'chat' && !loading && chatVisible;
  const serviceAlert = serviceError && <div className="service-error" role="alert">
    <strong>本地服务异常</strong><span>{serviceError}</span>
    <button onClick={() => void call('app.reconnect').catch(failure => setServiceError(failure.message))}>重新连接</button>
    <button onClick={() => void call('app.logs')}>查看诊断日志</button>
  </div>;
  const usageAvailable = usageOpen && route === 'chat' && !loading && hasMessages;
  const showUsage = usageAvailable && chatVisible && !workspaceOpen;
  const closeHistory = useCallback((restoreFocus = false) => {
    setShowHistory(false);
    if (restoreFocus) historyTrigger.current?.focus({preventScroll: true});
  }, []);
  useEffect(() => {closeHistory();}, [route, current?.id, hasMessages, chatVisible, closeHistory]);
  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!viewport || !hasMessages || !chatVisible) return;
    const follow = () => {
      if (nearBottom.current) alignTail();
      else alignReading();
    };
    follow();
    // The side-by-side layout can reflow the message list without any new messages.
    const observer = new ResizeObserver(follow);
    observer.observe(viewport);
    const list=viewport.querySelector(".messages");if(list)observer.observe(list);
    return () => observer.disconnect();
  }, [route, loading, current?.id, hasMessages, chatVisible, showUsage, scroll, nearBottom]);
  useEffect(() => {
    if (!showHistory) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!historyPanel.current?.contains(target) && !historyTrigger.current?.contains(target) && !usageTrigger.current?.contains(target)) closeHistory();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        closeHistory(true);
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [showHistory, closeHistory]);
  useSyncExternalStore(registry.subscribe,registry.snapshot);
  const usageToolbar = registry.resolve('toolbar','chat')[0]?.extension;
  const activeRunId = current?.run?.status === 'running' ? current.run.id : undefined;
  const computerCalls = useMemo(() => new EventSelection(e => e.type === 'tool_call' &&
    ['computer_windows','computer_observe','computer_action'].includes(e.data?.name)), [current?.id]);
  const usingComputer = activeRunId && computerCalls.read(events).some(event => event.run_id === activeRunId);
  const parallelSelection=useMemo(()=>new EventSelection(e=>e.type==='observability' && e.data?.type==='parallel_tool_subcall'),[current?.id]);
  const parallelEvents=parallelSelection.read(events);
  const parallelProgress=useMemo(()=>parallelSubcallProgress(parallelEvents),[parallelEvents]);
  const groups = useMemo(() => messageGroups(messages, questions), [messages, questions]);
  const cid = current?.id || '';
  const turns=useTurnPresentation(cid,groups,events,current?.run,interaction?.request_id);
  const {activeGroup,stoppedGroup,userStopped,runLabel}=turns;
  const mediaKey = host.sessionKey('media_tasks', cid);
  // Video placement depends on tool identities. Appending text to a reply keeps these anchors stable.
  const mediaAnchors = JSON.stringify(groups.flatMap(group => group.messages.flatMap(message => {
    const calls=(message.tool_calls || []).filter(call=>(call.function?.name || call.name)==='media_create').map(call=>call.id);
    if(!calls.length && !(message.role==='tool' && (message.meta?.tool_name==='media_create' || message.result_obj?.task_id)))return [];
    return [[group.id,message.meta?.turn_id || message.meta?.ui_turn_id,calls,message.tool_call_id,message.result_obj?.task_id]];
  })));
  const readVideos = useMemo(() => readVideoTaskLayout(host, cid, groups), [host, cid, mediaAnchors]);
  const videoLayout = useSyncExternalStore(useCallback(listener => host.subscribe(mediaKey, listener), [host, mediaKey]), readVideos);
  const openChatFile = !videoLayout.files.size ? onMessageFile : (path: string) => {
    const owner = videoLayout.files.get(videoPathKey(path, current?.meta.workspace_dir || current?.meta.workspace_path));
    if (!owner) {onMessageFile(path); return;}
    if (!owner.groupId) {
      setWorkspaceOpen(true);
      changeWorkspace({selected: 'tasks', tasksPinned: true, tasksOpen: false,
        task: {...workspaceView.task, section: 'calls', callId: undefined, agentId: undefined, runId: undefined}});
    }
    host.set(host.sessionKey('videoPreview:' + owner.taskId, cid), owner.path);
  };
  const reviewTask = activeReview(current?.reviews || [], current?.run, current?.id || '');
  const failedRun = !active && !userStopped && current?.run?.error ? current.run : undefined;
  const contextRecovery = useMemo(() => failedRun && contextRecoveryForRun(events, failedRun.id), [events, failedRun]);
  const adjustTarget = contextRecovery === 'increase_target' && settings?.context_policy.enabled
    && settings.context_policy.target_tokens < 1_000_000;
  const layout = useRef<HTMLDivElement>(null);
  const [, setSettingsTab] = useHostField('management:tab:settings', () => localStorage.getItem('management:tab:settings') || 'appearance');
  const rowActions = useRef({openChatFile, finishInteraction, openFileHistory, loadConversation, goRoute, error});
  rowActions.current = {openChatFile, finishInteraction, openFileHistory, loadConversation, goRoute, error};
  const rowHandlers = useMemo(() => ({
    configureMedia: () => void rowActions.current.goRoute('multimedia'),
    file: (path:string) => rowActions.current.openChatFile(path),
    done: (id:string) => rowActions.current.finishInteraction(cid,id),
    history: (files:TurnFile[],selected?:string) => void rowActions.current.openFileHistory(files,selected),
    retry: () => void rowActions.current.loadConversation(cid,true).catch(e=>rowActions.current.error(e.message)),
  }), [cid]);
  const mediaProps=useMemo(()=>({cid, configured:settings?.media_capabilities || [],openFile:onMessageFile,
    configure:rowHandlers.configureMedia}),[cid,settings?.media_capabilities,onMessageFile,rowHandlers]);
  const videoCards = (ids: string[] | undefined, visible = true, heading = false) => ids?.length
    ? <Suspense fallback={null}><VideoTasks {...mediaProps} ids={ids} visible={visible} heading={heading} videoFiles={videoLayout.files}/></Suspense>
    : undefined;
  const videoRows=useMemo(()=>new Map(Array.from(videoLayout.groups,([group,ids])=>
    [group,videoCards(ids,chatVisible)])),[videoLayout,mediaProps,chatVisible]);
  async function useEnterpriseCapability(item: EnterpriseCapability) {
    const cid = await ensureConversation();
    if (selectedId.current !== cid) return;
    const chat = conversationAt(host, cid);
    if (item.kind === 'expert') {
      const model = enterpriseExpertModel(item, chat, settings);
      await preferences({conversation_agent: {id: item.selection_key, name: item.name}, ...(model ? {selected_model_id: model} : {})}, cid);
    } else {
      const skills = chat?.meta.selected_skill_names ?? chat?.view?.selectedSkills ?? [];
      await preferences({selected_skill_names: [...new Set([...skills, item.selection_key])]}, cid);
    }
    if (selectedId.current === cid) {
      await goRoute('chat');
      requestAnimationFrame(() => {if (selectedId.current === cid) composer.current?.focus();});
    }
  }
  function finishInteraction(conversationId: string, requestId: string) {
    host.set<{request_id: string} | null>(host.sessionKey('interaction', conversationId),
      pending => pending?.request_id === requestId ? null : pending);
  }
  function openUsage(view: UsageView) {
    if (workspaceOpen) closeWorkspace();
    setUsageView(view);
    setUsageOpen(true);
    closeHistory();
  }
  function closeUsage() {
    setUsageOpen(false);
    usageTrigger.current?.focus({preventScroll: true});
  }
  function toggleUsage() {
    if (showUsage) closeUsage();
    else openUsage(usageOpen ? usageView : 'overview');
  }
  function continueTask() {
    if (!current) return;
    const entry = drafts.get(current.id);
    if (!entry.value.text.trim() && !entry.value.attachments.length && !entry.pending) {
      setDraft('请继续上一轮未完成的任务。先核对已经生成的文件与完成的操作，保留有效结果，避免重复已完成的操作。');
      if (contextRecovery) void send(current.id);
    }
    composer.current?.focus();
  }
  function closeWorkspace() {
    setWorkspaceOpen(false);
    setWorkspaceExpanded(false);
  }
  async function toggleWorkspace() {
    if (workspaceOpen) {closeWorkspace(); return;}
    try {await ensureConversation(); setWorkspaceOpen(true); void refreshFiles(); void refreshChanges();}
    catch (failure) {error((failure as Error).message);}
  }
  function resizeWorkspace(clientX: number) {
    const box = layout.current?.getBoundingClientRect();
    if (!box) return;
    const width = Math.max(Math.min(280, box.width), box.right - clientX);
    if (width >= box.width - 80) {setWorkspaceExpanded(true); return;}
    setWorkspaceExpanded(false); changeWorkspace({width: Math.min(95, width / box.width * 100)});
  }
const fileTools = editor && current && <>{editor.file.payload.untitled?<input className="draft-file-name" aria-label="文稿文件名" value={editor.file.name} onChange={event=>setEditors(previous=>previous.map(item=>item.file.path===editor.file.path?{...item,file:{...item.file,name:event.target.value}}:item))}/>:editor.file.payload.preview_kind==='office_native'?null:<span title={editor.file.path}>{editor.file.name}</span>}
  {!showingDiff&&<FileToolbarControls/>}
  {!showingDiff && !editor.file.payload.read_only && editor.text !== editor.saved && (!editor.file.payload.untitled || editor.text.trim()) && <button className="primary" onClick={() => void saveEditor(editor.file.path).catch(failure => error(failure.message))}>保存</button>}
  {!showingDiff && editor.file.payload.recovery_available && editor.text !== editor.saved && <button className="primary" onClick={() => void saveCopy()}>保存恢复副本</button>}
  {!showingDiff && editor.file.payload.office_family && <button className="secondary" onClick={() => void call<string>('file.external', {conversation_id:current.id,path:editor.file.path}).then(message => {if(message)error(message);}).catch(failure => error(failure.message))}>打开应用编辑</button>}
  {(fileChange || showingDiff) && <button className="secondary" onClick={() => setEditors(previous => previous.map(item =>
    item.file.path === editor.file.path ? {...item, showChanges: !showingDiff} : item
  ))}><FileDiff size={14} aria-hidden="true"/>{showingDiff ? '隐藏更改' : '显示更改'}</button>}
  <MoreActions key={editor.file.id} editorMenu={!showingDiff} label="更多文件操作" actions={editor.file.payload.untitled?[]:[
    ['在资源管理器中打开', Folder, () => call('file.reveal', {conversation_id:current.id,path:editor.file.path})],
    ...(!creationOpen&&!showingDiff&&!current.meta.team_space_required&&current.meta.workspace_source!=='team_space'
      &&/\.(csv|tsv|xlsx)$/i.test(editor.file.path)&&registry.inventory.modes?.some(mode=>mode.mode==='creation'&&mode.enabled)
      ? [['做成看板',Folder,()=>enterCreation('options',editor.file.path)]] as MenuAction[] : []),
    ['复制路径', Copy, () => call('clipboard.write', {text:editor.file.path})],
    ...(!showingDiff && !editor.file.payload.office_family ? [['用本机应用打开', ExternalLink, async () => {const message=await call<string>('file.external', {conversation_id:current.id,path:editor.file.path});if(message)throw Error(message);}]] as MenuAction[] : []),
    ...(showingDiff ? [['刷新变更', RefreshCw, () => refreshChanges()]] : [['重新载入文件', RefreshCw, reloadFile]]) as MenuAction[],
  ]} error={error}/></>;

return <div className={`app-shell ${sidebar&&!embedded ? '' : 'sidebar-hidden'}`}>
    {!embedded && <ModelSetup/>}
    {sidebar&&!embedded&&!creationOpen && <Sidebar teams={teams} tasksRef={sidebarTasks}
      chooseApp={project=>apps.setDialog({kind:'project',project})}
      projectApp={project=>({
        defaultName:apps.defaultApp(project)?.name, linked:apps.linked(project).length>0,
        open:()=>void apps.run(()=>apps.enterProject(project)),
      })}
      apps={apps.list.some(app=>app.pinned) ? <SidebarApps/> : undefined} confirm={confirm} account={account} conversations={conversations} supplemental={sidebarConversations} layout={sidebarLayout} toolsRef={sidebarTools} onLayoutAction={changeSidebar} onError={error} projects={settings?.projects || []} selected={current?.id || ''} route={route} running={runningConversations}
      onSelect={id => {
        const row=conversations.find(chat=>chat.id===id)||sidebarConversations.find(chat=>chat.id===id);
        if(row?.meta.workbench_app_id||row?.meta.creation_session)void apps.run(()=>apps.selectChat(row));else void switchConversation(id);
      }} onNew={async (workspace, groupId) => {
        const project=workspace&&settings?.projects.find(p=>pathKey(p.path)===pathKey(workspace));
        if(project&&!groupId)await apps.newChat(project);
        else await newConversation(workspace, undefined, groupId).catch(failure => error(failure.message));
      }}
      onUpdateDetails={() => void openSettings('update')} onAppearanceSettings={() => void openSettings('appearance')}
      onRoute={next => void goRoute(next)} onProject={() => void addProject()}
      onProjectAction={(action, project) => void projectAction(action, project)} onAction={(action, item) => void conversationAction(action, item)} onMore={moreConversations} hasMore={hasMoreConversations}/>}
    <BrowserNavigation.Provider value={browserNavigation}>
    <main style={{'--workspace-width': (workspaceView.width || 46) + '%'} as React.CSSProperties} className={`main-shell ${route === 'chat' && workspaceOpen ? 'chat-workspace' : ''} ${workspaceExpanded && route === 'chat' ? 'workspace-expanded' : ''}`}><header className="app-header"><div className="header-title">{route !== 'chat' && <button className="back-link" onClick={() => void goRoute('chat')}><ArrowLeft size={16}/>返回聊天</button>}
      {route === 'chat' && current && historyOrigin === current.id && <button className="back-link" onClick={() => {
        host.set('management:tab:favorites','schedule_history');void goRoute('favorites');
      }}><ArrowLeft size={16}/>返回运行记录</button>}
      {route === 'chat' && current && historyBack?.to === current.id && <button className="back-link" onClick={()=>{
        if (historyBack.from===current.id) {
          setHistoryBack(null);
          setWorkspaceExpanded(false);
          if(historyBack.message)void jumpHistory(historyBack.message);
        } else void switchConversation(historyBack.from);
      }}><ArrowLeft size={16}/>返回原聊天</button>}
      {route === 'chat' ? rename ? <input autoFocus value={title} onChange={e => setTitle(e.target.value)} onBlur={() => setRename(false)} onKeyDown={async e => { if (e.key === 'Escape') setRename(false); if (e.key === 'Enter' && current) { await call('conversation.rename', { conversation_id: current.id, title }); setCurrent({ ...current, title }); await refreshList(); setRename(false); } }}/> : <button className="title-button" title="点击修改标题" onClick={() => { if (current) { setTitle(current.title); setRename(true); } }}>{current?.has_messages || current?.messages?.length ? current.title : ''}</button> : <h1 className="sr-only">{managementNames[route] || '插件与工作台'}</h1>}
      {route === 'chat' && current?.meta.sidebar_visibility === 'schedule_only' && <button className="secondary" onClick={() => {
        void call('conversation.promote_sidebar', {conversation_id:current.id}).catch(reason => error(reason.message));
      }}>加入侧栏</button>}
      </div><div className="header-actions">{themeCandidate && !creationOpen && <button className="toolbar-button" title="查看 AI 主题候选" onClick={async () => {try {const value = await call('themes.preview'); setThemeCandidate(value.preview); if (value.preview) setThemePreview(value);} catch (failure) {error((failure as Error).message);}}}><Sparkles size={16}/>主题预览</button>}
      {route === 'chat' && <div className="chat-header-tools" role="group" aria-label="聊天工具">
        {usingComputer && activeRunId && <DesktopControl key={activeRunId} cid={cid} run={activeRunId} error={error}/>}
        {personalHome && <button type="button" className="toolbar-button" aria-haspopup="dialog" onClick={() => host.set('home:open', true)}>
          <SlidersHorizontal size={15}/>定制首页</button>}
        {hasMessages && <button ref={historyTrigger} className="icon-button" aria-label="历史提问"
          aria-haspopup="dialog" aria-expanded={showHistory} onClick={() => setShowHistory(!showHistory)}>
          <History size={16} aria-hidden="true"/>
        </button>}
        {hasMessages && settings && (usageToolbar?.showRate
          ? <UsageToolbarButton key={current?.id} iconOnly events={events} activeRunId={activeRunId} showRate
            open={showUsage} panelId={usagePanelId} buttonRef={usageTrigger} onClick={toggleUsage}/>
          : <button ref={usageTrigger} className="icon-button" aria-label="用量统计" aria-controls={showUsage ? usagePanelId : undefined}
            aria-expanded={showUsage} onClick={toggleUsage}><ChartColumn size={16} aria-hidden="true"/></button>)}
        <button className="icon-button" aria-label="工作区" aria-expanded={workspaceOpen}
          onClick={() => void toggleWorkspace()}><PanelRight size={16} aria-hidden="true"/></button>
      </div>}
      </div></header>
      {route === 'chat' && settings && showHistory && <div className="header-popovers" ref={historyPanel}>
      <section className="history-popover" role="dialog" aria-label="历史提问">
        <div className="navigator-heading"><strong>历史提问</strong><button autoFocus className="icon-button"
          aria-label="关闭历史提问" onClick={() => closeHistory(true)}><X size={15}/></button></div>
        <div>{directoryItems.map(item => <button key={item.id} onClick={() => {
          closeHistory(true);void jumpHistory(item.id);
        }}>{item.text || '查看提问'}</button>)}</div>
        {directory.before!=null && <button className="secondary" onClick={()=>void readDirectory(current!.id,directory.before!)}>更早的提问</button>}
      </section></div>}
      {!inChat && serviceAlert}
      <PluginSlot kind="page" target={route}>
      {loading ? <div className="loading"><LoaderCircle size={23} className="spin"/><p>正在打开你的工作台…</p></div>
      : route==='chat' && openError ? <div className="loading" role="alert">
        <strong>聊天未能完整打开</strong><p>{openError}</p>
        <button className="secondary" onClick={()=>void switchConversation(selectedId.current)}>重新打开聊天</button>
      </div> : route === 'chat' ? <div ref={layout} className={`work-layout ${workspaceOpen ? 'with-workspace' : ''} ${workspaceExpanded ? 'expanded' : ''}`}>
        <section className={`conversation ${hasMessages ? '' : 'home-conversation'} ${home ? 'workbench-home' : ''}`} style={chatVisible ? undefined : {display:'none'}}>
        {inChat && serviceAlert}
        {!serviceError && projectionError && <div className="service-error" role="alert">
          <span>{projectionError}</span>
          <button onClick={rowHandlers.retry}>重试</button>
          <button onClick={() => void call('app.logs')}>查看诊断日志</button>
        </div>}
        <div className={hasMessages ? 'chat-layout' : 'chat-empty-layout'}>
        {usageAvailable && settings && <div className="usage-dock" hidden={!showUsage}><Usage
          key={current?.id}
          id={usagePanelId} cid={cid} revision={current?.meta.history_save_revision}
          events={events}
          activeRunId={activeRunId}
          turnId={current?.run?.id}
          messages={current?.render_messages || current?.messages}
          hasMoreHistory={current?.has_more}
          settings={settings}
          view={usageView}
          onView={setUsageView}
          onClose={closeUsage}
          onOpenFile={onMessageFile}
          onSave={async target => setSettings(await call('settings.context', {target_tokens: target}))}
        /></div>}
        {(current?.has_newer || !following) && <button className="history-latest" onClick={returnToLatest}>回到最新</button>}
        <div className="message-scroll chat-reading-content" ref={scroll} onScroll={event=>{
          const el=event.currentTarget, remaining=el.scrollHeight-el.scrollTop-el.clientHeight;
          if (!trackReading(!current?.has_newer && remaining<120)) return;
          if(!olderLoading && el.scrollHeight>el.clientHeight) {
            if(el.scrollTop<el.clientHeight*.6 && current?.has_more)void pageHistory('older');
            else if(remaining<el.clientHeight*.6 && current?.has_newer)void pageHistory('newer');
          }
        }}>
          {!hasMessages ? <div className="welcome">{embedded?<h2>{apps.activeProject?.name||apps.active?.name}</h2>:personalHome ? <HomeWorkspace/> : home ? <h2>{team?.name||'今天，想一起完成什么？'}</h2> : <>
            <h2>想做个什么？</h2>
          </>}</div> : <div className="messages">
{current?.has_more && <button className="load-history" disabled={olderLoading} onClick={() => void loadOlder()}>{olderLoading ? <LoaderCircle size={14} className="spin"/> : <ChevronDown size={14}/>}更早的消息</button>}
<ShareAnswer.Provider value={team&&editable(team)?shareAnswer:null}>
{groups.map((group,index) => { const message = group.messages[0]; return <WindowRow key={cid+':'+group.id} id={message.id}
      source={message.meta?.ui_source_message_id || message.id} position={current?.message_positions?.[message.meta?.ui_source_message_id || message.id]} run={message.meta?.turn_id || message.meta?.ui_turn_id} virtual={groups.length>32 && group.id!==activeGroup} eager={index>=groups.length-5}>
      {historyEdit?.conversationId === current?.id && historyEdit?.prepared.message.id === message.id ? <div className="message-edit-container" key={message.id}><HistoryEditor openFile={path => void openFile(path)} conversationId={historyEdit.conversationId} prepared={historyEdit.prepared} onClose={() => setHistoryEdit(null)} onError={error} submit={async value => {
      return drafts.submit(historyEdit.conversationId, {...value,
        model_id: current?.meta.selected_model_id || settings?.selected_model_id, consume_draft: false,
        rewrite: {hash: historyEdit.prepared.hash, revision: historyEdit.prepared.revision, message_id: historyEdit.prepared.message.id}});
    }} onSaved={() => {
      if(selectedId.current!==historyEdit.conversationId)return;
      setHistoryUndo(null);
      void jumpHistory();
      setHistoryEdit(null); void refreshList();
    }}/></div> : group.assistant ? <AssistantTurn reviewTask={group.id === activeGroup ? reviewTask : undefined} {...turns.forGroup(group)}
      key={cid + ':' + group.id} questions={group.questions} parallelProgress={group.messages.some(m => m.tool_calls?.some(call => call.function?.name === "parallel_tools" || call.name === "parallel_tools")) ? parallelProgress : undefined}
      onInteractionDone={rowHandlers.done}
      onHistory={rowHandlers.history}
      onHistoryRetry={rowHandlers.retry}
      messages={group.messages} cid={current!.id} onAction={onMessageAction} onFile={rowHandlers.file} openChat={openChat}
      videoFiles={videoLayout.files.size ? videoLayout.files : undefined} videoTasks={videoRows.get(group.id)}/>
      : <MessageBubble key={current!.id + ':' + message.id} cid={current!.id} message={message} active={active} onAction={onMessageAction} onFile={onMessageFile}/>}</WindowRow>;}) }</ShareAnswer.Provider>
            {current?.has_newer && <button className="load-history" disabled={olderLoading} onClick={()=>void pageHistory('newer',true)}>较新的消息</button>}
            {videoLayout.hasOtherTasks && <Suspense fallback={null}><ChatMediaTasks key={cid} {...mediaProps}/></Suspense>}
            {active && !current?.has_newer && !activeGroup && (reviewTask ? <GenerationTaskStatus task={reviewTask} statusLabel={runLabel} waiting={current?.run?.status === 'queued'}/> : <RunStatus label={runLabel}/>)}
            {userStopped && !stoppedGroup && <RunStatus label="已停止"/>}
            {failedRun && <div className="run-error" data-failed-run={failedRun.id}>
              <span>{failedRun.status === 'interrupted' ? '任务意外中断' : '这次任务未完成'}</span>
              <p>{adjustTarget ? '已保存聊天和已有内容。可在用量详情中把下次目标调到 1M，再继续这个任务。'
                : contextRecovery === 'new_chat' ? '当前内容超过模型可用长度，聊天已保留。可以新建聊天，或减少本次材料后再试。'
                : contextRecovery ? '聊天和已有内容已保留。' : runErrorSummary(failedRun.error)}</p>
              <details onToggle={event => {
                if (event.currentTarget.open && failedRun.status === 'failed') resolveTaskNotice(failedRun.conversation_id, failedRun.id);
              }}><summary>查看具体原因</summary><pre>{failedRun.error}</pre></details>
              <div className="button-row">
                {adjustTarget ? <button className="secondary" onClick={() => openUsage('details')}>打开用量详情</button>
                  : contextRecovery !== 'new_chat' && <button className="secondary" disabled={sending} onClick={continueTask}>继续这个任务</button>}
                {contextRecovery && !adjustTarget && <button className="secondary"
                  onClick={() => void newConversation(current?.meta.workspace_dir).catch(failure => error(failure.message))}>新建聊天</button>}
              </div>
            </div>}
            </div>}
        </div>
        <div className="composer-container">
          {current?.meta.team_space_required&&<div className="team-private">
            <button disabled={!team} onClick={()=>team&&void teams.open({id:team.id})}><Users className="team-symbol" size={15}/>{team?.name||'团队项目暂不可用'}</button>
            <span><LockKeyhole size={12}/>仅自己可见</span>
            {team&&<button title="引用项目资料" aria-label="引用项目资料" onClick={()=>chooseTeamFile(true)}><Files size={15}/></button>}
          </div>}
          {team&&teamPicker&&<Suspense fallback={null}><TeamFilePicker team={team} close={()=>chooseTeamFile(false)}
            pick={ref=>{
              if(selectedId.current!==current?.id)return;
              const path='team-file:'+JSON.stringify(ref);
              const before=drafts.get(current.id).value;
              drafts.change(current.id,{...before,attachments:[...before.attachments.filter(f=>f.team?.revision_id!==ref.revision_id),
                  {name:ref.name,path,size:0,team:ref}]});
              chooseTeamFile(false);void openFile(path);
            }}/></Suspense>}
          {team&&answer&&<Suspense fallback={null}><TeamEditor team={team} item={{kind:'result',answer}} close={()=>shareAnswer('')}
            saved={()=>{shareAnswer('');teams.refresh();setNotice({text:'已分享到「'+team.name+'」。',conversationId:current!.id});}}/></Suspense>}
<DraftRecovery pending={drafts.needsRecovery(selectedId.current)} busy={sending} recover={retry => void recoverSend(retry)}/>
          {current?.meta.ppt_agent_mode && <p className="muted" role="status">PPT 助手已下线，历史与文件保留。后续消息将通过普通对话处理。</p>}
          <Composer openChat={openChat} drafts={drafts} useAction={usePluginAction} modes={registry.inventory.modes} creation={creationOpen && Boolean(current?.meta.creation_session)} enterCreation={embedded&&apps.active?()=>apps.run(()=>apps.design(apps.active)):enterCreation} exitCreation={exitCreation} conversation={current} conversations={conversations} settings={settings} text={draft} setText={setDraft} attachments={attachments} setAttachments={setAttachments} skills={selectedSkills} active={active} sending={sending} textarea={composer} ensureConversation={ensureConversation} preferences={preferences} send={send} stop={stop} attach={attach} browseLibrary={browseLibrary} openFile={path => void openFile(path).catch(error)} route={async next => {if (next === 'settings') setSettingsTab('models'); await goRoute(next);}} error={error}
            home={home}
            setupModel={() => host.set('setup:open', true)}
            selectModel={async id => {await preferences({selected_model_id: id}); setSettings(await call('settings.select_model', {model_id: id}));}}
            permission={async enabled => {setSettings(await call('settings.permission', {enabled}));}}/>
          {personalHome && <HomeComposerFooter key={current?.id} conversation={current} projects={settings?.projects || []}
            disabled={!settings || active || sending || drafts.needsRecovery(selectedId.current)}
            selectProject={async project => {await newConversation(project?.path, selectedId.current);}}
            onOpenChange={setProjectMenuOpen} createProject={() => addProject()}
            startPrompt={text => {
              if (!draft.endsWith(text)) setDraft(draft.trim() ? draft + '\n\n' + text : text);
              composer.current?.focus();
            }}
            enterCreation={registry.inventory.modes?.some(mode => mode.mode === 'creation' && mode.enabled)
              ? () => void enterCreation().catch(failure => error(failure.message)) : undefined}/>}
        </div>
        </div>
        </section>
        {workspaceOpen && current && <div className="workspace-divider" role="separator" tabIndex={0} aria-label="调整工作区宽度" aria-orientation="vertical" aria-valuemin={25} aria-valuemax={100} aria-valuenow={workspaceExpanded ? 100 : workspaceView.width || 46} onPointerDown={event => {event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);}} onPointerMove={event => {if (event.currentTarget.hasPointerCapture(event.pointerId)) resizeWorkspace(event.clientX);}} onPointerUp={event => event.currentTarget.releasePointerCapture(event.pointerId)} onKeyDown={event => {if (['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) {event.preventDefault(); if (event.key === 'End') setWorkspaceExpanded(true); else {setWorkspaceExpanded(false); changeWorkspace({width: event.key === 'Home' ? 46 : Math.max(25, Math.min(95, (workspaceExpanded ? 100 : workspaceView.width || 46) + (event.key === 'ArrowLeft' ? 5 : -5)))});}}}}/>}
        {workspaceOpen && current && <PluginSlot kind="panel" target="workspace" scope={{conversationId:current.id}}><Workspace sideControls={{openSource:onMessageAction,focusMain:()=>composer.current?.focus(),drafts,send,stop:stopRun,sources:conversations,promoted:id=>setNotice({text:'已移入左侧栏',conversationId:id})}} key={current.id} conversation={current} value={workspaceView} change={value => {if (selectedId.current === current.id) changeWorkspace(value);}} expanded={workspaceExpanded} expand={() => setWorkspaceExpanded(!workspaceExpanded)} close={closeWorkspace} obscured={Boolean(homeEditor || taskOverlay || taskTransfer || projectDialog || projectMenuOpen || showHistory || ask || historyEdit || teamPicker || showSkills || pluginPreview || themePreview || creationOpen && creationTab!=='design')} dark={theme === 'dark'} editors={editors} fileTree={fileTree} preserve={saveView} openReview={openReview} registerEditorFlush={registerEditorFlush} selectFile={activateFile} openFile={openFile} closeFile={closeEditor} refreshFiles={refreshFiles} createDocument={createDocument}
          canViewChanges={Boolean(changes?.repository || workspaceChanges?.error)} openChanges={() => void openChanges()}
          videoTasks={videoCards(videoLayout.unplaced, true, true)}
          historyContent={workspaceView.fileHistory && <FileHistoryPanel cid={current.id} {...workspaceView.fileHistory}
            select={selected => changeWorkspace({fileHistory: {...workspaceView.fileHistory!, selected}})} openFile={onMessageFile}/>}
          changesContent={<ChangesPanel cid={current.id} primary={current.meta.workspace_roots?.length > 1 ? current.meta.workspace_dir : undefined} read={workspaceChanges} selection={selectedChange} select={selectChange}
            openFile={path => void openFile(path, false, true)} refresh={refreshChanges} error={error}/>}
          error={error} confirm={confirm} libraryContent={<Suspense fallback={<div className="loading">正在打开资料库…</div>}><Library scope={'workspace:' + current.id} onError={error} confirm={confirm} projectsKey={JSON.stringify(settings?.projects || [])} onReference={(source, items) => addLibraryReference(source, items, current.id)}/></Suspense>} fileContent={<FileToolbarProvider key={current.id}>
          {editor && showingDiff && <div className="workspace-file-changes">
            <div className="file-toolbar">{fileTools}</div>
            {fileChange && changes ? <WorkspaceDiff key={fileChange.absolute_path} cid={current.id} file={fileChange} snapshot={changes} refresh={refreshChanges}/>
              : <p className="workspace-diff-empty" role="status">{workspaceChanges?.error || (workspaceChanges?.pending ? '正在读取变更…' : '此文件没有更改。')}</p>}
          </div>}
          <div className="workspace-file-editor" hidden={showingDiff}>
          {editor && !["preview", "html"].includes(editor.file.payload.kind) && <div className="file-toolbar">{!showingDiff && fileTools}</div>}
          {editor && fileChanged && <div className="file-update-notice" role="status">文件已更新<button className="text-link" onClick={() => void reloadFile()}>刷新</button></div>}
          {editor?.file.payload.recovery_available && editor.text !== editor.saved && <div className="file-update-notice" role="status">上次未保存的编辑已恢复。请保存恢复副本，再用本机应用继续编辑。</div>}
          {editor && (editor.file.conflict || editor.file.unavailable) && <div className="run-error">原文件已变化或暂时无法打开。当前编辑仍保留，可以复制内容或<button className="secondary" onClick={() => void saveCopy()}>另存副本</button>。</div>}
          {editor ? <PluginSlot kind="editor" target={editor.file.payload.editor_target || editor.file.payload.kind} scope={{conversationId:current?.id,filePath:editor.file.path}}><NativePreviewCache files={editors.filter(item=>item.file.payload.preview_kind==='office_native').map(item=>item.file)} selected={editor.file.payload.preview_kind==='office_native'&&!showingDiff?editor.file.path:''} cid={current.id} toolbar={fileTools} register={registerEditorFlush}/>{editor.file.payload.preview_kind==='office_native'?null:(['preview', 'html'].includes(editor.file.payload.kind) ? <FilePreview key={editor.file.path} cid={current!.id} toolbar={!showingDiff && fileTools} file={editor.file} text={editor.text} change={text => changeEditor(editor.file.path, text)} register={registerEditorFlush}/> : editor.file.payload.kind === 'sheet' ? <SpreadsheetWorkspace key={editor.file.id} cid={current!.id} file={editor.file} text={editor.text} onChange={text => changeEditor(editor.file.path, text)} error={error} register={registerEditorFlush}/> : editor.file.payload.kind !== 'text' ? <OfficeEditor key={editor.file.id} file={editor.file} text={editor.text} onChange={text => changeEditor(editor.file.path, text)} error={error} register={registerEditorFlush}/> : <Suspense fallback={<div className="loading">正在载入编辑器…</div>}><CodeEditor key={current.id + ":" + editor.file.path} cid={current.id} file={editor.file} text={editor.text} saved={editor.saved} change={text => changeEditor(editor.file.path,text)} save={async () => {await saveEditor(editor.file.path);}}/></Suspense> )}</PluginSlot> : <div className="empty-workspace">选择一个文件开始查看。</div>}
          </div>
        </FileToolbarProvider>}/></PluginSlot>}

      </div> : route==='project'&&apps.pageProject?<ProjectPage key={apps.pageProject.path} project={apps.pageProject}/> : <Suspense fallback={<div className="loading"><LoaderCircle className="spin"/>正在载入…</div>}><Management returnToChat={()=>void goRoute('chat')} key={route} route={route} settings={settings} updateSettings={setSettings} openConversation={(id,fromHistory) => void switchConversation(id,undefined,fromHistory)} onError={error} confirm={confirm} registerLeave={registerLeave}
        onReference={addLibraryReference} useEnterpriseCapability={useEnterpriseCapability} openEnterpriseAccount={() => goRoute('enterprise')}/></Suspense>}
      </PluginSlot>
    </main>
    </BrowserNavigation.Provider>

    {historyUndo && <div className="undo-toast" role="status"><span>历史已更新</span><button onClick={async () => {
      try { const value = await call<Conversation>('history.undo', { conversation_id: historyUndo.conversationId, undo: historyUndo.token, receipt_only:true });
        if (selectedId.current !== value.id)return;
        await jumpHistory();
        setHistoryUndo(null); await refreshList();
      } catch (failure) { error((failure as Error).message); }
    }}>撤销</button><button aria-label="关闭撤销提示" onClick={() => setHistoryUndo(null)}><X size={14}/></button></div>}

  </div>;

}

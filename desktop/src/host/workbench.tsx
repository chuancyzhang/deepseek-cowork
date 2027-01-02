import {appScope} from '../projects';
import {useCallback,useEffect,useLayoutEffect,useRef,useState,useMemo} from 'react';
import type {Attachment,Conversation,FileSession,HostEvent,Message,Plugin,ProjectAction,ProjectRecord,Run,RuntimeEvent,Settings,SidebarMethod,SidebarSnapshot,WorkspaceChangeList,WorkspaceChangeRead} from '../types';
import type {LibrarySelection} from '../management/libraryCatalog';
import type {UsageView} from '../Usage';
import {EventSelection,MessageProjection,mergeWindowEvents,isActive,mergeEvents,unwrapEvents,messageText,interactionRecords,messageGroups,type HistorySource,type HistoryBack,type ProjectionIssue} from '../runtime';
import {Drafts,type Draft} from '../drafts';
import {activeReview, reviewId, mergeReviews, type ReviewSummary} from '../reviews';
import {emptyPlan,noteVersion} from '../plugins/creation/designPlan';
import {emptyWorkspace,restoreWorkspace,type WorkspaceView} from '../Workspace';
import {captureReadingAnchor,readingTarget,type ReadingAnchor} from '../HistoryWindow';
import {newSideTab,showSideTab} from '../sideChats';
import {themeStyle} from '../theme';
const call = <T = any,>(method: string, params?: any) => window.cowork.call<T>(method, params);
const releaseNativePreview=(file:FileSession)=>{if(file.payload.native_snapshot)void call('file.release_preview',{url:file.payload.url}).catch(error=>console.warn('native_preview_release_failed',error.message));};
type Ask = { title: string; detail: string; choices: string[]; resolve: (index: number) => void };
type Editor = { file: FileSession; text: string; saved: string; plugin: Plugin; showChanges?: boolean };
type ProjectForm = {kind: 'create'; openChat: boolean} | {kind: 'edit'; project: ProjectRecord};

const workspaceDirectory = (conversation: Conversation): string => conversation.meta.workspace_dir || conversation.meta.workspace_path || '';
const usageOpenKey = 'usage:open';

import {useHost,useHostField,useSessionField,useConversation} from './context';
import {conversationAt,receiveConversation,receiveEvents,receiveRun,presentOpenedBrowser} from './conversations';
import {useDraft} from './draftState';
import {SaveCoordinator} from './saveCoordinator';
import {stateLog, WorkspaceSaves} from './workspaceSaves';
import {noticeForEvent, resolveTaskNotice, type TaskTarget} from './taskNotices';
import {currentBrand} from '../branding';
export function useWorkbenchController() {
  const host = useHost();
  const [selectedConversationId] = useHostField('navigation:selected', '');
  const saves = host.get('saveCoordinator', () => new SaveCoordinator());

  const [settings, setSettings] = useHostField<Settings | null>('settings', null);
  const [conversations, setConversations] = useHostField<Conversation[]>('conversations', []);
  const [sidebarSnapshot, setSidebarSnapshot] = useHostField<SidebarSnapshot | null>('sidebar:layout', null);
  const [sidebarConversations, setSidebarConversations] = useHostField<Conversation[]>('sidebar:conversations', []);
  const [hasMoreConversations, setHasMoreConversations] = useHostField('hasMoreConversations', false);
  const [runs] = useHostField<Record<string,Run>>('runs', {});
  const runningConversations = useMemo(() => new Set(Object.values(runs).filter(run => isActive(run.status)).map(run => run.conversation_id)), [runs]);
  const [current, setCurrent] = useConversation();
  const [liveEvents] = useHostField<RuntimeEvent[]>(current?.has_newer
    ? 'history:idle-events' : host.sessionKey('events',selectedConversationId), []);
  const setEvents=useCallback((update:RuntimeEvent[] | ((events:RuntimeEvent[])=>RuntimeEvent[]))=>
    host.set(host.sessionKey('events'), update),[host]);
  const historicalEvents=useMemo(()=>unwrapEvents(current?.events || []),[current?.events]);
  const events=current?.has_newer ? historicalEvents : liveEvents;
  const [route, setRoute] = useHostField('navigation:route', 'chat');
  const [creationOpen, setCreationOpen] = useSessionField('creationOpen', false);
  const [creationTab, setCreationTab] = useSessionField('creationTab', 'design');
  const [creationScope, setCreationScope] = useSessionField('creationScope', '整个界面');
  const [loading, setLoading] = useHostField('loading', true);
  const [bootstrap,setBootstrap] = useState<{ready:boolean;error?:string}>({ready:false});
  const [serviceError, setServiceError] = useHostField('serviceError', '');
  const [syncingReview, setSyncingReview] = useState('');
  const [notice, setNotice] = useState<string | {text:string; conversationId:string}>('');
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 6000); return () => clearTimeout(timer); }, [notice]);
  useEffect(() => { setNotice(''); }, [current?.id, route]);
  const [drafts] = useState(() => new Drafts(call, localStorage));
  const draftEntry = useDraft(drafts, selectedConversationId);
  const draft = draftEntry.value.text, attachments = draftEntry.value.attachments;
  const [sending, setSending] = useSessionField('sending', false);
  const [query, setQuery] = useState('');
  const [sidebar, setSidebar] = useState(true);
  const [projectDialog, setProjectDialog] = useState<ProjectForm | null>(null);
  const [workspaceOpen, setWorkspaceOpen] = useSessionField('workspaceOpen', false);
  const [workspaceExpanded, setWorkspaceExpanded] = useSessionField('workspaceExpanded', false);
  const [workspaceView, setWorkspaceView] = useSessionField<WorkspaceView>('workspaceView', emptyWorkspace);
  const changeWorkspace = useCallback((value: Partial<WorkspaceView>) => setWorkspaceView(previous => ({...previous, ...value})), []);
  const [fileTree, setFileTree] = useSessionField<any>('fileTree', { files: [] });
  const [changeRead] = useSessionField<WorkspaceChangeRead | null>('workspaceChanges', null);
  const directory = current ? workspaceDirectory(current) : '';
  const workspaceChanges = changeRead?.directory === directory ? changeRead : null;
  const refreshChanges = useCallback(async (id = host.get('navigation:selected', '')) => {
    if (!id || id !== host.get('navigation:selected', '')) return;
    const conversation = conversationAt(host, id);
    if (!conversation) return;
    const key = host.sessionKey('workspaceChanges', id), directory = workspaceDirectory(conversation);
    const previous = host.get<WorkspaceChangeRead | null>(key, null);
    const pending: WorkspaceChangeRead = {directory, data: previous?.directory === directory ? previous.data : undefined, pending: true};
    host.set(key, pending);
    const finish = (result: WorkspaceChangeRead) => {
      const latest = conversationAt(host, id);
      if (latest && workspaceDirectory(latest) === directory && host.get(key, null) === pending) host.set(key, result);
    };
    try { finish({directory, data: await call<WorkspaceChangeList>('workspace.changes', {conversation_id: id})}); }
    catch (failure) { finish({directory, data: pending.data, error: (failure as Error).message}); }
  }, [host]);
  const [editors, setEditors] = useSessionField<Editor[]>('editors', []);
  const [activeFile, setActiveFile] = useSessionField('activeFile', '');
  const [fileChanged, setFileChanged] = useState(false);
  const [interaction, setInteraction] = useSessionField<any>('interaction', null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [historyEdit, setHistoryEdit] = useState<{ conversationId: string; prepared: any } | null>(null);
  const [historyUndo, setHistoryUndo] = useState<{ conversationId: string; token: string } | null>(null);
  const [olderLoading, setOlderLoading] = useState(false);
  const paging = useRef(0);
  const pages = useRef<Conversation[]>([]);
  const restoreAnchor = useRef<ReadingAnchor|null>(null);
  const steadyAnchor = useRef<typeof restoreAnchor.current>(null);
  const alignedTop = useRef<number | null>(null);
  const pageError = useRef('');
  const [pluginPreview, setPluginPreview] = useSessionField<Plugin | null>('pluginPreview',null);
  const [themeCandidate, setThemeCandidate] = useState<any>(null), [themePreview, setThemePreview] = useState<any>(null);
  const [previewText, setPreviewText] = useState('# 让想法成为成果\n\n这里是独立的预览内容。\n\n## 今天的工作\n\n- 整理资料\n- 写下结论\n\n**继续完善。**');
  const [usageOpen, updateUsageOpen] = useState(() => {
    try { return localStorage.getItem(usageOpenKey) === 'true'; }
    catch { return false; }
  });
  const [usageView, setUsageView] = useSessionField<UsageView>('usageView', 'overview');
  const [skills, setSkills] = useState<any[]>([]);
  const selectedSkills: string[] = current?.meta.selected_skill_names ?? current?.view?.selectedSkills ?? [];
  const [showSkills, setShowSkills] = useState(false);
  const [modelForm, setModelForm] = useState({ name: 'DeepSeek', base_url: 'https://api.deepseek.com', model_name: 'deepseek-chat', api_key: '', provider_type: 'openai', api_protocol: 'chat_completions' });
  const [formBusy, setFormBusy] = useState(false);
  const [rename, setRename] = useState(false);
  const [title, setTitle] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const highlightRow = useRef('');
  const nearBottom = useRef(true);
  const [following,setFollowingState]=useState(true);
  function setFollowing(value:boolean) {
    if (value) {
      restoreAnchor.current=null;
      steadyAnchor.current=null;
      alignedTop.current=null;
    }
    nearBottom.current=value;
    setFollowingState(value);
  }
  const lastFollowTop=useRef<number | null>(null);
  function alignTail() {
    const el=scroll.current;
    if(!el || !el.clientHeight)return;
    el.scrollTop=el.scrollHeight;
    lastFollowTop.current=el.scrollTop;
  }
  function returnToLatest() {
    if(stateRef.current.current?.has_newer){void jumpHistory();return;}
    setFollowing(true);
    alignTail();
  }
  const pendingReveal = useRef<TaskTarget | null>(null);
  const [readyToReveal, setReadyToReveal] = useState<TaskTarget | null>(null);
  const visibleChat = loading||route!=='chat'?'':workspaceOpen&&workspaceView.selected.startsWith('side:')?workspaceView.selected.slice(5)
    :!workspaceExpanded||workspaceView.selected==='conversation'?current?.id||'':'';
  useEffect(() => {
    void call('task.visible_chat', {conversationId:visibleChat}).catch(reason => console.warn('task_visible_chat_failed', reason.message));
  }, [visibleChat]);
  const composer = useRef<HTMLTextAreaElement>(null);
  const selectedId = useMemo(() => host.ref<string>('navigation:selected', ''), [host]);
  const loadGeneration = useRef(0);
  const opening = useRef<{id:string; ready:Promise<void>; refresh?:Promise<void>; jump?:string} | null>(null);
  const navigation = useRef(0);
  const newChatPending = useRef(false);
  const draftRef = {get current() {return drafts.get(selectedId.current).value;}};
  const editorsRef = host.ref<Editor[]>(() => host.sessionKey('editors'), []);
  const editorFlush = useRef(new Map<string, () => Promise<string>>());
  const editorSaves = useRef(new Map<string, Promise<any>>());
  const registerEditorFlush = useCallback((path: string, flush?: () => Promise<string>) => { if (flush) editorFlush.current.set(path, flush); else editorFlush.current.delete(path); }, []);
  const stateRef = {get current() {return {
    current:conversationAt(host,selectedId.current), settings:host.get<Settings|null>('settings',null),
    workspaceOpen:host.get<boolean>(host.sessionKey('workspaceOpen'),false), activeFile:host.get<string>(host.sessionKey('activeFile'),''),
    selectedSkills:conversationAt(host,selectedId.current)?.meta.selected_skill_names ?? conversationAt(host,selectedId.current)?.view?.selectedSkills ?? [], workspaceView:host.get<WorkspaceView>(host.sessionKey('workspaceView'),emptyWorkspace),
  };}};
  const pendingSteering = useRef(new Map<string,{id:string;signature:string}>());
  const closePending = useRef(false);
  const [workspaceSaves] = useState(()=>new WorkspaceSaves(call,id=>{
    if(selectedId.current===id)setNotice('未能记住这次界面布局，仍可继续聊天。');
  }));
  const theme = settings?.theme || 'light';
  const leaveManagement = useRef<() => Promise<boolean>>(async () => true);
  const registerLeave = useCallback((callback: () => Promise<boolean>) => { leaveManagement.current = callback; }, []);
  const active = isActive(current?.run?.status);
  useEffect(() => {
    if (route === 'chat' && !active && !loading && !serviceError && current?.id) void refreshChanges(current.id);
  }, [route, active, loading, serviceError, current?.id, directory, refreshChanges]);
  useEffect(() => {
    setFileChanged(false);
    if (!activeFile || !current?.id || !workspaceOpen) return;
    let alive = true;
    const check = async () => {
      const item = editorsRef.current.find(item => item.file.path === activeFile);
      if (!item || item.file.unavailable || item.file.payload.untitled) return;
      try { const result = await call('file.describe', {conversation_id: current.id, path: activeFile}); if (alive) setFileChanged(result.fingerprint !== item.file.fingerprint); }
      catch { if (alive) setFileChanged(true); }
    };
    const timer = setInterval(() => void check(), 5000);
    return () => {alive = false; clearInterval(timer);};
  }, [activeFile, current?.id, workspaceOpen]);
  const error = useCallback((message: string) => setNotice(message), []);
  const setUsageOpen = useCallback((open: boolean) => {
    updateUsageOpen(open);
    try { localStorage.setItem(usageOpenKey, String(open)); }
    catch { error('用量浮窗开关暂未保存，当前窗口仍保留选择。'); }
  }, [error]);
  const confirm = useCallback((title: string, detail: string, choices: string[]) => new Promise<number>(resolve => setAsk({ title, detail, choices, resolve })), []);

  function applyDraft(value: Draft) {
    try { drafts.change(selectedId.current, value); }
    catch { error('本机未能保留输入，请先复制文字并检查可用空间。'); }
  }
  function importInput(id:string, initial:Conversation['initial_input']) {
    try {drafts.importInput(id,initial);}
    catch {error('输入已恢复到界面，本机未能保存。请先复制文字并检查可用空间。');}
  }
  function setDraft(text: string) { applyDraft({ ...draftRef.current, text }); }
  function setAttachments(value: Attachment[] | ((previous: Attachment[]) => Attachment[])) {
    applyDraft({ ...draftRef.current, attachments: typeof value === 'function' ? value(draftRef.current.attachments) : value });
  }

  const listRefresh = useRef(0);
  const receiveSidebar = useCallback((snapshot?: SidebarSnapshot) => {
    if (snapshot) setSidebarSnapshot(previous => !previous || snapshot.revision > previous.revision ? snapshot : previous);
  }, [setSidebarSnapshot]);
  const refreshList = useCallback(async () => {
    const generation = ++listRefresh.current;
    const result = await call<{ conversations: Conversation[]; sidebar: SidebarSnapshot; sidebar_conversations: Conversation[] }>('conversation.list', { sidebar: true });
    if (generation !== listRefresh.current) return;
    const page = draftSummaries(result.conversations);
    setConversations(previous => [...page, ...previous.slice(500).filter(item => !page.some(next => next.id === item.id))]);
    setSidebarConversations(draftSummaries(result.sidebar_conversations));
    receiveSidebar(result.sidebar);
    setHasMoreConversations(page.length === 500);
    return result;
  }, [receiveSidebar]);

  async function changeSidebar(method: SidebarMethod, params: unknown) {
    const snapshot = await call<SidebarSnapshot>(method, params);
    receiveSidebar(snapshot);
    return snapshot.value;
  }
  async function moreConversations() {
    try {
      const page = draftSummaries(await call<Conversation[]>('conversation.list', { offset: conversations.length }));
      setConversations(previous => [...previous, ...page.filter(item => !previous.some(current => current.id === item.id))]);
      setHasMoreConversations(page.length === 500);
    } catch (failure) { error((failure as Error).message); }
  }
  function readingAnchor() {
    const viewport = scroll.current;
    return viewport?.clientHeight ? captureReadingAnchor(viewport) : restoreAnchor.current || steadyAnchor.current;
  }
  function alignReading() {
    const anchor=restoreAnchor.current || steadyAnchor.current, viewport=scroll.current;
    if(!anchor || !viewport?.clientHeight || nearBottom.current)return;
    const row=viewport.querySelector<HTMLElement>('[data-window-id="'+CSS.escape(anchor.id)+'"]');
    if(!row)return;
    const item=readingTarget(row,anchor);
    const top=viewport.getBoundingClientRect().top;
    if (!item && !restoreAnchor.current) {
      // A disclosure was closed. Keep the position chosen by ProcessScrollAnchor
      // instead of applying an offset from the removed content to its parent.
      steadyAnchor.current=captureReadingAnchor(viewport);
      alignedTop.current=viewport.scrollTop;
      return;
    }
    const bounds=(item || row).getBoundingClientRect();
    // A placeholder can itself be the anchor during fast scrolling. Only
    // postpone applying the offset if it belongs to a child yet to mount.
    const awaitingChild=item?.hasAttribute('data-placeholder') &&
      (item===row ? anchor.owner!=null || anchor.block!=null : anchor.start!=null);
    let delta=bounds.top-top-(item && !awaitingChild ? anchor.offset : 0);
    if (!item && !anchor.owner && anchor.block!=null) {
      // Older views stored only a local block offset. Use their saved pixel
      // position only when it still belongs to this row.
      const saved=stateRef.current.current?.view?.scrollTop;
      const relative=saved-viewport.scrollTop-delta;
      if (relative>=0 && relative<bounds.height) delta+=relative;
    }
    if(Math.abs(delta)>.5)viewport.scrollTop+=delta;
    alignedTop.current=viewport.scrollTop;
    if (awaitingChild) return;
    if (highlightRow.current === anchor.id && !row.hasAttribute('data-placeholder')) {
      highlightRow.current='';
      (item || row).animate([{backgroundColor:'var(--hover)'},{backgroundColor:'transparent'}],{duration:1800});
    }
    steadyAnchor.current=item ? anchor : captureReadingAnchor(viewport);
    restoreAnchor.current=null;
  }
  function trackReading(atBottom:boolean) {
    const viewport=scroll.current;
    if (!viewport?.clientHeight) return false;
    // Chromium can round scrollTop on zoom and emit scroll before ResizeObserver.
    // That rounding and our own compensations must not start following or paging.
    const unchanged=(top:number|null)=>top!==null && Math.abs(viewport.scrollTop-top)<1;
    if (unchanged(alignedTop.current)) return false;
    // Virtual rows may grow between a programmatic scroll and its scroll event.
    if(!atBottom && !current?.has_newer && nearBottom.current && unchanged(lastFollowTop.current)) {
      alignTail();return false;
    }
    restoreAnchor.current=null;
    setFollowing(atBottom);
    if(!atBottom) {
      steadyAnchor.current=readingAnchor();
      alignedTop.current=viewport.scrollTop;
    }
    return true;
  }
  useLayoutEffect(alignReading,[current,loading]);
  async function readDisplayPage(id:string, options:Record<string,unknown>) {
    const key=host.sessionKey('windowReads',id);
    host.set<number>(key,n=>(n || 0)+1);
    try {
      return await call<Conversation>('conversation.get',{conversation_id:id,display_window:true,...options});
    } finally {host.set<number>(key,n=>n-1);}
  }
  async function pageHistory(direction:'older'|'newer', manual=false) {
    const chat = stateRef.current.current, id = chat?.id;
    if (!chat || !id || opening.current || paging.current || (direction==='older' ? !chat.has_more : !chat.has_newer)) return;
    // Reflow in the old viewport must not supersede an in-flight history jump.
    if (!manual && host.get<number>(host.sessionKey('windowReads',id),0)) return;
    const cursor = direction==='older' ? {before:chat.before} : {after:chat.after};
    const key = id+direction+JSON.stringify(cursor);
    if (pageError.current===key && !manual) return;
    const generation = ++loadGeneration.current;
    paging.current=generation; setOlderLoading(true);
    try {
      const page = await readDisplayPage(id,cursor);
      if (generation!==loadGeneration.current || selectedId.current!==id || !page.messages?.length) return;
      const viewport=scroll.current, anchor=readingAnchor();
      const cached=pages.current;
      const previousPages=cached[0]?.id===id && cached[0]?.meta.history_save_revision===chat.meta.history_save_revision
        ? cached : [chat];
      const next = direction==='older' ? [page,...previousPages] : [...previousPages,page];
      const size = (p:Conversation) => (p.messages || []).reduce((n,m)=>n+
        (typeof m.content==='string'?m.content.length:0)+(m.reasoning_content?.length || 0),0);
      let chars=next.reduce((n,p)=>n+size(p),0);
      while (next.length>2 && (next.length>3 || chars>2_000_000)) {
        const far = direction==='older' ? next.at(-1)! : next[0];
        const selected=window.getSelection();
        if(selected && !selected.isCollapsed && selected.rangeCount && viewport?.contains(selected.anchorNode))break;
        const pinned = [document.activeElement, window.getSelection()?.anchorNode?.parentElement,
          window.getSelection()?.focusNode?.parentElement, viewport?.querySelector('.inline-history-editor'),viewport?.querySelector('.interaction[data-notice-request]'),...(viewport?.querySelectorAll('iframe') || []),
          ...Array.from(viewport?.querySelectorAll<HTMLMediaElement>('video,audio') || []).filter(el=>!el.paused)];
        if (pinned.some(el=>{const row=el?.closest<HTMLElement>('[data-window-id]');return row && far.message_positions?.[row.dataset.windowId!] != null;})) break;
        chars-=size(far);
        if(direction==='older')next.pop(); else next.shift();
      }
      pages.current=next;
      const first=next[0],last=next.at(-1)!;
      const messages = next.flatMap(p=>p.messages || []);
      const latest = stateRef.current.current;
      if (!latest || latest.id!==id) return;
      const historyEvents=next.reduce((all,p)=>mergeEvents(all,unwrapEvents(p.events || [])),[] as RuntimeEvent[]);
      restoreAnchor.current=anchor;
      setFollowing(false);
      setCurrent({...latest,messages,render_messages:next.flatMap(p=>p.render_messages || p.messages || []),
        message_positions:Object.assign({},...next.map(p=>p.message_positions)),ledger_start:first.ledger_start,
        media_tasks:page.media_tasks, before:first.before,after:last.after,has_more:first.has_more,has_newer:last.has_newer,events:historyEvents});
      setEvents(previous=>last.has_newer ? historyEvents : mergeWindowEvents(historyEvents,
        previous.filter(event=>event.run_id===latest.run?.id)));
      pageError.current='';
    } catch (failure) {if(generation===loadGeneration.current){pageError.current=key;error((failure as Error).message);}}
    finally {if(paging.current===generation){paging.current=0;setOlderLoading(false);}}
  }
  const loadOlder = () => pageHistory('older',true);
  async function jumpHistory(messageId?:string) {
    const id=selectedId.current;
    if (!id) return;
    // Resume following only when loadConversation has installed the latest page.
    if (messageId) setFollowing(false);
    try {await loadConversation(id,true,messageId || 'latest');} catch(failure){error((failure as Error).message);}
  }
  function draftSummaries(items: Conversation[]) {
    return items.map(item => {
      const entry = drafts.recovery(item.id);
      if (!entry?.initialized || item.has_messages || item.meta.manual_title) return item;
      if (!entry.value.text.trim() && !entry.value.attachments.length) return {...item, display_title:item.title};
      return {...item, has_content:true, display_title: '未发送 · ' +
        (entry.value.text.trim().slice(0,32) || entry.value.attachments[0]?.name || item.title)};
    });
  }
  function openReview(review: string, cid = selectedId.current) {
    if (!cid) return;
    host.set<WorkspaceView>(host.sessionKey('workspaceView', cid), previous => {
      const view = previous || emptyWorkspace();
      const reviews=host.get<ReviewSummary[]>(host.sessionKey('reviews',cid),[]);
      const shortcuts=new Set(reviews.filter(item=>item.from_answer).map(item=>item.id));
      // Only the visible tab changes. Each draft and its edits stay with its own reply.
      const open=(view.reviewOpen || []).filter(id=>id!==review && !(shortcuts.has(review)&&shortcuts.has(id)));
      return {...view, selected:'review:' + review, reviewOpen:[...open,review], reviewClosed:(view.reviewClosed || []).filter(id=>id!==review)};
    });
    host.set(host.sessionKey('workspaceOpen', cid), true);
  }
  const messageActionRef = useRef<(action: string, message: Message) => Promise<void>>(async () => {});
  const agentNavigationSequence = useRef(0);
  const fileActionRef = useRef<(path: string) => Promise<void>>(async () => {});
  const onMessageAction = useCallback((action: string, message: Message) => { void messageActionRef.current(action, message); }, []);
  const onMessageFile = useCallback((path: string) => { void fileActionRef.current(path); }, []);
  messageActionRef.current = async (action, message) => {
    const id = selectedId.current;
    const navigationSequence = ++agentNavigationSequence.current;
    if(action==='browser'){
      const source=message.meta?.browser_cid,tab=message.meta?.browser_tab;
      const {workspaceOpen:wasOpen,workspaceView:{selected}}=stateRef.current;
      const current=()=>selectedId.current===id && agentNavigationSequence.current===navigationSequence &&
        stateRef.current.workspaceOpen===wasOpen && stateRef.current.workspaceView.selected===selected && host.get('navigation:route','chat')==='chat';
      try {
        const {tabs}=await call('workbench.list',{conversation_id:id,include_side_chats:true});
        if(!current())return;
        if(!tabs.some((t:any)=>t.id===tab && t.kind==='web' && (t.conversation_id||id)===source))
          throw Error('这个网页已关闭，仍可查看原操作详情。');
        if(selected.startsWith('review:')||selected.startsWith('side-review:'))await saveView(id);
        if(!current())return;
        await call('workbench.activate',{conversation_id:source,tab_id:tab});
        if(current()){
          setWorkspaceOpen(true);
          changeWorkspace({selected:'workbench:'+tab});
        }
      }catch(failure){if(current())error((failure as Error).message)}
      return;
    }
    if (action === 'history-source') {
      const ref:HistorySource=message.meta?.history_source;
      await switchConversation(ref.conversation_id,{kind:'history',ref,origin:message.meta?.origin_chat,
        message:message.meta?.ui_source_message_id || message.id});
      return;
    }
    if(action==='main-latest'){await jumpHistory();return;}
    if(action==='peer'){
      const peer=message.meta?.peer_id;
      if(peer)await switchConversation(peer,{kind:'link', origin:id});
      return;
    }
    if(action==='side'){if(stateRef.current.current?.meta.team_space_required){error('团队空间暂不支持侧边聊天。');return}newSideTab(host,id,message.id);return}
    if (action === 'tool' && reviewId(message.result_obj || message.content)) {openReview(reviewId(message.result_obj || message.content)!); return;}
    if (action === 'tool') { setWorkspaceOpen(true); changeWorkspace({selected: 'tasks', tasksPinned: true, tasksOpen: false, task: {...stateRef.current.workspaceView.task, section: 'calls', callId: message.tool_call_id, runId: message.meta?.request_id || message.meta?.turn_id || message.meta?.ui_turn_id, agentId: undefined}}); return; }
    if (action === 'agent') {
      try {
        const target = message.meta?.ui_agent_target;
        let agentId: string | undefined;
        if (target) {
          const agents = await call<any[]>('agent.list', {conversation_id:id});
          const matches = agents.filter(agent=>agent.id === target || agent.name === target);
          const agent = matches.find(agent=>agent.id === target) || (matches.length === 1 ? matches[0] : undefined);
          if (!agent) throw Error('无法定位这个子任务，请从子任务列表查看。');
          agentId = agent.id;
        }
        if (selectedId.current !== id || agentNavigationSequence.current !== navigationSequence) return;
        setWorkspaceOpen(true); changeWorkspace({selected:'agents',agentsOpen:true,agents:{...stateRef.current.workspaceView.agents,section:'agents',agentId,callId:undefined,runId:undefined}});
      } catch (failure) {if (selectedId.current === id && agentNavigationSequence.current === navigationSequence) error((failure as Error).message);}
      return;
    }
    try {
      if (action.startsWith('office:') || action === 'skill' || action === 'task') {
        const [kind,format]=action.split(':');
        await saveView(id);
        const review = await call<ReviewSummary>('reviews.create', {conversation_id:id,kind,format,message_id:message.id,start:true});
        const {id:draftId,kind:draftKind,title,format:extension,status,revision,source_message_id,run_id,from_answer}=review;
        host.set<ReviewSummary[]>(host.sessionKey('reviews',id),previous=>mergeReviews(previous||[],[
          {id:draftId,kind:draftKind,title,format:extension,status,revision,source_message_id,run_id,from_answer}
        ]));
        if (selectedId.current === id && agentNavigationSequence.current===navigationSequence) openReview(review.id, id);
        return;
      }
      if (!['branch', 'edit', 'retry', 'delete'].includes(action)) return;
      await saveDraft(); await saveView();
      if (action === 'branch') {
        const result = await call<Conversation>('conversation.branch', { conversation_id: id, message_id: message.id });
        await refreshList(); await switchConversation(result.id); return;
      }
      const prepared = await call('history.prepare', { conversation_id: id, message_id: message.id });
      if (selectedId.current !== id) return;
      if (action === 'edit') { setHistoryEdit({ conversationId: id, prepared }); return; }
      const retry = action === 'retry';
      if (await confirm(retry ? '从这里重新生成？' : '删除此处及后续对话？', retry
        ? '将替换这一轮回答及后续对话。已生成的文件会保留，重新生成可能再次执行工具。'
        : `将移除此处及后续 ${prepared.downstream} 条消息。工作目录中的文件会保留。`, ['取消', retry ? '替换并重新生成' : '删除']) !== 1) return;
      if (retry) {
        const source = prepared.source_user;
        const result = await drafts.submit(id, { text: source.meta?.display_content ?? source.content,
          attachments: source.meta?.desktop_attachments || (source.meta?.user_added_files || []).map((path: string) => ({ path, name: path.split(/[\\/]/).pop() })),
          model_id: stateRef.current.current?.meta.selected_model_id || stateRef.current.settings?.selected_model_id,
          consume_draft: false,
          rewrite: { hash: prepared.hash, revision: prepared.revision, message_id: prepared.rewrite_message_id } });
        if (result.undo) setHistoryUndo({ conversationId: id, token: result.undo });
        if(selectedId.current===id)await loadConversation(id, true, 'latest');
      } else {
        const result = await call('history.delete', { conversation_id: id, receipt_only:true, message_id: message.id, guard: { hash: prepared.hash, revision: prepared.revision } });
        if(selectedId.current===id) {
          setHistoryUndo({conversationId:id, token:result.undo});
          await loadConversation(id,true,'latest');
        }
      }
    } catch (failure) { error((failure as Error).message); }
  };
  fileActionRef.current = openFile;
  function addProject(openChat = true) {
    setProjectDialog(previous => previous ?? {kind: 'create', openChat});
  }
  async function saveProject(name: string, path: string, roots: string[]) {
    if (!projectDialog) return;
    if (projectDialog.kind === 'edit') {
      const project = projectDialog.project;
      const projects = await call<ProjectRecord[]>('project.edit', {original_path: project.path, original_name: project.name, original_roots: project.workspace_roots || [project.path], name, path, workspace_roots: roots});
      setSettings(previous => previous && {...previous, projects});
      setProjectDialog(null);
      return;
    }
    const project = await call<ProjectRecord>('project.save', {name, path: path || undefined, workspace_roots: roots});
    setProjectDialog(null);
    try {
      setSettings(await call('settings.get'));
      if (projectDialog.openChat) await newConversation(project.path);
    } catch (failure) {
      error('项目已创建，打开时遇到问题：' + (failure as Error).message);
    }
  }
  async function conversationAction(action: string, item: Conversation) {
    try {
      if (action === 'rename') { await switchConversation(item.id); setTitle(item.title); setRename(true); return; }
      if(action==='delete'){
        const children=await call<{id:string}[]>('conversation.side_list',{conversation_id:item.id});
        const detail=(children.length?'同时移除 '+children.length+' 个侧边聊天，需要保留的可以先移入左侧栏。':'')+'可在归档中恢复，工作目录文件会保留。';
        if(await confirm('移到回收站？',detail,['取消','移到回收站'])!==1)return;
      }
      if (action === 'pin') {
        const pinned = !item.meta.pinned;
        await call('conversation.pin', { conversation_id: item.id, pinned });
        const update = (items: Conversation[]) => items.map(entry => entry.id === item.id ? { ...entry, meta: { ...entry.meta, pinned } } : entry);
        setConversations(update); setSidebarConversations(update);
        await refreshList();
        return;
      }
      await saveDraft(); await saveView();
      await call('conversation.' + action, { conversation_id: item.id });
      if (selectedId.current === item.id && ['archive', 'delete'].includes(action)) {
        navigation.current++;
        releaseWindow(item.id); setLoading(false);
        selectedId.current = ''; setCurrent(null); setEvents([]); setInteraction(null); setEditors([]); setActiveFile(''); setWorkspaceOpen(false);
        const state = await call('app.bootstrap');
        importInput('',state.initial_input);
      }
      await refreshList();
    } catch (failure) { error((failure as Error).message); }
  }
  async function projectAction(action: ProjectAction, project: ProjectRecord) {
    if (action === 'edit') {
      setProjectDialog(previous => previous ?? {kind: 'edit', project});
      return;
    }
    try {
      await call('project.' + action, { path: project.path });
      if (action === 'open_folder') return;
      setSettings(await call('settings.get'));
      setNotice(action === 'archive' ? '项目已归档，聊天和文件均保留。可在侧栏归档中恢复。' : '项目已恢复。');
    } catch (failure) { error((failure as Error).message); }
  }
  const saveDraft = useCallback((id = selectedId.current, value?: Draft) => {
    if (value) drafts.change(id, value);
    return drafts.save(id);
  }, []);
  function workspaceSnapshot(id:string, snapshots = new Map<string,string>()) {
    const field=<T,>(name:string,initial:T)=>host.get<T>(host.sessionKey(name,id),initial);
    const value = { creationOpen:field('creationOpen',false), creationTab:field('creationTab','design'), creationScope:field('creationScope','整个界面'), workspaceOpen: field('workspaceOpen',false), workspace: field('workspaceView',emptyWorkspace()),
      activeFile: field('activeFile',''), readingAnchor: id===selectedId.current ? (!nearBottom.current ? readingAnchor() : null) : field('readingAnchor',null),
      scrollTop: id===selectedId.current ? (nearBottom.current ? 0 : scroll.current?.scrollTop ?? field('scrollTop',0)) : field('scrollTop',0),
      editors: field<Editor[]>('editors',[]).map(editor => ({ path: editor.file.path, name:editor.file.name, untitled:Boolean(editor.file.payload.untitled), text: snapshots.get(editor.file.path) ?? editor.text, saved: editor.saved, fingerprint: editor.file.fingerprint })) };
    for (const [key,edit] of Object.entries(value.workspace.reviewEdits || {})) {
      const text=edit.filePath ? snapshots.get(edit.filePath) : undefined;
      if(text!==undefined && text!==edit.officeText)
        value.workspace={...value.workspace,reviewEdits:{...value.workspace.reviewEdits,[key]:{...edit,officeText:text}}};
    }
    return value;
  }
  const saveView = useCallback((id = selectedId.current) => workspaceSaves.save(id,async()=>{
    const snapshots = new Map<string,string>();
    if (selectedId.current===id) for (const [path,flush] of [...editorFlush.current]) {
      snapshots.set(path,await flush());
    }
    const value=workspaceSnapshot(id,snapshots);
    host.set(host.sessionKey('readingAnchor',id),value.readingAnchor);
    host.set(host.sessionKey('scrollTop',id),value.scrollTop);
    return value;
  }), [workspaceSaves]);
  async function refreshFiles(id = selectedId.current, path?: string) {
    if (!id) return;
    try { const result = await call('workspace.list', { conversation_id: id, path }); if (selectedId.current === id) setFileTree(result); }
    catch (failure) { if (selectedId.current === id) setFileTree((previous: any) => ({...previous, error: (failure as Error).message})); }
  }
  async function loadConversation(id: string, preserve = false, jump?:string) {
    if(selectedId.current!==id)return;
    const active=opening.current;
    if(preserve && active?.id===id) {
      // A burst of background events needs one fresh page after restoration.
      // Live deltas continue to enter receiveEvents throughout.
      if(jump)active.jump=jump;
      const generation=loadGeneration.current;
      if(!active.refresh) {
        stateLog('refresh_deferred',id,{generation});
        active.refresh=active.ready.then(()=>{
          if(generation===loadGeneration.current && selectedId.current===id)
            return readConversation(id,true,active.jump);
        });
      }
      return active.refresh;
    }
    if(preserve)return readConversation(id,true,jump);
    const issue=host.sessionKey('openError',id);
    host.set(issue,'');
    workspaceSaves.opening(id);
    const request={id,ready:readConversation(id,false,jump)};
    opening.current=request;
    const generation=loadGeneration.current;
    stateLog('opening',id,{generation});
    try {await request.ready;}
    catch(failure) {
      stateLog('open_failed',id,{generation,reason:(failure as Error).name});
      if(opening.current===request) {
        host.set(issue,(failure as Error).message);
        throw failure;
      }
    } finally {
      if(opening.current===request)opening.current=null;
    }
  }
  async function readConversation(id:string,preserve:boolean,jump?:string) {
    const target = pendingReveal.current;
    const prior = stateRef.current.current;
    function visibleAnchor() {
      if (!preserve || prior?.id!==id || nearBottom.current || jump || target) return null;
      const candidate=readingAnchor();
      return candidate && prior.message_positions?.[candidate.source || candidate.id]!=null ? candidate : null;
    }
    const anchored=visibleAnchor();
    const generation = ++loadGeneration.current;
    const location = target?.conversationId===id ? {} :
      jump && jump!=='latest' ? {around:jump} : anchored && (prior?.has_newer ||
        pages.current.at(-1)?.message_positions?.[anchored.source || anchored.id]==null) ? {around:anchored.source || anchored.id,restore_position:anchored.position} : {};
    const {initial_input, ...first} = await readDisplayPage(id,{activate:!preserve,...location});
    let value=first;
    if (selectedId.current !== id || generation !== loadGeneration.current) return;
    if(!preserve)importInput(id,initial_input);
    if(target?.conversationId===id && value.has_more &&
       !value.messages?.some(m=>m.meta?.turn_id===target.runId)) {
      value=await readDisplayPage(id,{around_run:target.runId});
      if(selectedId.current!==id || generation!==loadGeneration.current)return;
    }
    const saved = !preserve && !target && !jump && first.view?.readingAnchor;
    if (saved && value.message_positions?.[saved.source || saved.id]==null) {
      value=await readDisplayPage(id,{around:saved.source || saved.id,restore_position:saved.position ?? 0});
      if (selectedId.current !== id || generation !== loadGeneration.current) return;
    }
    // Paging and refresh return history only. Never replace the editor baseline
    // with a later history read or take an unobserved revision from it.
    value={...value,view:preserve?prior?.view:first.view};
    if(jump==="latest")setFollowing(true);
    pages.current=[value];
    // The request identified a page. The user may have moved while it loaded.
    restoreAnchor.current = saved || visibleAnchor();
    if (jump && jump!=='latest') {
      const reference=host.get<HistoryBack|null>('history:back',null);
      const isSource=reference?.to===id && reference.target===jump;
      // A final answer may share a virtual row with earlier tool calls. A
      // projected fragment may also have a different ID from its saved source.
      const groups=messageGroups(value.render_messages || value.messages || []);
      const matches=(m:Message)=>m.id===jump || m.meta?.ui_source_message_id===jump;
      const group=groups.find(g=>g.messages.some(matches));
      const message=group?.messages.find(matches);
      highlightRow.current=isSource && group ? group.id : '';
      restoreAnchor.current=group && message ? {id:group.id,source:jump,
        owner:isSource ? 'message:'+message.id : undefined,
        offset:isSource ? Math.min(220,(scroll.current?.clientHeight || 450)/2) : 0} : null;
      if(!group)error('已打开聊天，原消息已不可见。');
    }
    const anchor=restoreAnchor.current;
    if(anchor && !jump && value.message_positions?.[anchor.source || anchor.id]==null && anchor.position!=null) {
      const nearest=Object.entries(value.message_positions || {}).sort((a,b)=>Math.abs(a[1]-anchor.position!)-Math.abs(b[1]-anchor.position!))[0];
      restoreAnchor.current=nearest?{id:nearest[0],position:nearest[1],offset:0}:null;
    }
    if (restoreAnchor.current || value.has_newer) setFollowing(false);
    setCurrent(value);
    const snapshot=unwrapEvents(value.events || []);
    setEvents(previous=>value.has_newer ? snapshot : mergeWindowEvents(snapshot,previous.filter(event=>event.run_id===value.run?.id)));
    const pending = [...unwrapEvents(value.events || [])].reverse().find(event => event.type === 'interaction_request');
    const finished = pending && unwrapEvents(value.events || []).some(event => event.type === 'interaction_finished' && event.data?.request_id === pending.data?.request_id);
    if (!value.has_newer) setInteraction(isActive(value.run?.status) && !finished ? pending?.data || null : null);
    if (!preserve) {
      if(drafts.needsRecovery(id))await drafts.recoverSubmission(id).catch(failure=>{
        stateLog('receipt_failed',id,{reason:failure.name});
        if(selectedId.current===id)error('上一条消息的接收状态尚未确认，请在输入框上方核对。');
      });
      if (selectedId.current !== id || generation !== loadGeneration.current) return;
      const restored: Editor[] = [];
      const items=value.view?.editors || [];
      if(items.length) {
        const plugin = await call<Plugin>('plugins.load', { id: 'cowork.writing' });
        for (const item of items) {
          if(selectedId.current!==id || generation!==loadGeneration.current)break;
          if (item.untitled) {restored.push({file:{id:item.path,path:item.path,name:item.name || '未命名.md',fingerprint:'',payload:{kind:'text',editor_target:'markdown',language:'markdown',untitled:true}},text:item.text,saved:'',plugin});continue;}
          try {
            const dirty=item.text!==item.saved;
            const file = await call<FileSession>('file.open', {conversation_id:id,path:item.path,
              expected_fingerprint:dirty?item.fingerprint:undefined,recover_draft:dirty});
            const text=file.payload.text ?? file.payload.content ?? '';
            restored.push({file,text:dirty?item.text:text,saved:dirty?item.saved:text,plugin});
          }
          catch (failure) {
            if(selectedId.current!==id || generation!==loadGeneration.current)break;
            if(item.text===undefined) {error('有文件暂时无法重新打开，请从工作区重试。');continue;}
            restored.push({ file: { id: '', path: item.path, name: item.path.split(/[\\/]/).pop(), fingerprint: item.fingerprint, payload: { kind: 'text' }, unavailable: true }, text: item.text, saved: item.saved, plugin });
            error('有文件暂时无法重新打开，草稿仍可查看、复制或另存。' + (failure as Error).message);
          }
        }
      }
      if (selectedId.current !== id || generation !== loadGeneration.current) {restored.forEach(item=>releaseNativePreview(item.file));return;}
      setCreationOpen(value.view?.creationOpen ?? Boolean(value.meta.creation_session));
      setCreationTab(value.view?.creationTab || 'design'); setCreationScope(value.view?.creationScope || '整个界面');
      setWorkspaceOpen(Boolean(value.view?.workspaceOpen)); setWorkspaceView(restoreWorkspace(value.view?.workspace));
      editorsRef.current.forEach(item=>releaseNativePreview(item.file));
      setEditors(restored); setActiveFile(restored.find(e => e.file.path === value.view?.activeFile)?.file.path || restored[0]?.file.path || '');
      workspaceSaves.restore(id,first.view_revision,workspaceSnapshot(id));
      stateLog('restored',id,{generation,revision:first.view_revision,editors:restored.length});
      const legacyTop=!jump && value.view?.readingAnchor===undefined ? value.view?.scrollTop : 0;
      setFollowing(!jump && !pendingReveal.current && !saved && !legacyTop);
      if (!pendingReveal.current && !saved && legacyTop) requestAnimationFrame(() => {
        if (scroll.current && selectedId.current === id && !pendingReveal.current) scroll.current.scrollTop = value.view!.scrollTop;
      });
    }
    void refreshFiles(id);
  }
  function releaseWindow(id:string) {
    opening.current=null;
    loadGeneration.current++;
    const key=host.sessionKey('current',id);
    const previous=host.get<Conversation|null>(key,null);
    if(previous)host.set(key,{...previous,messages:[],render_messages:[],events:[],message_positions:{}});
    host.set(host.sessionKey('events',id),[]);
    host.values.delete(host.sessionKey('messageProjection',id));
    pages.current=[];restoreAnchor.current=null;steadyAnchor.current=null;
    alignedTop.current=null;lastFollowTop.current=null;
  }
  async function switchConversation(id: string, destination?: TaskTarget | {kind:'link';origin:string} | {kind:'history';ref:HistorySource;origin:string;message:string}, fromHistory = false, resolved=false, appSwitch=false) {
    const sequence=++navigation.current;
    const source=selectedId.current;
    const link=destination?.kind==='link' ? destination : undefined;
    const target=destination?.kind==='history'||destination?.kind==='link' ? undefined : destination;
    const citation=destination?.kind==='history' ? destination : undefined;
    const jump=citation?.ref.conversation_id===id ? citation.ref.message_id : undefined;
    if(id&&!resolved){
      try{
        const registry=host.get<import('../plugins/registry').PluginRegistry>('pluginRegistry');
        const project=registry?.activeProject;
        const activeApp=registry?.activeApp;
        const location=await call<{title?:string;owner_conversation_id?:string;archived:boolean;in_project?:boolean;independent?:boolean;workbench_app_id?:string}>('conversation.location',
          {conversation_id:id,chat_link:!!link,history_source:citation?.ref,...(project?{project_path:project.path}:{})});
        if(sequence!==navigation.current||activeApp!==registry?.activeApp||project!==registry?.activeProject)return;
        const legacy=registry?.inventory.apps?.find(a=>a.id===activeApp?.id)?.chatId;
        if(registry?.activeApp&&(project?!location.in_project:!location.independent||(location.workbench_app_id?location.workbench_app_id!==activeApp?.id:id!==legacy))){
          const app=registry.activeApp;
          await registry.leaveApp(saves,()=>registry.appChange('leave',app.id,{scope:appScope(project),chatId:selectedId.current}));
        }
        if(location.owner_conversation_id){
          if(location.archived){error('请先从归档中恢复所属对话。');return}
          const owner=location.owner_conversation_id;
          await switchConversation(owner,citation || link,fromHistory,true);
          if(selectedId.current===owner){
            showSideTab(host,owner,{id,title:location.title || citation?.ref.title || '侧边聊天',created:true});
            if(target?.kind==='failed')changeWorkspace({selected:'side-detail',sideDetail:{id,section:'calls',runId:target.runId}});
          }
          return;
        }
      }catch(failure){error((failure as Error).message);return}
    }
    if (!appSwitch && !await leaveManagement.current()) return;
    if(sequence!==navigation.current || source!==selectedId.current)return;
    host.set('history:origin',fromHistory?id:'');
    host.set<HistoryBack|null>('history:back',citation ? {to:id,from:citation.origin,message:citation.message,target:jump,
      side:jump ? undefined : citation.ref} : link && link.origin!==id ? {to:id,from:link.origin,message:''} : null);
    pendingReveal.current = target || null;
    setReadyToReveal(null);
    if (target) setFollowing(false);
    if (id === selectedId.current && (!id || opening.current || workspaceSaves.ready(id))) {
      setRoute('chat');
      if (jump) {
        setWorkspaceExpanded(false);
        await jumpHistory(jump);
      }
      if (target) {
        setWorkspaceExpanded(false);
        try {
          await loadConversation(id, true);
          if (pendingReveal.current === target) setReadyToReveal(target);
        } catch (failure) { pendingReveal.current = null; error((failure as Error).message); }
      }
      return;
    }
    try {
      await saveDraft(source); await saveView(source);
      if(sequence!==navigation.current || source!==selectedId.current)return;
      releaseWindow(source);
      selectedId.current = id; setLoading(true); setRoute('chat'); setInteraction(null); setEvents([]); setWorkspaceExpanded(false);
      if (!id && appSwitch) {
        setCurrent(null);setFollowing(true);
        return;
      }
      await loadConversation(id,false,jump);
      if (target && pendingReveal.current === target && selectedId.current === id) setReadyToReveal(target);
    } catch (failure) {
      if(appSwitch)throw failure;
      if(sequence===navigation.current) {
        pendingReveal.current=null;
        if(!host.get(host.sessionKey('openError',id),''))error((failure as Error).message);
      }
    } finally {if(!opening.current)setLoading(false);}
  }
  async function newConversation(workspace?: string, homeSource?: string, groupId?: string) {
    if(newChatPending.current)return;
    newChatPending.current=true;
    const sequence=++navigation.current;
    const origin = selectedId.current;
    stateLog('new_chat',origin,{sequence});
    try {return await createChat(origin,sequence,workspace,homeSource,groupId);}
    catch(failure) {
      stateLog('new_chat_failed',origin,{sequence,reason:(failure as Error).name});
      throw failure;
    } finally {newChatPending.current=false;}
  }
  async function createChat(sourceId:string,sequence:number,workspace?:string,homeSource?:string,groupId?:string) {
    const fromSameHome = () => sequence===navigation.current && selectedId.current===sourceId && (homeSource === undefined || (
      selectedId.current === homeSource && host.get('navigation:route', 'chat') === 'chat' &&
      !host.get(host.sessionKey('sending', homeSource), false) && !isActive(conversationAt(host, homeSource)?.run?.status)
    ));
    if (!await leaveManagement.current() || !fromSameHome()) return;
    pendingReveal.current = null;
    const blank = workspaceSaves.ready(sourceId) && stateRef.current.current;
    const sourceGroup = sidebarSnapshot?.value.chats[sourceId];
    const destinationGroup = groupId ?? (homeSource !== undefined ? sourceGroup : undefined);
    if (destinationGroup === sourceGroup && blank && !blank.meta.workbench_app_id && blank.meta.workspace_source==='chat' && !blank.meta.workspace_roots?.length && !blank.meta.creation_session && homeSource === undefined && !workspace && !blank.has_messages && !blank.messages?.length && !drafts.get(blank.id).pending && !blank.meta.manual_title && !blank.meta.has_file_changes && !blank.meta.conversation_agent && !blank.meta.selected_skill_names?.length && !blank.meta.knowledge_refs?.length && !blank.meta.conversation_refs?.length && blank.meta.mode !== 'grilling' && !editorsRef.current.length && !isActive(blank.run?.status)) {
      setRoute('chat'); composer.current?.focus(); return blank;
    }
    // Retrying failed local input writes and preserving changed work are
    // the only save barriers. An unopened workspace has no edits to export.
    await drafts.save(sourceId);
    if(workspaceSaves.ready(sourceId))await saveView(sourceId);
    if (!fromSameHome()) return;
    const priorEditors=editorsRef.current, priorWorkspace=stateRef.current.workspaceView;
    const value = await call<Conversation>('conversation.create',
      homeSource !== undefined && workspace ? {project_path: workspace} : {workspace_dir: workspace});
    if (destinationGroup) {
      if (!fromSameHome()) return;
      await changeSidebar('sidebar.move', {entry: {kind: 'chat', id: value.id}, group_id: destinationGroup});
    }
    if (!fromSameHome()) return;
    await drafts.carry(sourceId, value.id, async input => {
      const copied = input.attachments.length ? await call<Attachment[]>('workspace.attach', {
        conversation_id:value.id, paths:input.attachments.map(file => file.path),
      }) : [];
      if(copied.length!==input.attachments.length)throw Error('附件未完整复制，原输入仍保留。请重试。');
      // The editor remains interactive while creating a chat or copying files.
      if(fromSameHome() && workspaceSaves.ready(sourceId) &&
         (editorFlush.current.size || priorEditors!==editorsRef.current || priorWorkspace!==stateRef.current.workspaceView))
        await saveView(sourceId);
      if (!fromSameHome()) throw new Error('聊天已切换，原输入仍保留。');
      return {...input, attachments:copied.map((file,index) => ({...input.attachments[index], ...file, name:input.attachments[index].name}))};
    });
    if (!fromSameHome()) return;
    releaseWindow(sourceId);
    selectedId.current = value.id; setCurrent(value); setEvents([]);
    setEditors([]); setActiveFile(''); setWorkspaceView(emptyWorkspace());
    setWorkspaceOpen(false); setWorkspaceExpanded(false); setInteraction(null); setRoute('chat'); setFollowing(true);
    workspaceSaves.restore(value.id,value.view_revision,workspaceSnapshot(value.id));
    setLoading(false);
    stateLog('new_chat_ready',value.id,{sequence});
    await refreshList().catch(failure=>{
      stateLog('list_failed',value.id,{reason:failure.name});
      if(selectedId.current===value.id)error('聊天已新建，侧栏刷新失败。' + failure.message);
    });
    if(selectedId.current===value.id)composer.current?.focus();
    return value;
  }

  useEffect(() => {
    let mounted = true;
    call('app.bootstrap').then(async value => {
      if (!mounted) return;
      host.set('setup:newInstallation', Boolean(value.new_installation));
      setSettings(value.settings); setConversations(draftSummaries(value.conversations));
      setSidebarConversations(draftSummaries(value.sidebar_conversations || []));
      receiveSidebar(value.sidebar);
      setHasMoreConversations(value.conversations.length === 500);
      for(const run of value.active_runs)receiveRun(host,run,run.conversation_id);
      setBootstrap({ready:true});
      const id = window.history.state?.conversationId ?? value.update_conversation;
      if (!navigation.current && id && value.conversations.some((c: Conversation) => c.id === id && !c.meta.archived)) {
        selectedId.current = id;
        try {await loadConversation(id);}
        catch(failure) {
          if(mounted && !host.get(host.sessionKey('openError',id),''))setServiceError((failure as Error).message);
        }
      } else importInput('',value.initial_input);
      if(!opening.current)setLoading(false);
    }).catch(failure => {
      if (!mounted) return;
      setBootstrap({ready:false,error:failure.message || '工作台数据读取失败。'});
    });
    return () => { mounted = false; };
  }, []);
  useEffect(() => {
    if (!loading && !serviceError) window.history.replaceState({conversationId: selectedConversationId}, '');
  }, [loading, serviceError, selectedConversationId]);
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    let mounted = true, generation = 0;
    async function apply() {
      const request = ++generation;
      try { const inventory = await call('themes.list');
        if (!mounted || request !== generation) return;
        setThemeCandidate(inventory.preview);
        const mode = inventory.appearance.mode;
        const dark = mode === 'dark' || mode === 'system' && media.matches;
        const resolved = await call('themes.resolve', { dark });
        if (!mounted || request !== generation) return;
        setSettings(previous => previous && previous.theme !== mode ? {...previous,theme:mode} : previous);
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        document.documentElement.dataset.density = resolved.density || 'standard';
        for (const [key, value] of Object.entries(themeStyle(resolved))) document.documentElement.style.setProperty(key, String(value));
        await call('app.titlebar', {background: resolved.tokens.bg_main, foreground: resolved.tokens.text_primary});
      } catch (failure) { if (mounted) error('外观加载失败：' + (failure as Error).message); }
    }
    void apply(); media.addEventListener('change', apply);
    const unsubscribe = window.cowork.onEvents(events => {
      if (events.some(event => event.event === 'appearance_changed')) void apply();
      else if (events.some(event => event.event === 'runtime' && ['tool_result', 'final'].includes(event.data?.type))) void call('themes.preview').then(value => {if (mounted) setThemeCandidate(value.preview);}).catch(failure => error(failure.message));
    });
    return () => { mounted = false; media.removeEventListener('change', apply); unsubscribe(); };
  }, [setSettings]);
  useEffect(() => {
    if (loading || !current?.id) return;
    const update = (previous: Conversation[]) => previous.map(item => item.id === current.id ? draftSummaries([item])[0] : item);
    setConversations(update); setSidebarConversations(update);
  }, [draft, attachments, current?.id, loading]);
  useEffect(() => {
    if (loading || !current) return;
    const id=current.id;
    const timer = setTimeout(() => { void saveView(id).catch(failure => {
      if(selectedId.current===id)error('工作区修改尚未保留。' + failure.message);
    }); }, 500);
    return () => clearTimeout(timer);
  }, [current?.id, editors, activeFile, workspaceOpen, workspaceView, creationOpen, creationTab, creationScope, saveView, error, loading]);
  useLayoutEffect(() => { if (!pendingReveal.current && nearBottom.current) alignTail(); }, [events, current?.messages, interaction, workspaceChanges?.data]);
  useLayoutEffect(() => {
    const target = pendingReveal.current, viewport = scroll.current;
    if (!target || target !== readyToReveal || !viewport || current?.id !== target.conversationId || visibleChat !== current.id || olderLoading) return;
    const run = CSS.escape(target.runId);
    if (target.kind === 'failed' && current.run?.id !== target.runId) {
      // A later run owns the chat's inline recovery controls. Open the original run's record.
      pendingReveal.current = null;
      setReadyToReveal(null);
      setWorkspaceOpen(true);
      changeWorkspace({selected:'tasks', tasksPinned:true, task:{section:'calls', runId:target.runId}});
      return;
    }
    const section = Array.from(viewport.querySelectorAll<HTMLElement>(`[data-notice-run="${run}"]`)).at(-1);
    const request = target.requestId && viewport.querySelector<HTMLElement>(`[data-notice-request="${CSS.escape(target.requestId)}"]`);
    const failure = target.kind === 'failed' && viewport.querySelector<HTMLElement>(`[data-failed-run="${run}"]`);
    const anchor = request || failure || section?.querySelector<HTMLElement>(':scope > .message') || section;
    const targetRow = viewport.querySelector<HTMLElement>('[data-window-run="'+run+'"]');
    const destination = anchor || targetRow;
    pendingReveal.current = null;
    setReadyToReveal(null);
    if (destination) {
      setFollowing(false);
      destination.scrollIntoView({block:'start'});
    } else error('已打开目标聊天，未找到这轮任务的位置。');
  }, [current, visibleChat, olderLoading, events, readyToReveal]);

  useEffect(() => window.cowork.onEvents((batch: HostEvent[]) => {
    receiveEvents(host,batch);
    for (const event of batch) {
      // Review generation submits through the service, bypassing send()'s history refresh.
      // Read the accepted turn once, even if its workspace tab has already been closed.
      if (event.event === 'runtime' && event.data?.type === 'turn_started' && event.run &&
          event.conversation_id === selectedId.current && event.run_id === event.run.id) {
        const chat = stateRef.current.current, run = event.run;
        if (chat && !chat.has_newer && chat.run?.id === run.id && activeReview(chat.reviews || [],run,chat.id) &&
            !chat.messages?.some(message=>message.id===run.message_id)) {
          setSyncingReview(run.id);
          void loadConversation(chat.id,true).catch(failure=>{
            console.warn('review_turn_refresh_failed',chat.id,run.id,failure.name);
            if (selectedId.current === chat.id) error(failure.message);
          }).finally(()=>setSyncingReview(previous=>previous===run.id?'':previous));
        }
      }
      if (event.event === 'task_unread') host.set('task:unread', event.data);
      if (event.event === 'task_notification_open') void switchConversation(event.data.conversationId, event.data);
      if (event.event === 'runtime' && event.data?.type === 'interaction_finished' &&
          event.conversation_id && event.run_id && event.data.data?.request_id) {
        resolveTaskNotice(event.conversation_id, event.run_id, event.data.data.request_id);
      }
      const task = noticeForEvent(event);
      if (task) {
        if ('requestId' in task && task.requestId &&
            host.get<{request_id?:string} | null>(host.sessionKey('interaction',task.conversationId),null)?.request_id !== task.requestId) continue;
        const chats = host.get<Conversation[]>('conversations', []);
        const chat = conversationAt(host, task.conversationId) || chats.find(item => item.id === task.conversationId)
          || host.get<Conversation[]>('sidebar:conversations', []).find(item => item.id === task.conversationId);
        void call('task.notify', {...task, owner_conversation_id:event.owner_conversation_id||chat?.meta.owner_conversation_id, title:chat?.display_title || chat?.title || 'Cowork 任务'}).catch(reason => console.warn('task_notify_failed', task.runId, reason.message));
      }
      presentOpenedBrowser(host,event,emptyWorkspace);
      if(event.owner_conversation_id&&event.conversation_id&&event.event==='review_changed'&&event.data?.open){
        const owner=event.owner_conversation_id,id=event.conversation_id,review=event.data.id,key=host.sessionKey('workspaceView',owner);
        const view=host.get<WorkspaceView>(key,emptyWorkspace);
        const show=selectedId.current===owner&&host.get('navigation:route','chat')==='chat'&&host.get(host.sessionKey('workspaceOpen',owner),false)&&view.selected==='side:'+id;
        host.set(key,{...view,sideReviews:[...(view.sideReviews||[]).filter(r=>r.id!==review),{cid:id,id:review}],...(show?{selected:'side-review:'+review}:{})});
        continue;
      }
      if (event.event === 'review_changed' && event.conversation_id && event.data?.open) {
        const cid = event.conversation_id, review = event.data.id;
        host.set<WorkspaceView>(host.sessionKey('workspaceView', cid), previous => {const view = previous || emptyWorkspace(); return {...view,reviewOpen:[...new Set([...(view.reviewOpen || []),review])],reviewClosed:(view.reviewClosed || []).filter(id=>id!==review)};});
        if (cid === selectedId.current && !host.get(host.sessionKey('workspaceOpen',cid),false)) setNotice('草稿已就绪，可打开工作区审阅。');
      }
      if (event.event === 'query_sync') host.set('query:pending', Boolean((event as any).pending));
      if (event.event === 'settings_changed') void call<Settings>('settings.get').then(setSettings).catch(failure=>error(failure.message));
      if (event.event === 'service_error') setServiceError(event.error || '本地服务已断开。');
      if (event.event === 'service_reconnecting') setServiceError('连接暂时中断，正在重新连接后台…');
      if (event.event === 'service_reconnected') { setServiceError(''); void refreshList().catch(failure => error(failure.message)); if (selectedId.current) void loadConversation(selectedId.current, true).catch(failure => error(failure.message)); }
      if (event.event === 'window_hidden') void (async () => { try { await saves.preserve('hide'); } catch (failure) { error((failure as Error).message); } })();
      if (event.event === 'close_requested') void closeApp();
      if (event.event === 'update_install_requested') void closeApp(true);
      if (event.event === 'reload_requested') void (async () => { try { await saves.preserve('reload'); await call('app.reload'); } catch (failure) { error('暂时不能重载，输入和编辑仍保留：' + (failure as Error).message); } })();
      if (event.event === 'sidebar_changed') receiveSidebar(event.data);
      if (event.event === 'conversation_changed' || event.event === 'conversation_list_changed') {
        const id=event.conversation_id;
        void refreshList().then(result=>{
          if(!result || event.event!=='conversation_changed' || !id || selectedId.current!==id)return;
          const visible=stateRef.current.current;
          const header=result.conversations.find(c=>c.id===id) || result.sidebar_conversations.find(c=>c.id===id);
          if(visible && visible.has_newer && header && visible.meta.history_save_revision===header.meta.history_save_revision){
            setCurrent(prior=>prior?.id===id ? {...prior,title:header.title,meta:{...prior.meta,...header.meta}} : prior);
          } else return loadConversation(id,true);
        }).catch(failure=>error(failure.message));
      }
      if (event.event === 'run_error' && event.conversation_id === selectedId.current) {
        // The chat renders the persisted failure and its recovery actions inline.
        void loadConversation(event.conversation_id!, true).catch(failure => error(failure.message));
      }
    }
  }), [refreshList, receiveSidebar, error]);

  async function closeApp(installUpdate = false) {
    if (closePending.current) return;
    closePending.current = true;
    let transaction:{id:string}|undefined;
    try {
      await saves.preserve(installUpdate ? 'update' : 'quit');
      const unsaved = editorsRef.current.some(e => e.text !== e.saved);
      const state = await call('app.bootstrap');
      if (installUpdate) {
        if (state.active_runs.length) {error('请等后台任务结束后再更新；草稿和编辑已保留。'); return;}
        if (!await leaveManagement.current()) return;
        const update = await call('updates.get');
        const label = update.reinstall ? '重启并重新安装' : '重启并更新';
        if (await confirm(label + ' ' + currentBrand().name + '？', `目标版本 ${update.version}。草稿和未保存编辑已保留。应用将关闭，安装完成后自动重新打开。`, ['继续工作', label]) !== 1) return;
        const preparation=await call('app.install_update');
        if(preparation.cancelled)return;
        transaction=preparation;
        const surface = document.getElementById('root');
        const wasInert = surface?.inert ?? false;
        if (surface) surface.inert = true;
        try {
          try { await saves.preserve('update'); }
          catch (failure) {
            await call('updates.abort_install',transaction);
            throw failure;
          }
          await call('app.commit_update',{...transaction,conversation_id:selectedId.current || ''});
        } finally { if (surface) surface.inert = wasInert; }
        return;
      }
      if (unsaved || state.active_runs.length) {
        const choice = await confirm('退出 '+currentBrand().name+'？', `${state.active_runs.length ? '进行中的任务将停止，已完成的内容会保留。' : ''}${unsaved ? '未保存的编辑已作为草稿保留，下次打开可以继续。' : ''}`, ['继续工作', '退出应用']);
        if (choice !== 1) return;
      }
      await call('app.quit');
    } catch (failure) {
      error((failure as Error).message);
      if (installUpdate) return;
      if (await confirm('保存未完成', '部分内容尚未确认保存，退出可能丢失输入或编辑。建议继续工作，先复制或另存未保存的内容。', ['继续工作', '仍然退出']) === 1) await call('app.quit');
    } finally { closePending.current = false; }
  }
  async function send(requestedId = selectedId.current, input = drafts.get(requestedId).value) {
    const sendingKey = host.sessionKey('sending', requestedId);
    if (host.get(sendingKey, false) || (!input.text.trim() && !input.attachments.length)) return;
    host.set(sendingKey, true); setNotice('');
    let targetSendingKey = sendingKey;
    const submittedText = input.text; const submittedAttachments = input.attachments;
    try {
      let conversation = conversationAt(host, requestedId);
      if (requestedId && !conversation) conversation = await call<Conversation>('conversation.get', {display_window:true, conversation_id: requestedId});
      if (!conversation) conversation = conversationAt(host, await ensureConversation());
      const id = conversation!.id;
      targetSendingKey = host.sessionKey('sending', id);host.set(targetSendingKey, true);
      const selected = host.get<WorkspaceView>(host.sessionKey('workspaceView',id),emptyWorkspace).selected;
      const workspace_focus = {open:host.get<boolean>(host.sessionKey('workspaceOpen',id),false), selected,
        unsaved:host.get<Editor[]>(host.sessionKey('editors',id),[]).some(e => selected==='file:'+e.file.path && e.text!==e.saved)};
      if (isActive(conversation?.run?.status)) {
        const signature = JSON.stringify([id, conversation!.run!.id, submittedText, submittedAttachments]);
        let pending=pendingSteering.current.get(id);
        if(pending?.signature!==signature){pending={id:crypto.randomUUID(),signature};pendingSteering.current.set(id,pending)}
        const result = await call('conversation.steer', { conversation_id: id, workspace_focus, run_id: conversation!.run!.id, attachments: submittedAttachments, message: { id: pending.id, role: 'user', content: submittedText, meta: { kind: 'user_guidance', turn_id: conversation!.run!.id } } });
        const accepted = result.result || result;
        if (!accepted.accepted && !accepted.message_committed) throw new Error('补充消息未被接收，内容已保留。');
        if (!accepted.accepted) error('补充内容已保存，但本轮未确认接收。请在对话中核对后继续。');
        pendingSteering.current.delete(id);
        const value = drafts.get(id).value;
        drafts.change(id, { text: value.text === submittedText ? '' : value.text,
          attachments: value.attachments.filter(file => !submittedAttachments.some(sent => sent.path === file.path)) });
      } else {
        await drafts.submit(id, { text: submittedText, attachments: submittedAttachments, workspace_focus,
          ...(conversation?.meta.creation_session ? {creation_scope:host.get(host.sessionKey('creationScope',id),'整个界面'),display_text:submittedText} : {}),
          model_id: conversation?.meta?.selected_model_id || settings?.selected_model_id,
          skills: conversation?.meta.selected_skill_names ?? conversation?.view?.selectedSkills ?? [] });
      }
      if(selectedId.current===id)await loadConversation(id,true,'latest');
      await refreshList();
    } catch (failure) { error((failure as Error).message); } finally { host.set(sendingKey, false);host.set(targetSendingKey, false); if(selectedId.current===requestedId)composer.current?.focus(); }
  }
  async function stop() {
    if (!current?.run) return;
    try { await stopRun(current.id, current.run.id); }
    catch (failure) { error((failure as Error).message); }
  }
  async function stopRun(id: string, runId: string) {
    const latest = host.get<Record<string,Run>>('runs', {})[id];
    if (!latest || latest.id !== runId || !isActive(latest.status)) return;
    await call('conversation.stop', {conversation_id:id,run_id:runId});
    // A stop from the overview must never reload or select a different chat.
    if (selectedId.current === id) await loadConversation(id, true);
    else {
      const value = await call<Conversation>('conversation.get', {display_window:true, conversation_id:id});
      receiveRun(host,value.run || null,id);
    }
  }
  async function recoverSend(retry = false) {
    const id = selectedId.current;
    const sendingKey=host.sessionKey('sending',id);
    if(host.get(sendingKey,false))return;
    host.set(sendingKey,true);
    try {
      const pending = drafts.get(id).pending;
      if (!pending) return;
      const receipt = retry ? await drafts.submit(id, JSON.parse(pending.signature)) : await drafts.recoverSubmission(id);
      if (receipt?.accepted) {
        await loadConversation(id, true);
      } else error('尚未找到接收记录，可重试原消息。当前新输入会保留。');
    } catch (failure) { error((failure as Error).message); }
    finally {host.set(sendingKey,false);}
  }
  const creatingConversation = useRef<Promise<string> | null>(null);
  async function ensureConversation(): Promise<string> {
    if (selectedId.current) return selectedId.current;
    if (creatingConversation.current) return creatingConversation.current;
    creatingConversation.current = (async () => {
      await saveDraft('');
      const value = await call<Conversation>('conversation.create');
      await drafts.carry('', value.id);
      receiveConversation(host, value.id, value);
      if (!selectedId.current) selectedId.current = value.id;
      workspaceSaves.restore(value.id,value.view_revision,workspaceSnapshot(value.id));
      await saveDraft(value.id);
      await refreshList();
      return value.id;
    })();
    try { return await creatingConversation.current; } finally { creatingConversation.current = null; }
  }
  async function preferences(value: Record<string, any>, targetId?: string) {
    const id = targetId ?? await ensureConversation();
    const result = await call('conversation.preferences', {conversation_id: id, value});
    receiveConversation(host, id, previous => previous ? {...previous, meta: {...previous.meta, ...result.meta}} : previous);
    await refreshList();
  }
  async function attach() {
    try { const id = await ensureConversation(); const added = await call<Attachment[]>('dialog.attach', {conversation_id: id}); if (selectedId.current === id) setAttachments(previous => [...previous, ...added.filter(item => !previous.some(old => old.path === item.path))]); }
    catch (failure) { error((failure as Error).message); }
  }
  async function browseLibrary() {
    await saveView();
    const id = await ensureConversation();
    if (selectedId.current !== id) return;
    changeWorkspace({selected: 'library', libraryOpen: true}); setWorkspaceOpen(true);
  }
  async function addLibraryReference(source: string, items: LibrarySelection[], targetId?: string) {
    const id = targetId || await ensureConversation();
    const refs = await call<any[]>('library.references', {source, items});
    if (source === 'local') {
      const added = await call<Attachment[]>('workspace.attach', {conversation_id: id, paths: refs.map(ref => ref.path)});
      const value = drafts.get(id).value;
      drafts.change(id, {...value, attachments: [...value.attachments, ...added.filter(file => !value.attachments.some(old => old.path === file.path))]});
      return;
    }
    const result = await call('conversation.preferences', {conversation_id: id, append_knowledge_refs: refs});
    receiveConversation(host, id, previous => previous ? {...previous, meta: {...previous.meta, ...result.meta}} : previous);
    await refreshList();
  }
  async function activateFile(path: string) {
    const id = selectedId.current;
    try {
      await saveView();
      if (id !== selectedId.current) return;
      setActiveFile(path);
      changeWorkspace({selected: 'file:' + path});
    } catch (failure) { error((failure as Error).message); }
  }
  async function openFile(path: string, edit = false, showChanges = false) {
    const id = selectedId.current;
    try { await saveView(); } catch (failure) { error((failure as Error).message); return; }
    if (selectedId.current !== id) return;
    if (path.startsWith('team-file:')) {
      try {
        const ref=JSON.parse(path.slice(10)),meta=stateRef.current.current?.meta;
        if (!meta?.team_project_key || (ref.project_key && ref.project_key!==meta.team_project_key)
            || (ref.space_id && ref.space_id!==meta.team_project_id)) throw Error('资料不属于当前项目。');
        changeWorkspace({selected:'team-file',teamFile:{...ref,space_id:meta.team_project_id,project_key:meta.team_project_key}});
        setWorkspaceOpen(true);
      } catch (e) { error((e as Error).message); }
      return;
    }
    const select = (file: FileSession) => {
      if (edit && file.payload.kind === 'html') host.set('file-source:' + file.id, true);
      if (showChanges || edit) setEditors(previous => previous.map(item => item.file.path === file.path ? {...item, showChanges} : item));
      setActiveFile(file.path);
      changeWorkspace({selected: 'file:' + file.path});
      setWorkspaceOpen(true);
    };
    const alreadyOpen = editorsRef.current.find(item => item.file.path === path);
    if (alreadyOpen) { select(alreadyOpen.file); return; }
    try {
      const file = await call<FileSession>('file.open', { conversation_id: id, path });
      if (selectedId.current !== id) {releaseNativePreview(file);return;}
      if (!editorsRef.current.some(item => item.file.path === file.path)) {
        const plugin = await call<Plugin>('plugins.load', { id: 'cowork.writing' }).catch(failure=>{releaseNativePreview(file);throw failure;});
        if (selectedId.current !== id) {releaseNativePreview(file);return;}
        const text = file.payload.text ?? file.payload.content ?? '';
        if (edit && !file.payload.read_only) file.payload.start_edit = true;
        if(editorsRef.current.some(item=>item.file.path===file.path))releaseNativePreview(file);
        else setEditors(previous => [...previous, {file, text, saved: text, plugin}]);
      } else releaseNativePreview(file);
      select(editorsRef.current.find(item => item.file.path === file.path)?.file || file);
    } catch (failure) { if (selectedId.current === id) error((failure as Error).message); }
  }
  async function saveEditor(path: string, id = selectedId.current): Promise<any> {
    const key = id + ':' + path;
    if (editorSaves.current.has(key)) return editorSaves.current.get(key);
    const task = persistEditor(path, id);
    editorSaves.current.set(key, task);
    try {return await task;} finally {editorSaves.current.delete(key);}
  }
  async function persistEditor(path: string, id: string) {
    const editorKey = host.sessionKey('editors', id);
    const editor = host.get<Editor[]>(editorKey, []).find(e => e.file.path === path);
    if (!editor) return;
    if (editor.file.payload.read_only) {
      if (editor.text !== editor.saved) throw new Error('请先保存恢复副本，再关闭文件。原草稿仍保留。');
      return;
    }
    const text = selectedId.current === id && editorFlush.current.has(path) ? await editorFlush.current.get(path)!() : editor.text;
    if (!text && !['text', 'html'].includes(editor.file.payload.kind)) return;
    if (editor.file.payload.untitled) {
      if (!text.trim()) return {saved:false,empty:true};
      const name = editor.file.name.trim();
      if (!name || /[\\/:*?"<>|]/.test(name) || !/\.(md|txt)$/i.test(name)) throw new Error('请填写 Markdown 或文本文件名，例如「工作笔记.md」。');
      const file = await call<FileSession>('workspace.create', {conversation_id:id,name,text});file.payload.start_edit=true;
      host.set<Editor[]>(editorKey, previous => previous.map(e => e.file.path === path ? {...e,file,saved:text} : e));
      const activeKey=host.sessionKey('activeFile',id),workspaceKey=host.sessionKey('workspaceView',id);
      if(host.get(activeKey,'')===path)host.set(activeKey,file.path);
      host.set<WorkspaceView>(workspaceKey, previous=>previous.selected==='file:'+path?{...previous,selected:'file:'+file.path}:previous);
      await saveView(id);void refreshFiles(id);void refreshChanges(id);
      return file;
    }
    const result = await call('file.save', { conversation_id: id, id: editor.file.id, payload: ['text', 'html'].includes(editor.file.payload.kind) ? text : JSON.parse(text) });
    host.set<Editor[]>(editorKey, previous => previous.map(e => e.file.path === path ? { ...e, saved: text, file: { ...e.file, fingerprint: result.fingerprint } } : e));
    void refreshFiles(id);void refreshChanges(id);return {...result,path};
  }
  async function reloadFile() {
    const id = selectedId.current, item = editorsRef.current.find(item => item.file.path === activeFile);
    if (!item) return;
    if (item.text !== item.saved && await confirm('重新载入文件？', '将用磁盘上的内容替换此文件的编辑草稿。可以取消并先另存副本。', ['取消', '重新载入']) !== 1) return;
    try {
      const file = await call<FileSession>('file.open', {conversation_id: id, path: item.file.path});
      if (selectedId.current !== id || !editorsRef.current.some(editor=>editor.file.path===item.file.path)) {
        releaseNativePreview(file);
        return;
      }
      file.payload.manual_preview_refresh=crypto.randomUUID();
      const text = file.payload.text ?? file.payload.content ?? '';
      setEditors(previous => previous.map(editor => editor.file.path === item.file.path ? {...editor, file, text, saved: text} : editor));
      setFileChanged(false);
    } catch (failure) {error('刷新未完成，已有预览和草稿仍保留。' + (failure as Error).message);}
  }
  async function saveCopy() {
    if (!editor) return;
    try {
      const text = editorFlush.current.has(editor.file.path) ? await editorFlush.current.get(editor.file.path)!() : editor.text;
      const extension = editor.file.name.match(/\.[^.]+$/)?.[0] || '.txt';
      const name = editor.file.name.replace(/\.[^.]+$/, '') + '-恢复-' + Date.now() + extension;
      const file = await call<FileSession>('file.save_copy', { conversation_id: selectedId.current, id: editor.file.id, name, payload: ['text', 'html'].includes(editor.file.payload.kind) ? text : JSON.parse(text) });
      setEditors(previous => previous.map(e => e.file.path === editor.file.path ? { ...e, file, text, saved: text } : e));
      setActiveFile(file.path); void refreshChanges(); await refreshFiles();
    } catch (failure) { error((failure as Error).message); }
  }
  function changeEditor(path: string, text: string) {
    setEditors(previous => previous.map(e => e.file.path === path ? { ...e, text } : e));
  }
  async function closeEditor(path: string) {
    const id=selectedId.current;
    try { await saveView(); } catch (failure) { error((failure as Error).message); return; }
    const editor = editors.find(e => e.file.path === path);
    if (editor && editor.saved !== editor.text && (!editor.file.payload.untitled || editor.text.trim())) {
      const choice = await confirm('保存修改？', editor.file.name + ' 中有尚未保存的内容。', ['取消', '不保存并关闭', '保存并关闭']);
      if (choice === 0) return;
      if (choice === 2) { try { const result=await saveEditor(path,id);path=result?.path || path; } catch (failure) { error((failure as Error).message); return; } }
    }
    const editorKey=host.sessionKey('editors',id),activeKey=host.sessionKey('activeFile',id);
    const remaining=host.get<Editor[]>(editorKey,[]).filter(e=>e.file.path!==path);host.set(editorKey,remaining);
    if(editor)releaseNativePreview(editor.file);
    if(host.get(activeKey,'')===path){const next=remaining[0]?.file.path||'';host.set(activeKey,next);host.set<WorkspaceView>(host.sessionKey('workspaceView',id),previous=>({...previous,...(previous?.selected==='file:'+path?{selected:next?'file:'+next:'new',newOpen:false}:{})}));}
    await saveView(id);
  }
  async function createDocument() {
    try {
      const id = await ensureConversation();
      if (!id) return;
      const plugin = await call<Plugin>('plugins.load', {id:'cowork.writing'});
      if(selectedId.current!==id)return;
      const path='untitled:'+crypto.randomUUID();
      const file:FileSession={id:path,path,name:'写作-'+new Date().toLocaleString('sv').replace(/[: ]/g,'-')+'.md',fingerprint:'',payload:{kind:'text',editor_target:'markdown',language:'markdown',untitled:true}};
      setEditors(previous=>[...previous,{file,text:'',saved:'',plugin}]);setActiveFile(path);setWorkspaceOpen(true);changeWorkspace({selected:'file:'+path});
      await saveView(id);
    } catch (failure) { error((failure as Error).message); }
  }
  async function usePluginAction(actionId: string) {
    const origin = selectedId.current;
    const latestSettings = await call<Settings>('settings.get');
    if (selectedId.current !== origin) return;
    setSettings(latestSettings);
    const action = latestSettings.plugin_actions?.find(item => item.id === actionId);
    if (!action) throw Error('此功能已停用，请重新启用后再试。');
    if (!action.configured) {
      host.set('management:tab:' + action.page, action.tab);
      host.set(action.plugin + ':editing', action.id);
      await goRoute(action.page);
      return;
    }
    if (!await leaveManagement.current()) return;
    const id = await ensureConversation();
    if (!id || selectedId.current !== id) return;
    const existing = drafts.get(id).value;
    drafts.change(id, {...existing, text: existing.text.trim() ? existing.text + '\n\n' + action.prompt : action.prompt});
    await saveDraft(id); if (selectedId.current !== id) return; setRoute('chat');
    requestAnimationFrame(() => {if(selectedId.current===id)composer.current?.focus();});
  }

  async function goRoute(next: string): Promise<boolean> {
    if (next !== route && !await leaveManagement.current()) return false;
    if (next !== 'chat') pendingReveal.current = null;
    try {
      if (next === 'plugins' || next === 'variables') {
        host.set('management:tab:settings', next === 'plugins' ? 'extensions' : next);
        if (next === 'plugins') host.set('extensions:source','cowork');
        next = 'settings';
      }
      if (next === 'tools') {host.set('management:tab:capabilities','skills'); next = 'capabilities';}
      if (next === 'multimedia') { host.set('management:tab:capabilities', 'skills'); host.set('management:skill','multimedia'); next = 'capabilities'; }
      await saveDraft(); await saveView();
      setRoute(next);
      if (next === 'settings') {
        try {setSettings(await call('settings.get'));} catch (failure) {error((failure as Error).message);}
      }
      return true;
    } catch (failure) { error((failure as Error).message); return false; }
  }
  async function openSettings(tab?:string) {
    if (route === 'settings') {
      if (!tab || host.get('management:tab:settings') === tab) return;
      if (!await leaveManagement.current()) return;
    } else if (!await goRoute('settings')) return;
    if (tab && host.get('navigation:route') === 'settings') host.set('management:tab:settings',tab);
  }

  async function enterCreation(tab = 'design', sheetPath?:string, shared?:Pick<import('../board').Study,'columns'|'options'>&{name:string}) {
    if (host.get('creation:opening',false) || host.get('loading',true)) return;
    host.set('creation:opening',true);
    try {
      if (!await leaveManagement.current()) return;
      const source = await ensureConversation();
      await saveDraft(source); await saveView(source);
      const result = await call('creation.prepare',{conversation_id:source});
      if (selectedId.current !== source) return;
      await switchConversation(result.conversation_id);
      if (selectedId.current !== result.conversation_id || conversationAt(host,result.conversation_id)?.id !== result.conversation_id) return;
      if(sheetPath) {
        const key=host.sessionKey('workspaceView',result.conversation_id);
        const view=host.get<WorkspaceView>(key);
        const plan=view.creationPlan||emptyPlan;
        host.set(key,{...view,creationPlan:shared?{...emptyPlan,studyFile:sheetPath,goal:shared.name,
          versions:[noteVersion(plan),...plan.versions||[]],studyChoice:shared.options.map((_,i)=>i),
          study:{columns:shared.columns,options:shared.options,rows:[],goal:shared.name,rules:[],questions:[],advice:[]}}:
          {...plan,studyFile:sheetPath}});
      }
      setCreationOpen(true); setCreationTab(tab); setRoute('chat');
      await saveView(result.conversation_id); await refreshList();
    } finally {host.set('creation:opening',false);}
  }
  async function exitCreation() {
    const id = selectedId.current, source = host.get<string|undefined>(host.sessionKey('designReturn',id)) ?? conversationAt(host,id)?.meta.creation_source_id;
    await saveDraft(id); await saveView(id);
    if (selectedId.current !== id) return;
    if (source) await switchConversation(source);
    else {setCreationOpen(false); await saveView(id);}
  }
  async function applyPlugin() {
    if (!pluginPreview?.token) return;
    const cid=selectedId.current;
    try { const registry = host.get<import('../plugins/registry').PluginRegistry>('pluginRegistry'); await registry.apply(pluginPreview,saves); host.set(host.sessionKey('pluginPreview',cid),null); }
    catch (failure) { error((failure as Error).message); }
  }

  const projection = host.get(host.sessionKey('messageProjection'),() => new MessageProjection());
  const {messages, projectionIssues} = useMemo(() => {
    const projectionIssues:ProjectionIssue[]=[];
    const messages=projection.project(current?.render_messages || current?.messages || [], events, active ? current?.run?.id : undefined, issue=>projectionIssues.push(issue));
    return {messages,projectionIssues};
  }, [projection,current?.render_messages, current?.messages, events, active, current?.run?.id]);
  // Keep collecting live deltas while the snapshot is in flight. Report any
  // remaining gap after it settles, and never defer an unrelated turn's error.
  const projectionDiagnostic=JSON.stringify(projectionIssues.filter(issue=>
    !syncingReview || issue.reason!=='missing_turn' || issue.runId!==syncingReview));
  useEffect(() => {
    if(projectionDiagnostic!=='[]')console.warn('message_projection_unplaced',JSON.stringify({conversation_id:current?.id,issues:JSON.parse(projectionDiagnostic)}));
  }, [current?.id,projectionDiagnostic]);
  const projectionError=projectionDiagnostic!=='[]' ? '部分执行记录暂时无法显示，原始记录已保留。' : '';
  const questionSelection=useMemo(()=>new EventSelection(e=>e.type==='interaction_request' || e.type==='interaction_finished'
    || e.type==='tool_result' && e.data?.result_obj?.interaction_response),[current?.id]);
  const questionEvents=questionSelection.read(events);
  const questions = useMemo(() => interactionRecords(questionEvents, messages), [questionEvents, questionEvents.length ? messages : null]);
  const editor = editors.find(e => e.file.path === activeFile);
  const filtered = conversations.filter(c => !c.meta.archived && (!query || c.title.toLocaleLowerCase().includes(query.toLocaleLowerCase())));
  useEffect(() => saves.register('conversation-work', async () => {
    for(const id of drafts.entries.keys()) await saveDraft(id);
    for(const id of workspaceSaves.ids()) if(conversationAt(host,id)) await saveView(id);
  }), [saves]);
  return {bootstrap, draftSummaries, projectionError, projectDialog, setProjectDialog, saveProject, sidebarLayout:sidebarSnapshot?.value || null, sidebarConversations, changeSidebar, usePluginAction,creationOpen,setCreationOpen,creationTab,setCreationTab,creationScope,setCreationScope,enterCreation,exitCreation,settings, setSettings, conversations, setConversations, hasMoreConversations, setHasMoreConversations, runningConversations, current, setCurrent, events, setEvents, route, setRoute, loading, setLoading, serviceError, setServiceError, notice, setNotice, draft, attachments, drafts, sending, setSending, query, setQuery, sidebar, setSidebar, workspaceOpen, setWorkspaceOpen: (value: boolean | ((previous:boolean)=>boolean)) => {const open=typeof value==='function' ? value(host.get(host.sessionKey('workspaceOpen'),false)) : value; if (!open) changeWorkspace({browserPresentationSuppressed:true}); setWorkspaceOpen(open);}, workspaceExpanded, setWorkspaceExpanded, workspaceView, setWorkspaceView, changeWorkspace, fileTree, setFileTree, workspaceChanges, refreshChanges, editors, setEditors, activeFile, setActiveFile, fileChanged, setFileChanged, interaction, setInteraction, ask, setAsk, historyEdit, setHistoryEdit, historyUndo, setHistoryUndo, olderLoading, setOlderLoading, pluginPreview, setPluginPreview, themeCandidate, setThemeCandidate, themePreview, setThemePreview, previewText, setPreviewText, usageOpen, setUsageOpen, usageView, setUsageView, skills, setSkills, selectedSkills, showSkills, setShowSkills, modelForm, setModelForm, formBusy, setFormBusy, rename, setRename, title, setTitle, scroll, nearBottom, composer, selectedId, loadGeneration, draftRef, editorsRef, editorFlush, registerEditorFlush, stateRef, pendingSteering, closePending, theme, leaveManagement, registerLeave, active, error, confirm, applyDraft, setDraft, setAttachments, refreshList, moreConversations, loadOlder, pageHistory, jumpHistory, returnToLatest, following, alignTail, alignReading, trackReading, messageActionRef, fileActionRef, onMessageAction, onMessageFile, addProject, conversationAction, projectAction, saveDraft, saveView, refreshFiles, loadConversation, switchConversation, newConversation, closeApp, send, stop, stopRun, recoverSend, creatingConversation, ensureConversation, preferences, attach, browseLibrary, addLibraryReference, openReview, activateFile, openFile, saveEditor, reloadFile, saveCopy, changeEditor, closeEditor, createDocument, goRoute, openSettings, applyPlugin, messages, questions, editor, filtered, saves, host};
}
export type WorkbenchController = ReturnType<typeof useWorkbenchController>;

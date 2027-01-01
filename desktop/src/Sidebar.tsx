import {useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type Ref} from 'react';
import {Archive, BookOpen, Check, ChevronDown, ChevronUp, ChevronRight, Folder, FolderKanban, FolderOpen, LoaderCircle, MessageSquare, MoreHorizontal, PanelsTopLeft, Pencil, Pin, PinOff, Plus, Sparkles, SquarePen, Star, Trash2, Undo2, Users, X} from 'lucide-react';
import type {Conversation, ProjectAction, ProjectRecord, SidebarGroup, SidebarEntry, SidebarLayout, SidebarMethod} from './types';
import {useHost, useHostField} from './host/context';
import type {UpdateState} from './host/updates';
import {chatWorkspace, pathKey, projectLayoutPath, projectPaths} from './projects';
import {conversationTime} from './runtime';
import SidebarMenu, {type MenuAnchor} from './SidebarMenu';
import SidebarAccount, {type SidebarIdentity, type FooterMenu} from './SidebarAccount';
import {useSidebarDrag} from './sidebarDrag';
import {editable,SharedIcon,TeamChildren,type useTeamActions,type Team} from './teamProjects';
import {CopyChat} from './ChatLinks';
import './sidebar.css';

type Project = ProjectRecord & {sessions: Conversation[]; groupId?: string; pinnedAt: number; team?:Team};
type Item = {kind: 'chat'; chat: Conversation} | {kind: 'project'; project: Project};
type Props = {
  apps?: React.ReactNode;
  teams?: ReturnType<typeof useTeamActions>;
  projectApp?:(project:ProjectRecord)=>{defaultName?:string;linked:boolean;open:()=>void};
  chooseApp?:(project:ProjectRecord)=>void;
  account:SidebarIdentity;
  conversations: Conversation[];
  supplemental: Conversation[];
  projects: ProjectRecord[];
  layout: SidebarLayout | null;
  selected: string;
  route: string;
  running: Set<string>;
  toolsRef: Ref<HTMLDivElement>;
  tasksRef?: Ref<HTMLDivElement>;
  onSelect: (id: string) => void;
  onNew: (workspace?: string, groupId?: string) => void | Promise<void>;
  onUpdateDetails: () => void;
  onAppearanceSettings?: () => void;
  onRoute: (route: string) => void;
  onProject: () => void;
  onAction: (action: string, conversation: Conversation) => void;
  onMore: () => Promise<void>;
  hasMore: boolean;
  onProjectAction: (action: ProjectAction, project: ProjectRecord) => void;
  onLayoutAction: (method: SidebarMethod, params: unknown) => Promise<SidebarLayout>;
  confirm: (title: string, detail: string, choices: string[]) => Promise<number>;
  onError: (message: string) => void;
};

const archived = (project?: ProjectRecord) => Boolean(project?.archived || project?.hidden);
const chatLabel = (chat: Conversation) => chat.display_title || chat.title || '新对话';
const projectLabel = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) || path;
const entryOf = (item: Item): SidebarEntry => item.kind === 'project'
  ? {kind: 'project', id: projectLayoutPath(item.project)} : {kind: 'chat', id: item.chat.id};
const entryKey = (entry: SidebarEntry) => entry.kind === 'project' ? 'project:' + pathKey(entry.id) : 'chat:' + entry.id;
const destinations = [['capabilities', '能力', Sparkles], ['library', '资料库', BookOpen], ['favorites', '常用任务', Star]] as const;
const sidebarWidthKey = 'sidebar:width';
const sidebarMinimum = 204, sidebarDefault = 240, sidebarMaximum = 320;
const minimumMainWidth = 344;
const sidebarWidthLimit = (workbenchWidth: number) => Math.max(sidebarMinimum, Math.min(sidebarMaximum, workbenchWidth - minimumMainWidth));
const fitSidebarWidth = (width: number, limit: number) => Math.round(Math.max(sidebarMinimum, Math.min(limit, width)));

function storedSidebarWidth() {
  try {
    const width = Number(localStorage.getItem(sidebarWidthKey));
    if (width >= sidebarMinimum && width <= sidebarMaximum) return Math.round(width);
  } catch { /* The default is available before local layout storage can be read. */ }
  return sidebarDefault;
}

function organize(conversations: Conversation[], supplemental: Conversation[], configured: ProjectRecord[], layout: SidebarLayout | null, teams:Team[]) {
  const byId = new Map(conversations.map(chat => [chat.id, chat]));
  for (const chat of supplemental) byId.set(chat.id, chat);
  const chats = [...byId.values()].filter(c=>!c.meta.team_space_required&&c.meta.workspace_source!=='team_space').sort((a, b) => b.updated_at - a.updated_at);
  const projects = new Map<string, Project>();
  const byWorkspace = new Map<string, Project>();
  const placement = new Map(Object.values(layout?.projects || {}).map(item => [pathKey(item.path), item]));
  const add = (project: ProjectRecord & {team?:Team}) => {
    const key = pathKey(projectLayoutPath(project));
    const saved = placement.get(key);
    const pinnedAt = saved?.pinned_at ?? (project.pinned ? project.updated_at || 1 : 0);
    const row = {...project, groupId: saved?.group_id, pinnedAt, sessions: [] as Conversation[]};
    projects.set(key, row);
    for (const path of projectPaths(project)) byWorkspace.set(pathKey(path), row);
    return row;
  };
  for (const project of configured) add(project);
  for (const team of teams) add({team,path:team.key,name:team.name,updated_at:team.updated_at});
  for (const chat of chats) {
    const key = chatWorkspace(chat);
    if (!key || chat.has_content === false) continue;
    let project = byWorkspace.get(key);
    if (!project && !chat.meta.archived) {
      const path = chat.meta.workbench_project_path || chat.meta.workspace_dir || chat.meta.workspace_path;
      project = add({path, name: projectLabel(path)});
    }
    project?.sessions.push(chat);
  }
  for (const [key, saved] of placement) {
    if(key.startsWith('team:')) continue;
    if (!projects.has(key) && (saved.group_id || saved.pinned_at)) add({path: saved.path, name: projectLabel(saved.path)});
  }
  const visible = chats.filter(chat => !chat.meta.archived && chat.has_content !== false && !archived(byWorkspace.get(chatWorkspace(chat))));
  const archiveChats = chats.filter(chat => chat.meta.archived && !archived(byWorkspace.get(chatWorkspace(chat))));
  const groupById = new Map((layout?.groups || []).map(group => [group.id, {projects: [] as Project[], chats: [] as Conversation[]}]));
  const availableProjects = [...projects.values()].filter(project => !archived(project)).sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  const ungroupedProjects: Project[] = [], recent: Conversation[] = [];
  const pins: {item: Item; time: number}[] = [];
  for (const project of availableProjects) {
    if (project.pinnedAt) pins.push({item: {kind: 'project', project}, time: project.pinnedAt});
    else (groupById.get(project.groupId || '')?.projects || ungroupedProjects).push(project);
  }
  for (const chat of visible) {
    if (chat.meta.pinned) pins.push({item: {kind: 'chat', chat}, time: chat.updated_at});
    else {
      const group = groupById.get(layout?.chats[chat.id] || '');
      if (group) group.chats.push(chat);
      else if (!byWorkspace.has(chatWorkspace(chat))) recent.push(chat);
    }
  }
  return {byId, projects, byWorkspace, visible, archiveChats, groupById, ungroupedProjects, recent,
    archiveProjects: [...projects.values()].filter(archived),
    pinned: pins.sort((a, b) => b.time - a.time).map(row => row.item)};
}

import {BrandLabel} from './branding';
function CompletionDot({updated}: {updated?: string}) {
  const label = '任务已完成，尚未查看' + (updated ? '\n最近更新 ' + updated : '');
  return <i className="completion-dot" role="img" aria-label={label} title={label}/>;
}

export default function Sidebar(props: Props) {
  const [update] = useHostField<UpdateState | null>('updates', null);
  const currentVersion = update?.current_version?.trim().replace(/^v/i, '');
  const [unread] = useHostField<Record<string,string>>('task:unread', {});
  const hasCompletion = (chat:Conversation) => Boolean(unread[chat.id]) && !props.running.has(chat.id);
  const inProject = (chat:Conversation) => !chat.meta.archived && !chat.meta.pinned && !props.layout?.chats[chat.id];
  const host = useHost();
  const [archive, setArchive] = useState(false);
  const [expanded, setExpanded] = useHostField<Record<string, boolean>>('sidebar:expanded', {});
  const [limit, setLimit] = useState(40);
  const [projectLimit, setProjectLimit] = useState(5);
  const [menu, setMenu] = useState<{item: Item; anchor: MenuAnchor} | null>(null);
  const [groupMenu, setGroupMenu] = useState<{group: SidebarGroup; anchor: MenuAnchor} | null>(null);
  const [targetId, setTargetId] = useState<string | null>(null);
  const recentSection = useRef<HTMLElement>(null);
  const [footerMenu,setFooterMenu]=useState<FooterMenu|null>(null);
  const [selection, setSelection] = useState<string[]|null>(null);
  const [batchMenu, setBatchMenu] = useState<MenuAnchor|null>(null);
  const [undoMove, setUndoMove] = useState<{ids:string[]; group:string; name:string}|null>(null);
  useEffect(()=>{
    if (!undoMove) return;
    const timer=window.setTimeout(()=>setUndoMove(null),6000);
    return ()=>window.clearTimeout(timer);
  },[undoMove]);
  const [draft, setDraft] = useState<{id: string; name: string; rename?: boolean; entry?: SidebarEntry; batch?:boolean; error?: string} | null>(null);
  const [saving, setSaving] = useState(false);
  const [startingProject, setStartingProject] = useHostField('sidebar:startingProject', '');
  const groupInput = useRef<HTMLInputElement>(null);
  const groupAdd = useRef<HTMLButtonElement>(null);
  const changing = useRef(false);
  // The creation preview has an isolated sidebar with no enterprise controller.
  const teams=props.teams;
  const [createMenu,setCreateMenu]=useState<{anchor:MenuAnchor;team?:Team}|null>(null);
  const [showAll,setShowAll]=useState<Record<string,boolean>>({});
  const model = useMemo(() => organize(props.conversations, props.supplemental, props.projects, props.layout,teams?.directory.items||[]),
    [props.conversations, props.supplemental, props.projects, props.layout,teams?.directory.items]);
  function addMenu(trigger:HTMLButtonElement,team?:Team){
    const rect=trigger.getBoundingClientRect();
    setMenu(null);
    setCreateMenu({anchor:{trigger,x:rect.left,above:rect.top-4,below:rect.bottom+4},team});
  }
  useLayoutEffect(() => {
    setSelection(previous => {
      if (!previous?.length) return previous;
      const recent = new Set(model.recent.map(chat => chat.id));
      const remaining = previous.filter(id => recent.has(id));
      return remaining.length === previous.length ? previous : remaining;
    });
  }, [model.recent]);
  useEffect(() => { if (!selection?.length) setBatchMenu(null); }, [selection?.length]);
  const selected = model.byId.get(props.selected);
  const selectedGroup = props.layout?.chats[props.selected] || (selected && model.byWorkspace.get(chatWorkspace(selected))?.groupId);
  const groups = props.layout?.groups || [];
  const targetGroup = groups.find(group => group.id === targetId);
  const drag = useSidebarDrag((entry, group) => void move(entry, group), () => setMenu(null));
  const sidebar = useRef<HTMLElement>(null);
  const listId = useId();
  const [preferredWidth, setPreferredWidth] = useHostField(sidebarWidthKey, storedSidebarWidth);
  const [widthLimit, setWidthLimit] = useState(() => sidebarWidthLimit(innerWidth));
  const width = fitSidebarWidth(preferredWidth, widthLimit);
  const resizing = useRef<{pointer: number; startX: number; initial: number; latest: number; preferred: number} | null>(null);
  const now = new Date();

  useLayoutEffect(() => {
    const shell = sidebar.current?.parentElement;
    if (!shell) return;
    const measure = () => setWidthLimit(sidebarWidthLimit(shell.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    return () => observer.disconnect();
  }, []);

  const saveWidth = useCallback((next: number) => {
    try {localStorage.setItem(sidebarWidthKey, String(next));}
    catch {props.onError('侧栏宽度暂未保存，当前窗口仍保留调整。');}
  }, [props.onError]);

  useEffect(() => {
    function finish() {
      const movement = resizing.current;
      resizing.current = null;
      if (!movement) return;
      if (movement.latest === movement.initial) setPreferredWidth(movement.preferred);
      else saveWidth(movement.latest);
    }
    function move(event: PointerEvent) {
      const movement = resizing.current;
      if (!movement || movement.pointer !== event.pointerId) return;
      if (event.buttons === 0) {finish(); return;}
      const next = fitSidebarWidth(movement.initial + event.clientX - movement.startX, widthLimit);
      if (next === movement.latest) return;
      movement.latest = next;
      setPreferredWidth(next);
    }
    function release(event: PointerEvent) {
      if (resizing.current?.pointer === event.pointerId) finish();
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('blur', finish);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('blur', finish);
    };
  }, [saveWidth, setPreferredWidth, widthLimit]);

  useLayoutEffect(() => {
    host.set('sidebar:overlay', Boolean(menu || createMenu || groupMenu || batchMenu || drag.dragging || footerMenu));
    return () => {host.set('sidebar:overlay', false);};
  }, [host, Boolean(menu || createMenu || groupMenu || batchMenu || drag.dragging || footerMenu)]);
  useEffect(() => {
    groupInput.current?.focus();
    if (draft?.rename) groupInput.current?.select();
  }, [draft?.id]);

  function setOpen(key: string, value: boolean) {
    setExpanded(previous => ({...previous, [key]: value}));
  }
  function focusGroup(id: string) {
    requestAnimationFrame(() => drag.list.current?.querySelector<HTMLButtonElement>('[data-sidebar-group="' + id + '"] > button')?.focus());
  }
  function currentGroup(entry: SidebarEntry) {
    return entry.kind === 'chat' ? props.layout?.chats[entry.id] : model.projects.get(pathKey(entry.id))?.groupId;
  }
  async function move(entry: SidebarEntry, group: string | null, focus = false) {
    if (changing.current || !props.layout) return;
    if ((currentGroup(entry) || null) === group) {
      if (focus && group) focusGroup(group);
      return;
    }
    changing.current = true;
    try {
      await props.onLayoutAction('sidebar.move', {entry, group_id: group});
      if (group) {
        setOpen('group:' + group, true);
        if (focus) focusGroup(group);
      }
    } catch (failure) {
      props.onError('移动未完成：' + (failure as Error).message);
    } finally {changing.current = false;}
  }
  function finishBatch(ids:string[],group:string,name:string) {
    setTargetId(null);setSelection(null);setBatchMenu(null);setOpen('group:'+group,true);
    setUndoMove({ids,group,name});focusGroup(group);
  }
  async function moveBatch(ids:string[],target:SidebarGroup|null,previous:string|null) {
    if (changing.current) return;
    changing.current=true;setSaving(true);setBatchMenu(null);
    try {
      await props.onLayoutAction('sidebar.move_many',{entries:ids.map(id=>({kind:'chat',id})),group_id:target?.id ?? null,from_group_id:previous});
      if(target)finishBatch(ids,target.id,target.name);
      else setUndoMove(null);
    } catch(failure){props.onError('移动未完成：'+(failure as Error).message);}
    finally{changing.current=false;setSaving(false);}
  }
  function leaveSelection(){
    if(changing.current)return;
    setTargetId(null);setSelection(null);setBatchMenu(null);if(draft?.batch)setDraft(null);
  }
  function beginGroup(entry?: SidebarEntry, batch = false) {
    if (saving || !props.layout) return;
    setMenu(null);
    setDraft({id: crypto.randomUUID().replaceAll('-', ''), name: '', entry, batch});
  }
  function cancelGroup() {
    if (saving) return;
    setDraft(null);
    if (draft?.rename) focusGroup(draft.id);
    else groupAdd.current?.focus();
  }
  async function saveGroup() {
    if (!draft?.name.trim() || changing.current) return;
    const ids = draft.batch ? selection : null;
    if (draft.batch && !ids?.length) return;
    changing.current = true;
    setSaving(true);
    try {
      if (draft.rename) {
        await props.onLayoutAction('sidebar.rename_group', {group_id: draft.id, name: draft.name});
      } else {
        await props.onLayoutAction('sidebar.create_group', {group_id: draft.id, name: draft.name, entry: draft.entry,
          ...(ids ? {entries:ids.map(id=>({kind:"chat",id})),from_group_id:null} : {})});
        setOpen('group:' + draft.id, true);
      }
      setDraft(null);
      if(ids)finishBatch(ids,draft.id,draft.name.trim());
      else focusGroup(draft.id);
    } catch (failure) {
      setDraft(previous => previous && {...previous, error: (failure as Error).message});
      requestAnimationFrame(() => groupInput.current?.focus());
    } finally {changing.current = false; setSaving(false);}
  }
  function selectMenu(event: MouseEvent, item: Item, context = false) {
    event.preventDefault();
    const trigger = context ? event.currentTarget.querySelector<HTMLButtonElement>('[data-sidebar-more]') : event.currentTarget as HTMLButtonElement;
    if (!context && menu?.anchor.trigger === trigger) {setMenu(null); return;}
    const rect = trigger?.getBoundingClientRect() || event.currentTarget.getBoundingClientRect();
    const point = context && (event.clientX || event.clientY);
    setFooterMenu(null);
    setMenu({item, anchor: {trigger, x: point ? event.clientX : rect.left, below: point ? event.clientY : rect.bottom + 4, above: point ? event.clientY : rect.top - 4}});
  }
  async function startGroupChat(group: SidebarGroup) {
    setGroupMenu(null);
    setOpen('group:' + group.id, true);
    setSaving(true);
    try {await props.onNew(undefined, group.id);}
    finally {setSaving(false);}
  }
  async function changeGroup(group: SidebarGroup, action: 'delete' | 'up' | 'down') {
    setGroupMenu(null);
    if (changing.current || !props.layout) return;
    changing.current = true;
    setSaving(true);
    try {
      if (action === 'delete') {
        const hasMembers = Object.values(props.layout.chats).includes(group.id)
          || Object.values(props.layout.projects).some(project => project.group_id === group.id);
        if (hasMembers && await props.confirm('删除分组「' + group.name + '」？', '组内项目和聊天都会保留。', ['取消', '删除分组']) !== 1) {
          focusGroup(group.id);
          return;
        }
        await props.onLayoutAction('sidebar.delete_group', {group_id: group.id});
        if (targetId === group.id) {setTargetId(null); setSelection(null);}
        if (undoMove?.group === group.id) setUndoMove(null);
        groupAdd.current?.focus();
      } else {
        await props.onLayoutAction('sidebar.reorder_group', {group_id: group.id, direction: action});
        focusGroup(group.id);
      }
    } catch (failure) {props.onError((failure as Error).message);}
    finally {changing.current = false; setSaving(false);}
  }
  function closeAction(run: () => void) {
    const trigger = menu?.anchor.trigger;
    setMenu(null);
    trigger?.focus({preventScroll: true});
    run();
  }
  async function pinProject(project: Project) {
    if (changing.current) return;
    changing.current = true;
    try {await props.onLayoutAction('sidebar.pin_project', {path: projectLayoutPath(project), pinned: !project.pinnedAt});}
    catch (failure) {props.onError('项目置顶未更新：' + (failure as Error).message);}
    finally {changing.current = false;}
  }
  async function startProjectChat(project: Project, key: string) {
    if (host.get('sidebar:startingProject', '')) return;
    setMenu(null);
    setStartingProject(key);
    try {
      if(project.team)await teams?.start(project.team);
      else await props.onNew(project.path);
      setOpen(key,true);
    }catch(e){props.onError((e as Error).message);}
    finally {setStartingProject('');}
  }
  function more(item: Item, label: string) {
    return <button className="row-more icon-button" data-sidebar-more title={label} aria-label={label} aria-haspopup="menu"
      aria-expanded={menu ? entryKey(entryOf(menu.item)) === entryKey(entryOf(item)) : false}
      onClick={event => selectMenu(event, item)}><MoreHorizontal size={15}/></button>;
  }
  function chatRow(chat: Conversation) {
    const item = {kind: 'chat', chat} as const, entry = entryOf(item), label = chatLabel(chat);
    const group = groups.find(group => group.id === props.layout?.chats[chat.id]);
    const selected = chat.id === props.selected && props.route === 'chat';
    const time = conversationTime(chat.updated_at, now);
    return <div key={chat.id} className={'history-row' + (selected ? ' selected' : '')}
      data-drag-source={drag.dragging && entryKey(drag.dragging.entry) === entryKey(entry) ? '' : undefined}
      onContextMenu={event => selectMenu(event, item, true)}>
      <button className="history-select" title={group ? label + '\n' + group.name : label} aria-current={selected || undefined}
        onPointerDown={event => {if (groups.length && !archive) drag.press(event, {entry, label});}}
        onClick={() => props.onSelect(chat.id)}>
        {chat.meta.creation_session ? <Pencil size={14} aria-label="设计对话"/> :
          props.running.has(chat.id) ? <LoaderCircle size={14} className="spin" aria-label="正在运行"/> : chat.meta.pinned && !archive ? <Pin size={14}/> : <MessageSquare size={14}/>}
        <span>{label}</span>
        {chat.meta.creation_session&&props.running.has(chat.id)?<LoaderCircle size={14} className="spin" aria-label="正在运行"/>:
          hasCompletion(chat) ? <CompletionDot updated={time?.full}/> :
          time && <time className="history-time" dateTime={time.iso} title={time.full} aria-label={'最近更新 ' + time.full}>{time.label}</time>}
      </button>
      {more(item, label + ' 聊天操作')}
    </div>;
  }
  function projectRow(project: Project) {
    const item = {kind: 'project', project} as const, entry = entryOf(item), key = entryKey(entry);
    const chats = archive ? project.sessions : project.sessions.filter(inProject);
    const team=project.team;
    const active=team&&props.route==='team'&&teams?.destination.id===team.id;
    const open = expanded[key] ?? (team ? !!team.private?.some(c=>c.id===props.selected) : chats.some(chat => chat.id === props.selected));
    const workbench = archive||team ? undefined : props.projectApp?.(project);
    const canToggle = !!team||chats.length>0;
    const Icon = team?Users:workbench?.defaultName?PanelsTopLeft:workbench?.linked?FolderKanban:open?FolderOpen:Folder;
    const icon = <Icon size={16} className={team?'team-symbol':workbench?.linked?'project-linked':undefined} aria-label={team?'团队项目':workbench?.defaultName?'工作台':'个人项目'}/>;
    const destination = workbench?.defaultName ? '打开默认应用「' + workbench.defaultName + '」' : workbench?.linked ? '进入项目查看关联应用' : '';
    const dragProject = (event: React.PointerEvent<HTMLButtonElement>) => {
      if (groups.length && !archive) drag.press(event, {entry, label: project.name});
    };
    const newChatLabel = '在「' + project.name + '」中新建聊天';
    return <section className="project-group" key={key}>
      <div className={'project-heading'+(active&&!teams?.destination.thread?' selected':'')} onContextMenu={event => selectMenu(event, item, true)}
        data-drag-source={drag.dragging && entryKey(drag.dragging.entry) === key ? '' : undefined}>
        {canToggle && <button className="project-toggle" title={open?'收起项目聊天':'展开项目聊天'}
          aria-label={(open?'收起':'展开')+'「'+project.name+'」的聊天'} aria-expanded={open}
          onPointerDown={dragProject} onClick={()=>setOpen(key,!open)}>
          {open ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
        </button>}
        <button className="project-enter" title={[project.name,team?'团队项目':project.path,destination].filter(Boolean).join('\n')}
          aria-description={destination || undefined} onClick={() => team?void teams?.open({id:team.id}):workbench?workbench.open():setOpen(key,!open)}
          onPointerDown={dragProject}>
          {icon}<span>{project.name}</span>
          {!open && chats.some(hasCompletion) && <CompletionDot/>}
        </button>
        {more(item, project.name + ' 项目操作')}
        {!archive && <button className="project-new-chat icon-button" title={newChatLabel} aria-label={newChatLabel}
          disabled={Boolean(startingProject)} aria-busy={startingProject === key || undefined} onClick={e => team&&editable(team)?addMenu(e.currentTarget,team):void startProjectChat(project, key)}>
          {startingProject === key ? <LoaderCircle size={15} className="spin"/> : <Plus size={15}/>}
        </button>}
      </div>
      {open && (team?<TeamChildren team={team} selected={props.selected} route={props.route} running={props.running} onSelect={props.onSelect}/>:
        <div className="project-conversations">{chats.slice(0,showAll[key]?undefined:5).map(chatRow)}
          {!chats.length&&<span className="sidebar-empty">暂无对话</span>}
          {chats.length>5&&<button className="sidebar-more" onClick={()=>setShowAll(old=>({...old,[key]:!old[key]}))}>
            {showAll[key]?<ChevronUp size={13}/>:<ChevronDown size={13}/>}{showAll[key]?'收起':'查看全部'}</button>}
        </div>)}
    </section>;
  }
  function toggleArchive() {
    leaveSelection();
    setArchive(previous => !previous);
    setMenu(null);
  }
  const loadedCount = archive ? model.archiveChats.length : model.recent.length;
  const moreChats = loadedCount > limit
    || [...model.groupById.values()].some(group => group.chats.length > limit);
  const menuEntry = menu && entryOf(menu.item);
  const menuProject = menu?.item.kind === 'project' ? menu.item.project : null;
  const menuChat = menu?.item.kind === 'chat' ? menu.item.chat : null;
  const canOrganize = !archive && !!props.layout;

  const groupForm = draft && <form className="sidebar-group-form" onSubmit={event => {event.preventDefault(); void saveGroup();}} onKeyDown={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {event.preventDefault(); cancelGroup();}
  }}>
    <div>
      <input ref={groupInput} aria-label="分组名称" placeholder="分组名称" value={draft.name} maxLength={60}
        readOnly={saving} onChange={event => setDraft({...draft, name: event.target.value, error: undefined})}/>
      <button className="icon-button" type="submit" title={draft.rename ? '保存名称' : '创建分组'} disabled={saving || !draft.name.trim() || (draft.batch && !selection?.length)}>{saving ? <LoaderCircle size={14} className="spin"/> : <Check size={15}/>}</button>
      <button className="icon-button" type="button" title={draft.rename ? '取消重命名' : '取消新建分组'} disabled={saving} onClick={cancelGroup}><X size={15}/></button>
    </div>
    {draft.error && <p role="alert" className="error-text">{draft.error}</p>}
  </form>;

  return <aside ref={sidebar} className="sidebar" style={{width}} onKeyDown={event=>{if(event.key==="Escape" && !draft && !batchMenu)leaveSelection();}} onClickCapture={drag.interceptClick}>
    <div className="brand">
      <BrandLabel/>
      <div ref={props.toolsRef}/>
      {currentVersion && <small className="brand-version" title={`v${currentVersion}`}>v{currentVersion}</small>}
    </div>
    {props.tasksRef && <div className="sidebar-task-slot" ref={props.tasksRef}/>}
    <button className="new-chat" onClick={() => props.onNew()}><SquarePen size={18}/>新建聊天</button>
    <nav id={listId} className={'conversation-list' + (drag.dragging ? ' sidebar-dragging' : '')} ref={drag.list} aria-label="分组、项目与聊天"
      onScroll={() => {if (menu) setMenu(null); if (groupMenu) setGroupMenu(null);}} onDragStart={event => event.preventDefault()}>
      {archive ? <>
        <div className="sidebar-section"><span>已归档</span><button title="返回侧栏列表" aria-pressed onClick={toggleArchive}><Archive size={14}/></button></div>
        {model.archiveProjects.map(projectRow)}
        {model.archiveChats.slice(0, limit).map(chatRow)}
        {!model.archiveProjects.length && !model.archiveChats.length && <p className="sidebar-empty">还没有归档的项目或聊天</p>}
      </> : <>
        {(!!model.pinned.length||props.apps) && <section aria-label="置顶">
          <div className="sidebar-section">置顶</div>
          {model.pinned.map(item => item.kind === 'project' ? projectRow(item.project) : chatRow(item.chat))}
          {props.apps}
        </section>}
        <section className="sidebar-group-section" aria-label="分组">
          <div className={'sidebar-section' + (model.pinned.length || props.apps ? ' spaced' : '')}><span>分组</span>
            <div className="sidebar-section-actions">
              <button ref={groupAdd} title="新建分组" aria-expanded={Boolean(draft && !draft.rename)} disabled={!props.layout || saving} onClick={() => draft && !draft.rename ? cancelGroup() : beginGroup()}><Plus size={15}/></button>
            </div>
          </div>
          {!draft?.rename && groupForm}
          {groups.map(group => {
            const entries = model.groupById.get(group.id)!;
            const key = 'group:' + group.id, open = expanded[key] ?? group.id === selectedGroup;
            return <section className="sidebar-user-group" key={group.id}>
              {draft?.rename && draft.id === group.id ? groupForm : <div className="sidebar-group-heading" data-sidebar-group={group.id}>
                <button aria-expanded={open} title={group.name} onClick={() => setOpen(key, !open)}>
                  {open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}<span>{group.name}</span>{entries.chats.length+entries.projects.length>0 && <small>{entries.chats.length+entries.projects.length}</small>}
                  {!open && (entries.chats.some(hasCompletion) || entries.projects.some(project => project.sessions.some(chat => inProject(chat) && hasCompletion(chat)))) && <CompletionDot/>}
                </button>
                <button className="row-more icon-button" title={group.name + ' 分组操作'} aria-haspopup="menu"
                  disabled={saving || !!draft} aria-expanded={groupMenu?.group.id === group.id}
                  onClick={event => {
                    const trigger = event.currentTarget, rect = trigger.getBoundingClientRect();
                    setGroupMenu(groupMenu?.group.id === group.id ? null : {group, anchor: {trigger, x: rect.left, below: rect.bottom + 4, above: rect.top - 4}});
                  }}><MoreHorizontal size={15}/></button>
              </div>}
              {open && <div className="sidebar-group-members">
                {entries.projects.map(projectRow)}
                {entries.chats.slice(0, limit).map(chatRow)}
                {!entries.projects.length && !entries.chats.length && <button className="sidebar-empty" disabled={saving || !!draft}
                  onClick={() => {
                    setTargetId(group.id);
                    setSelection(selection || []);
                    requestAnimationFrame(() => {
                      recentSection.current?.scrollIntoView({block: 'nearest'});
                      (recentSection.current?.querySelector<HTMLInputElement>('input') || recentSection.current)?.focus();
                    });
                  }}><Plus size={13}/>添加聊天</button>}
              </div>}
            </section>;
          })}
        </section>
        <section aria-label="项目">
          <div className="sidebar-section spaced project-section"><button title="查看团队项目和邀请" onClick={()=>void teams?.open({})}>项目</button><div className="sidebar-section-actions">
            <button title="查看归档" aria-pressed={false} onClick={toggleArchive}><Archive size={14}/></button>
            <button title="新建项目" aria-haspopup="menu" aria-expanded={!!createMenu&&!createMenu.team} onClick={e=>addMenu(e.currentTarget)}><Plus size={15}/></button>
          </div></div>
          {teams?.directory.failure&&<button className="sidebar-more" title={teams?.directory.failure} onClick={teams.refresh}>团队项目未同步 · 重试</button>}
          {model.ungroupedProjects.slice(0, projectLimit).map(projectRow)}
          {model.ungroupedProjects.length > projectLimit && <button className="sidebar-more" onClick={() => setProjectLimit(projectLimit + 5)}><ChevronDown size={13}/>更多项目</button>}
        </section>
        <section aria-label="最近" ref={recentSection} tabIndex={-1}>
          <div className="sidebar-section spaced"><span>最近</span>{(selection || model.recent.length>0) &&
            <button className={'batch-toggle' + (selection ? '' : ' sidebar-section-actions')} disabled={!props.layout || saving} onClick={()=>selection?leaveSelection():setSelection([])}>{selection?'完成':'多选'}</button>}</div>
          {targetId && !model.recent.length && <p className="sidebar-empty">暂无可选择的最近聊天</p>}
          {model.recent.slice(0, limit).map(chat=>selection ? <label key={chat.id} className="batch-chat">
            <input type="checkbox" checked={selection.includes(chat.id)} disabled={saving} onChange={e=>{
              const checked=e.target.checked;setSelection(prev=>checked?[...(prev||[]),chat.id]:(prev||[]).filter(id=>id!==chat.id));
            }}/><span>{chatLabel(chat)}</span></label> : chatRow(chat))}
        </section>
        {!model.visible.length && !model.projects.size && <p className="sidebar-empty">从一个新想法开始</p>}
      </>}
      {(moreChats || props.hasMore) && <button className="sidebar-more" onClick={() => {setLimit(limit + 40); if (!moreChats && props.hasMore) void props.onMore();}}><ChevronDown size={13}/>更早的聊天</button>}
    </nav>
    <div className="sidebar-bottom">
      {undoMove && <div className="batch-feedback" role="status"><span>已移入「{undoMove.name}」</span><button disabled={saving} onClick={()=>void moveBatch(undoMove.ids,null,undoMove.group)}>撤销</button></div>}
      {selection && <div className="batch-actions"><button className="primary" disabled={!selection.length || saving || !!draft?.batch || (!!targetId && !targetGroup)} onClick={e=>{
        if (targetGroup) {void moveBatch(selection, targetGroup, null); return;}
        const trigger=e.currentTarget,r=trigger.getBoundingClientRect();setBatchMenu({trigger,x:r.left,below:r.bottom+4,above:r.top-4});
      }}>{targetGroup ? '添加到「' + targetGroup.name + '」' : '移到分组'}{selection.length?'（'+selection.length+'）':''}</button><button disabled={saving} onClick={leaveSelection}>取消</button></div>}
      <div className="sidebar-destinations">{destinations.map(([route, label, Icon]) => <button key={route} className={props.route === route || route === 'capabilities' && props.route === 'plugins' ? 'selected' : ''} onClick={() => props.onRoute(route)}><Icon size={17}/><span>{label}</span></button>)}</div>
      <SidebarAccount account={props.account} route={props.route} onRoute={props.onRoute} update={update} onUpdateDetails={props.onUpdateDetails}
        onAppearanceSettings={props.onAppearanceSettings} onError={props.onError} menu={footerMenu} setMenu={value=>{setMenu(null);setFooterMenu(value);}}/>
    </div>
    <div className="sidebar-resizer" role="separator" tabIndex={0} aria-label="调整侧栏宽度" aria-orientation="vertical"
      aria-controls={listId} aria-valuemin={sidebarMinimum} aria-valuemax={widthLimit} aria-valuenow={width}
      onPointerDown={event => {
        if (event.button !== 0 || resizing.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        resizing.current = {pointer:event.pointerId, startX:event.clientX, initial:width, latest:width, preferred:preferredWidth};
      }}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === 'Home' ? sidebarDefault : event.key === 'End' ? widthLimit
          : fitSidebarWidth(width + (event.key === 'ArrowLeft' ? -8 : 8), widthLimit);
        if (next === preferredWidth) return;
        setPreferredWidth(next);
        saveWidth(next);
      }}/>
    {createMenu&&<SidebarMenu anchor={createMenu.anchor} label={createMenu.team?'新建项目对话':'新建项目'} onClose={()=>setCreateMenu(null)}
      first={createMenu.team?<><button role="menuitem" onClick={()=>{
        const project=model.projects.get(createMenu.team!.key);setCreateMenu(null);
        if(project)void startProjectChat(project,entryKey(entryOf({kind:'project',project})));
      }}><MessageSquare size={15}/>个人对话</button>
      <button role="menuitem" onClick={()=>{setCreateMenu(null);void teams?.open({id:createMenu.team!.id,mode:'thread'});}}><SharedIcon size={15}/>共享对话</button></>:<>
        <button role="menuitem" onClick={()=>{setCreateMenu(null);props.onProject();}}><Folder size={15}/>新建个人项目</button>
        <button role="menuitem" onClick={()=>{setCreateMenu(null);void teams?.open({mode:'create'});}}><Users size={15}/>新建团队项目</button>
        <button role="menuitem" onClick={()=>{setCreateMenu(null);void teams?.open({mode:'join'});}}><Plus size={15}/>加入团队项目</button>
      </>}/>}
    {menu && menuEntry && <SidebarMenu key={entryKey(menuEntry)} anchor={menu.anchor}
      groups={canOrganize ? groups : undefined} currentGroup={currentGroup(menuEntry)}
      onMove={id => closeAction(() => void move(menuEntry, id, true))} onNew={() => beginGroup(menuEntry)} onClose={() => setMenu(null)}
      first={menuProject ? <>
        {menuProject.team?<button role="menuitem" onClick={()=>closeAction(()=>void teams?.open({id:menuProject.team!.id}))}><Users size={15}/>打开团队项目</button>:<>
        <button role="menuitem" onClick={() => closeAction(() => props.onProjectAction('open_folder', menuProject))}><FolderOpen size={15}/>在资源管理器中打开</button>
        {!archive&&props.chooseApp&&<button role="menuitem" onClick={()=>closeAction(()=>props.chooseApp!(menuProject))}><PanelsTopLeft size={15}/>关联应用</button>}
        <button role="menuitem" onClick={() => closeAction(() => props.onProjectAction('edit', menuProject))}><Pencil size={15}/>编辑项目</button></>}
        {!archive && <>
          <div className="sidebar-menu-separator" role="separator"/>
          <button role="menuitem" onClick={() => closeAction(() => void pinProject(menuProject))}>{menuProject.pinnedAt ? <PinOff size={15}/> : <Pin size={15}/>} {menuProject.pinnedAt ? '取消置顶' : '置顶项目'}</button>
        </>}
      </> : menuChat && <>
        {!archive && <button role="menuitem" onClick={() => closeAction(() => props.onAction('pin', menuChat))}>{menuChat.meta.pinned ? <PinOff size={15}/> : <Pin size={15}/>} {menuChat.meta.pinned ? '取消置顶' : '置顶聊天'}</button>}
        <button role="menuitem" onClick={() => closeAction(() => props.onAction('rename', menuChat))}><Pencil size={15}/>重命名</button>
        {!menuChat.meta.team_space_required && !menuChat.meta.creation_session && !menuChat.meta.im_provider &&
          <CopyChat id={menuChat.id} close={()=>setMenu(null)} notify={props.onError}/>}
      </>}
      last={menuProject?.team?undefined:menuProject ? <>
        <div className="sidebar-menu-separator" role="separator"/>
        <button role="menuitem" onClick={() => closeAction(() => props.onProjectAction(archived(menuProject) ? 'restore' : 'archive', menuProject))}>
          {archived(menuProject) ? <Undo2 size={15}/> : <Archive size={15}/>} {archived(menuProject) ? '恢复项目' : '归档项目'}
        </button>
      </> : menuChat && <>
        <button role="menuitem" onClick={() => closeAction(() => props.onAction(menuChat.meta.archived ? 'restore' : 'archive', menuChat))}>{menuChat.meta.archived ? <Undo2 size={15}/> : <Archive size={15}/>} {menuChat.meta.archived ? '恢复聊天' : '归档聊天'}</button>
        <button role="menuitem" onClick={() => closeAction(() => props.onAction('delete', menuChat))}><Trash2 size={15}/>移到回收站</button>
      </>}/>}
    {groupMenu && <SidebarMenu anchor={groupMenu.anchor} label="分组操作" onClose={() => setGroupMenu(null)} first={<>
      <button role="menuitem" onClick={() => void startGroupChat(groupMenu.group)}><SquarePen size={15}/>在组内新建聊天</button>
      <button role="menuitem" onClick={() => {setDraft({...groupMenu.group, rename: true}); setGroupMenu(null);}}><Pencil size={15}/>重命名</button>
      <button role="menuitem" disabled={groupMenu.group.id === groups[0]?.id} onClick={() => void changeGroup(groupMenu.group, 'up')}><ChevronUp size={15}/>上移</button>
      <button role="menuitem" disabled={groupMenu.group.id === groups.at(-1)?.id} onClick={() => void changeGroup(groupMenu.group, 'down')}><ChevronDown size={15}/>下移</button>
      <div className="sidebar-menu-separator" role="separator"/>
      <button role="menuitem" onClick={() => void changeGroup(groupMenu.group, 'delete')}><Trash2 size={15}/>删除分组</button>
    </>}/>}
    {batchMenu && selection && <SidebarMenu anchor={batchMenu} preferAbove label="选择目标分组" onClose={()=>setBatchMenu(null)}
      first={<>{groups.map(g=><button key={g.id} role="menuitem" onClick={()=>void moveBatch(selection,g,null)}>{g.name}</button>)}
        <button role="menuitem" onClick={()=>{setBatchMenu(null);beginGroup(undefined,true);}}>新建分组…</button></>}/>}
    {drag.preview}
  </aside>;
}

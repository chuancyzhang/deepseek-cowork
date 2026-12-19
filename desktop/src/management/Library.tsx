import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArchiveRestore, ArrowLeft, BookOpen, Check, ChevronDown, ChevronRight, ClipboardPaste, Clock3, Copy, Ellipsis, ExternalLink, FileText, Folder, FolderOpen, FolderPlus, Link2, LogOut, MapPin, Pencil, Plus, RefreshCw, Scissors, Search, Trash2, Upload, Users, X } from 'lucide-react';
import { CloudUpload, Columns2, Expand, LibraryBig, List, Minimize2, MoveRight, Settings2, Sparkles, Star } from 'lucide-react';
import { FileMark, FolderMark, LibraryCover, LibraryMark, fileTitle as title } from './LibraryCovers';
import LibraryFolders, {folderId} from './LibraryFolders';
import LibraryActions, { type LibraryPanel } from './LibraryActions';
import LibraryWriting, { type WritingMode, type WritingState } from './LibraryWriting';
import './library.css';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Empty, ErrorState, Field, JobProgress } from '../Management';
import SidebarMenu, { type MenuAnchor } from '../SidebarMenu';
import OfficeEditor from '../OfficeEditor';
import NativeOfficePreview from '../NativeOfficePreview';
import type { FileSession } from '../types';
import {messageText} from '../runtime';
import { operation, rpc } from '../managementApi';
import { useHostField } from '../host/context';
import { useWorkbench } from '../host/Host';
import { appendLibraryRows, libraryCollections, libraryIdentity, libraryItemId, libraryItemKey, librarySpaces,
  libraryVisitKey, loadLibraryVisits, saveLibraryVisits, type LibrarySelection, type LibraryVisit } from './libraryCatalog';

const PdfReader = lazy(() => import('../PdfReader'));
const sources = [['local', '本地资料库'], ['weknora', 'WeKnora'], ['tencent-docs', '腾讯文档'], ['lexiang', '腾讯乐享']];
const sourceLabels: Record<string, {all: string; mine?: string; groups: string; collection: string; search: string}> = {
  weknora: {all:'全部知识库', mine:'我的知识库', groups:'共享空间', collection:'引用整个知识库', search:'搜索知识库'},
  'tencent-docs': {all:'协作空间', groups:'协作空间', collection:'引用整个空间', search:'搜索腾讯文档'},
  lexiang: {all:'全部知识库', groups:'团队', collection:'引用整个知识库', search:'搜索腾讯乐享'},
};

type Props = {
  scope?: string; projectsKey: string;
  onError: (message: string) => void;
  onReference: (source: string, items: LibrarySelection[]) => Promise<void>;
  confirm: (title: string, detail: string, choices: string[]) => Promise<number>;
  registerLeave?: (callback?: () => Promise<boolean>) => void;
};
type Naming = {item?: any; initial: string; value: string; error?: string};
type RecycleBatch = {id: string; time: number; items: {name: string; relative: string; is_folder: boolean}[]};
type Menu = {anchor: MenuAnchor; items: any[]; row?: any; kind?: 'source' | 'create' | 'recent' | 'collection' | 'manage'};
type Notice = {text: string; undo?: string};
type DocumentDraft = {name: string; text: string; original: string; extension?: 'md' | 'txt'; item?: any; file?: FileSession; manual?: boolean; writing?: WritingState; destination?: string; destinationGeneration?: string};
type Clipboard = {mode: 'copy' | 'move'; items: {item: string; revision: string}[]};
const newWriting = (mode:WritingMode, refs:LibrarySelection[]):WritingState=>({mode,refs,instruction:'整理成一份调研纪要，保留关键结论和出处'});
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const publicRevisionKey = 'library:public-revision';
const emptyView = {identity:'', catalog:null, collection:null, parents:[], rows:[], page:1, more:false, query:'', searchTerm:'', searching:false, loaded:false, scroll:0, unavailable:[]};
function date(value: any) {
  if (!value) return '—';
  const timestamp = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
  return Number.isNaN(timestamp.getTime()) ? '—' : timestamp.toLocaleDateString('zh-CN');
}
function list(value: any): any[] {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object') return [];
  for (const key of ['data', 'items', 'knowledge', 'files', 'results', 'documents', 'list']) {
    const items = list(value[key]);
    if (items.length) return items;
  }
  return [];
}
function suffixStart(name: string) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? dot : name.length;
}

export default function Library(props: Props) {
  const [source, setSource] = useHostField((props.scope || 'library') + ':source', 'local');
  return <LibrarySource key={(props.scope||'library')+':'+source} {...props} source={source} setSource={setSource}/>;
}

function LibrarySource({source, setSource, onError, onReference, registerLeave, confirm, projectsKey, scope = 'library'}: Props & {source: string; setSource: (source: string) => void}) {
  const {addProject,host,current,messages}=useWorkbench();
  const answer=scope==='workspace:'+current?.id?[...messages].reverse().find(message=>message.role==='assistant'&&!message.live&&!message.tool_calls?.length&&messageText(message.content).trim()):undefined;
  const local = source === 'local';
  const sourceName = sources.find(item => item[0] === source)?.[1] || '';
  const labels = sourceLabels[source];
  const [status, setStatus] = useState<any>(null);
  const [recent, setRecent] = useHostField(scope + ':recent', false);
  const [visits, setVisits] = useHostField<LibraryVisit[]>('library:visits', loadLibraryVisits);
  const [favorites,setFavorites]=useHostField<LibraryVisit[]>('library:favorites',()=>loadLibraryVisits(true));
  const [starred,setStarred]=useHostField(scope+':starred',false);
  const [layout,setLayout]=useHostField<'gallery'|'list'>(scope+':layout','gallery');
  const [panel,setPanel]=useState<LibraryPanel|null>(null);
  const [full,setFull]=useState(false),[composing,setComposing]=useState(false);
  const [searchOpen,setSearchOpen]=useState(false);
  const [recentTarget, setRecentTarget] = useHostField<{visit: LibraryVisit; location: boolean} | null>(scope + ':visit-target', null);
  const [clipboard, setClipboard] = useHostField<Clipboard | null>('library:clipboard', null);
  const [view, setView] = useHostField<any>(scope + ':view:' + source, emptyView);
  const {catalog, collection, parents, rows, page, more, query, searching} = view;
  const searchTerm = searching ? (view.searchTerm ?? query.trim()) : '';
  const category = view.category === 'mine' && !labels?.mine ? 'all' : view.category || 'all';
  const directory = !collection && !searching;
  const publicFiles = local && collection?.id === 'public';
  const [naming, setNaming] = useHostField<Naming | null>(scope + ':naming:' + source, null);
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<Menu | null>(null);
  const [recycle, setRecycle] = useState<RecycleBatch[] | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState(''), [job, setJob] = useState<any>(null);
  const [form, setForm] = useState({url:'', login_method:'email', email:'', password:'', company:'', token:''}), [authUrl, setAuthUrl] = useState('');
  const [preview, setPreview] = useState<any>(null), [notice, setNotice] = useState<Notice | null>(null);
  const [editor, setEditor] = useHostField<DocumentDraft | null>(scope + ':editor:' + source, null);
  const editorFlush = useRef<(() => Promise<string>) | undefined>(undefined);
  const [reading, setReading] = useState(false), [readJob, setReadJob] = useState<any>(null);
  const readRequest = useRef<AbortController | null>(null);
  const generation = useRef(0), alive = useRef(true), pending = useRef(false);
  const anchor = useRef(''), browser = useRef<HTMLDivElement>(null), scroller = useRef<HTMLDivElement>(null), searchInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null), allInput = useRef<HTMLInputElement>(null);
  const rangePick = useRef(false);
  const newFolderButton = useRef<HTMLButtonElement>(null);
  const update = (patch: any) => setView((previous: any) => ({...previous, ...patch}));
  const dismissMenu = useCallback(() => setMenu(null), []);
  const connected = local || Boolean(status?.sources[source] && !status.sources[source].unavailable);
  const spaces = librarySpaces(catalog);
  const spaceList = directory && category === 'spaces';
  const catalogSearch = directory && (local || source === 'weknora' || spaceList);
  const personal = source === 'tencent-docs' ? catalog?.mine?.[0] : undefined;
  const collections = libraryCollections(catalog, local ? 'all' : category).filter(item => item.id !== personal?.id);
  const directoryRows = spaceList ? spaces : collections;
  const visible = (directory ? (catalogSearch && query.trim()
    ? directoryRows.filter(item => [title(item), item.path].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    : directoryRows) : rows) as any[];
  const categoryTitle = local ? '项目资料' : category === 'mine' ? labels.mine
    : category === 'spaces' ? labels.groups : category === 'shared' ? '共享知识库' : category.startsWith('org:')
      ? spaces.find(item => 'org:' + item.id === category)?.name || labels.groups : labels.all;
  const location = parents.at(-1) || collection;
  const heading = title(location || {title: categoryTitle});
  const folder = (item: any) => directory || Boolean(item.is_folder);
  const itemCollection = (item: any) => String(item.collection_id ?? item.knowledge_base_id ?? collection?.id ?? '');
  const pathId = (item:any) => folderId(source, item);
  const referenceable = (item: any) => !folder(item) && item.readable !== false && Boolean(libraryItemId(item));
  const canPick = (item: any) => !directory && (publicFiles || referenceable(item));
  const pickable = visible.filter(canPick), chosen = visible.filter(item => selection.has(libraryItemKey(item)));
  const selectedCount = pickable.filter(item => selection.has(libraryItemKey(item))).length;
  const batch = chosen.length > 0;
  const namingKey = naming ? (naming.item ? libraryItemKey(naming.item) : 'new') : '';
  const weknoraWrite = collection?.group === 'mine' || !collection?.source_from_agent && ['editor', 'admin'].includes(collection?.permission);
  const remoteUpload = !local && collection && !searching && (source !== 'weknora' || weknoraWrite) &&
    !parents.some((item: any) => item.writeable === false)
    && collection.writeable !== false && (!parents.length || collection.nested_writeable !== false)
    && !['read', 'reader', 'viewer', 'read_only'].includes(collection.permission);
  const manualWrite = source === 'weknora' && remoteUpload && (!collection.type || collection.type === 'document');
  const showSpace = directory && !local && source !== 'tencent-docs' && category === 'all';
  const showPath = local && (directory || searching);
  const showType = !directory && (source === 'tencent-docs' || source === 'lexiang')
    && visible.some(item=>!item.is_folder && (item.file_type || item.item_type) && (item.file_type || item.item_type)!=='document');
  const showDate = !spaceList && visible.some(item=>item.updated_at || item.update_time || item.modified_time);
  const showOrigin = searching && !local && source !== 'tencent-docs';
  const detailColumn = showSpace || showPath || showType || showOrigin;
  const editableLibrary=source==='weknora'&&collection?.group==='mine'&&(!collection.type||collection.type==='document');
  const writeable=(k:any)=>(k.group==='mine'||!k.source_from_agent&&['admin','editor'].includes(k.permission))
    &&k.writeable!==false&&(!k.type||k.type==='document')&&!['read','reader','viewer','read_only'].includes(k.permission);
  const writeableTargets=libraryCollections(catalog).filter(k=>writeable(k)&&k.id!==collection?.id);
  const [otherCatalog,setOtherCatalog]=useState<{generation:string;bases:any[]}>();
  const wkAccount=status?.sources?.weknora;
  const canExport=source!=='weknora'&&Boolean(wkAccount&&!wkAccount.unavailable);
  const exportBases=canExport&&otherCatalog?.generation===wkAccount?.generation?otherCatalog?.bases:undefined;
  const canOrganize=Boolean(!directory&&(publicFiles||manualWrite||visible.some(referenceable)));
  const currentDestination=(publicFiles||manualWrite)&&!searching;
  const destinations=[
    ...(currentDestination?[{id:'current',name:heading}]:[]),
    ...(!publicFiles||parents.length||searching?[{id:'public',name:'公共资料'}]:[]),
    ...(source==='weknora'?writeableTargets.map(entry=>({id:entry.id,name:title(entry)})):[]),
    ...(canExport?(exportBases?.map(entry=>({id:entry.id,name:'WeKnora · '+title(entry)}))||[{id:'choose',name:'选择 WeKnora 知识库…'}]):[]),
  ];
  const account=status?.sources?.[source];
  const gallery=layout==='gallery';
  const recentVisits = (starred?favorites:visits).filter(visit => visit.source === 'local' || Boolean(visit.identity &&
    visit.identity === libraryIdentity(status?.sources?.[visit.source])));

  function updateVisits(change: (current: LibraryVisit[]) => LibraryVisit[]) {
    const next = change(host.get('library:visits', visits));
    setVisits(next);
    try {saveLibraryVisits(next);}
    catch {setNotice({text:'最近使用记录暂未写入本机'});}
  }

  function visitFor(item: any, target = collection, trail = parents, route = category) {
    if (!target?.id || !libraryItemId(item)) return;
    const identity = libraryIdentity(status?.sources?.[source]);
    if (!local && !identity) return;
    const node = (value: any) => ({id:libraryItemId(value), title:title(value), is_folder:Boolean(value.is_folder),
      ...(value.folder_path !== undefined ? {folder_path:value.folder_path} : {})});
    const visit: LibraryVisit = {
      source, identity, category:route, collection:String(target.id), collectionName:title(target),
      item:{...node(item), relative:item.relative, readable:item.readable},
      parents:trail.map(node), time:Date.now(),
    };
    return visit;
  }
  function favoriteVisit(item:any){
    const target=collection||[catalog?.public,...libraryCollections(catalog)].find(t=>t?.id===itemCollection(item));
    return visitFor(item,target,itemTrail(item,target));
  }
  function favorite(visit?:LibraryVisit) {
    return Boolean(visit&&favorites.some(saved=>libraryVisitKey(saved)===libraryVisitKey(visit)));
  }
  function toggleFavorite(visit?:LibraryVisit) {
    if(!visit)return;
    const id=libraryVisitKey(visit);
    const next=favorite(visit)?favorites.filter(row=>libraryVisitKey(row)!==id):[visit,...favorites];
    try{saveLibraryVisits(next,true);setFavorites(next)}catch{setFailure('无法保存收藏，请检查本机存储。')}
  }
  function remember(item: any, target = collection, trail = parents, route = category) {
    const visit=visitFor(item,target,trail,route);
    if(!visit)return;
    const key = libraryVisitKey(visit);
    updateVisits(previous => [visit, ...previous.filter(entry => libraryVisitKey(entry) !== key)].slice(0,100));
  }

  const statusRequest = useRef(0), formAccount = useRef('');
  async function loadStatus() {
    const request = ++statusRequest.current;
    try {
      const value = await rpc('library.status');
      if (!alive.current || request !== statusRequest.current) return;
      const account = value.sources[source];
      const identity = account && !account.unavailable
        ? JSON.stringify([account.connection_id, account.user_id, account.tenant_id, account.generation]) : '';
      if (!local && host.get(scope + ':view:' + source, emptyView).identity !== identity) {
        ++generation.current; pending.current = false; setBusy(false); setJob(null);
        clearSelection(); leavePreview(); setNotice(null);
        setEditor(null); setPanel(null); setComposing(false);
        setView({...emptyView, identity});
      }
      setStatus(value);
      if (source === 'weknora') {
        const linked = value.weknora_account;
        const key = linked ? JSON.stringify([linked.url, linked.username, linked.generation]) : '';
        if (key !== formAccount.current) {
          formAccount.current = key;
          setForm(previous => ({...previous, url:linked?.url || '', login_method:linked ? 'ldap' : 'email', email:linked?.username || '', password:''}));
        }
      }
    } catch (error) { if (alive.current) setFailure(errorText(error)); }
  }
  useEffect(() => {
    alive.current = true;
    void loadStatus();
    const unsubscribe = window.cowork.onEvents(events => {
      if (events.some(event => event.event === 'enterprise_changed' || event.event === 'library_disconnected')) void loadStatus();
    });
    return () => { unsubscribe(); alive.current = false; pending.current = false; ++generation.current; readRequest.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  const nameChanged = Boolean(naming && naming.value !== naming.initial);
  function defaultName(extension?: 'md' | 'txt') {return extension ? '未命名.' + extension : '未命名文档';}
  function changedDocument(draft: DocumentDraft, text: string) {
    return text !== draft.original || !draft.item && draft.name !== defaultName(draft.extension);
  }
  useLayoutEffect(() => {
    if (!registerLeave) return;
    registerLeave(async () => {
      if (composing||panel) return false;
      if (pending.current) return !(editor || naming);
      const text = editor ? await documentText(editor) : '';
      if (text === undefined) return false;
      return !(nameChanged || editor && changedDocument(editor, text)) ||
        await confirm('保留资料草稿？', '返回资料库后可继续编辑。', ['继续编辑', '保留并离开']) === 1;
    });
    return () => registerLeave();
  }, [editor, naming, nameChanged, registerLeave, confirm, composing, panel]);
  useLayoutEffect(() => {
    const field = nameInput.current;
    if (!field || !namingKey) return;
    field.focus();
    field.setSelectionRange(0, naming?.item && !naming.item.is_folder ? suffixStart(field.value) : field.value.length);
  }, [namingKey]);
  useLayoutEffect(() => {
    if (allInput.current) allInput.current.indeterminate = selectedCount > 0 && selectedCount < pickable.length;
  }, [selectedCount, pickable.length, preview, recycle]);

  function clearSelection() {
    setSelection(new Set());
    anchor.current = '';
    dismissMenu();
  }
  function choose(item: any, toggle = false, range = false) {
    const key = libraryItemKey(item);
    if (range && canPick(item)) {
      const ordered = pickable.map(libraryItemKey), first = ordered.indexOf(anchor.current), last = ordered.indexOf(key);
      if (first >= 0 && last >= 0) {
        setSelection(new Set(ordered.slice(Math.min(first, last), Math.max(first, last) + 1)));
        return;
      }
    }
    anchor.current = key;
    if (!toggle || !canPick(item)) setSelection(new Set([key]));
    else setSelection(previous => {
      const next = new Set([...previous].filter(id => pickable.some(entry => libraryItemKey(entry) === id)));
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }
  function focusRow(item: any) {
    const key = libraryItemKey(item);
    requestAnimationFrame(() => {
      [...(browser.current?.querySelectorAll<HTMLElement>('[data-library-row]') || [])]
        .find(node => node.dataset.libraryRow === key)?.querySelector<HTMLButtonElement>('.library-item-name')?.focus({preventScroll:true});
    });
  }
  function leavePreview() {
    readRequest.current?.abort();
    readRequest.current = null;
    setReading(false); setReadJob(null); setPreview(null); setFailure('');setFull(false);
  }
  async function perform<T>(action: (ticket: number) => Promise<T>, onFailure: (message: string) => void = setFailure): Promise<T | undefined> {
    if (!alive.current || pending.current) return;
    const ticket = ++generation.current;
    pending.current = true;
    setBusy(true); setFailure('');
    try {
      const result = await action(ticket);
      return ticket === generation.current ? result : undefined;
    } catch (error) {
      if (ticket === generation.current) onFailure(errorText(error));
    } finally {
      if (ticket === generation.current) {
        pending.current = false;
        setBusy(false); setJob(null);
      }
    }
  }
  const execute = <T = any,>(method: string, params: any = {}, onFailure?: (error: string) => void) =>
    perform<T>(ticket => operation(method, {source, ...params}, progress => {if (ticket === generation.current) setJob(progress);}), onFailure);
  const mutatePublic = async (method: string, params: any, onFailure?: (error: string) => void) => {
    if (pending.current) return;
    update({refreshRequired:true});
    const result = await execute(method, params, onFailure);
    host.set(publicRevisionKey, host.get(publicRevisionKey, 0) + 1);
    return result;
  };
  async function catalogLoad(refresh = false) {
    const result = await execute('library.catalog', {refresh});
    if (result) update({catalog:result});
    return result;
  }
  async function children(target = collection, trail = parents, nextPage = 1, term = '', preserve = false) {
    if (pending.current || (!target?.id && !term)) return false;
    leavePreview();
    if (nextPage === 1 && !preserve) clearSelection();
    else dismissMenu();
    const previousScroll = preview || recycle ? view.scroll || 0 : scroller.current?.scrollTop || 0;
    const publicRevision = host.get(publicRevisionKey, 0);
    const value = await execute(term ? 'library.search' : 'library.children', {
      collection:target?.id || '', parent:trail.length ? pathId(trail.at(-1)) : '', page:nextPage, ...(term ? {query:term} : {}),
    });
    if (!value) return false;
    const items = term ? (local ? value.items : list(value)) : local || source === 'weknora' ? value.items : value[0];
    const nextRows = appendLibraryRows(nextPage > 1 ? rows : [], items);
    const scroll = preserve || nextPage > 1 ? previousScroll : 0;
    update({collection:target, parents:trail, page:nextPage, rows:nextRows,
      ...(nextPage===1 ? {folderTree:value.folder_tree || []} : {}),
      more:term && !local ? false : local || source === 'weknora' ? value.has_more : Boolean(value[1]),
      loaded:true, searching:Boolean(term), searchTerm:term, unavailable:value.unavailable || [], total:value.total, scroll,
      ...(nextPage === 1 ? {refreshRequired:false, publicRevision} : {})});
    if (preserve) {
      const valid = new Set(nextRows.map(libraryItemKey));
      setSelection(previous => new Set([...previous].filter(key => valid.has(key))));
    }
    requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollTop = scroll; });
    return nextRows;
  }
  useEffect(() => {
    if (!connected) return;
    void (async () => {
      const result = await catalogLoad();
      if(!result)return;
      if(!local){
        const linked=source==='weknora'&&scope==='library'&&host.get<any>('library:team-target',null);
        if(linked){
          host.set('library:team-target',null);
          const target=[...result.shared,...result.mine,...result.others].find(k=>String(k.id)===linked.kb_id&&String(k.organization_id||'')===linked.organization_id);
          const account=status?.sources?.weknora;
          if(!target||account?.base_url!==linked.url||String(account?.tenant_id)!==linked.tenant_id){
            setFailure('当前账号无权读取关联知识库，请检查资料库连接。');return;
          }
          setRecent(false);setStarred(false);await children(target,[]);return;
        }
        if(view.refreshRequired&&collection)await children(collection,parents,1,searchTerm,true);
        return;
      }
      const retained = collection && [result.public, ...(result.mine || [])].some(item => item?.id === collection.id);
      const target = retained ? collection : !view.loaded ? result.public : null;
      update({projectsKey, loaded:true, ...(retained ? {} : {collection:target, parents:[], rows:[], more:false, page:1})});
      const publicChanged = target?.id === 'public' && view.publicRevision !== host.get(publicRevisionKey, 0);
      if (target && (!view.loaded || view.projectsKey !== projectsKey || view.refreshRequired || publicChanged)) {
        await children(target, retained ? parents : [], 1, retained ? searchTerm : '', retained);
      }
    })();
  }, [connected, projectsKey, view.identity]);
  useLayoutEffect(() => {
    if (scroller.current && !preview && !recycle) scroller.current.scrollTop = view.scroll || 0;
  }, [Boolean(preview), Boolean(recycle)]);

  async function discardName() {
    if (pending.current) return false;
    if (editor && !await discardDocument()) return false;
    if (nameChanged && await confirm('放弃当前命名？', '名称尚未保存。', ['继续编辑', '放弃修改']) !== 1) return false;
    setNaming(null);
    return true;
  }
  async function selectCollection(item: any) {
    if (!await discardName()) return;
    setRecent(false);
    setRecycle(null);
    update({query:''});
    await children(item, []);
  }
  async function all(nextCategory = category) {
    if (!await discardName()) return;
    setRecent(false);
    clearSelection(); leavePreview(); setRecycle(null);
    update({category:nextCategory, query:'', searchTerm:'', collection:null, parents:[], rows:[], page:1, more:false, searching:false, scroll:0, unavailable:[], loaded:true});
  }
  async function refresh() {
    if (recycle) { await showRecycle(); return; }
    if (!await discardName()) return;
    const current = await catalogLoad(true);
    if (current && (collection || searchTerm)) await children(collection, parents, 1, searchTerm, true);
  }
  async function browse(item: any) {
    if (pending.current || naming) return;
    if (spaceList) { await all('org:' + item.id); return; }
    if (directory) { await selectCollection(item); return; }
    if (!item.is_folder) {
      if (item.readable !== false) {
        const target = collection || libraryCollections(catalog).find(entry => String(entry.id) === itemCollection(item));
        await read(item, target);
      }
      else if (platformUrl(item)) await external(item);
      else setFailure('这份资料需要在原平台打开。');
      return;
    }
    await browseChildren(item);
  }
  async function browseChildren(item: any) {
    const id = itemCollection(item);
    const target = collection?.id === id ? collection : [...collections, personal].find(entry => entry?.id === id);
    if (!target) {
      if (!local && platformUrl(item)) await external(item);
      else setFailure('无法确认所属目录，请从资料来源中打开。');
      return false;
    }
    const trail = itemTrail(item, target);
    update({query:''});
    if (!await children(target, [...trail, item])) return false;
    remember(item, target, trail);
    return true;
  }
  function itemTrail(item: any, target: any) {
    if (!searching) return parents;
    const path = local ? String(item.relative || '').replace(/\\/g,'/').split('/').slice(0,-1).join('/')
      : source === 'weknora' ? item.folder_path : '';
    if (!path) return [];
    const parts = path.split('/').filter(Boolean);
    return parts.map((part: string, index: number) => {
      const id = parts.slice(0,index+1).join('/');
      return {id, title:part, is_folder:true, collection_id:target?.id, folder_path:id};
    });
  }
  const selectionFor = (item: any): LibrarySelection => ({collection:itemCollection(item), item:libraryItemId(item), title:title(item)});
  async function reference(entries: any[], whole = false) {
    if (!entries.length || !whole && !entries.every(referenceable)) return;
    const items = entries.map(item => whole ? {collection:String(item.id), item:'', title:title(item)} : selectionFor(item));
    const result = await perform(async () => { await onReference(source, items); return true; });
    if (result) setNotice({text:entries.length === 1 ? '已添加到当前对话：' + title(entries[0]) : '已添加 ' + entries.length + ' 份资料到当前对话'});
  }
  async function read(item: any, target = collection, trail = itemTrail(item, target), route = category) {
    leavePreview(); dismissMenu();
    const request = new AbortController();
    readRequest.current = request;
    setReading(true); setPreview({...item, data:null});
    try {
      const data = await operation('library.read', {source, ...selectionFor(item)}, value => {
        if (!request.signal.aborted) setReadJob(value);
      }, request.signal);
      if (!request.signal.aborted && alive.current) {
        setPreview({...item, data});
        remember(item, target, trail, route);
      } else if (data?.payload?.url) {
        void rpc('file.release_preview', {url:data.payload.url}).catch(error => console.warn('native_preview_release_failed', error.message));
      }
    } catch (error) {
      if (!request.signal.aborted && alive.current) setFailure(errorText(error));
    } finally {
      if (!request.signal.aborted && alive.current) {setReading(false); setReadJob(null);}
    }
  }
  async function showRecent(stars=false) {
    if (!await discardName()) return;
    clearSelection(); leavePreview(); setRecycle(null); setRecent(!(recent&&starred===stars));setStarred(stars);
    void loadStatus();
  }
  async function openRecent(visit: LibraryVisit, locationOnly = false) {
    if (pending.current) return;
    if (visit.source !== source) {
      setRecentTarget({visit, location:locationOnly});
      setSource(visit.source);
      return;
    }
    const entries = libraryCollections(catalog, local ? 'all' : visit.category);
    const target = [catalog?.public, personal, ...entries].find(entry => String(entry?.id) === visit.collection);
    if (!target || !local && visit.identity !== libraryIdentity(status?.sources?.[source])) {
      setFailure('此资料已不可用，请在原位置核对后重试。');
      return;
    }
    const item = {...visit.item, collection_id:visit.collection};
    const trail = visit.parents;
    const openFolder = item.is_folder && !locationOnly;
    const loaded = await children(target, openFolder ? [...trail, item] : trail);
    if (!loaded) return;
    update({category:visit.category, query:''});
    setRecent(false);
    if (openFolder) remember(item,target,trail,visit.category);
    else if (!locationOnly) await read(loaded.find(row => libraryItemId(row) === visit.item.id) || item,target,trail,visit.category);
    else focusRow(item);
  }
  useEffect(() => {
    if (!recentTarget || recentTarget.visit.source !== source || !connected || !catalog || busy) return;
    setRecentTarget(null);
    void openRecent(recentTarget.visit, recentTarget.location);
  }, [recentTarget, connected, catalog, busy]);
  const platformUrl = (item: any) => item.data?.url || item.url;
  async function external(item: any, reveal = false) {
    await perform(() => local ? rpc(reveal ? 'library.reveal' : 'library.external', {source, ...selectionFor(item)})
      : rpc('external.open', {url:platformUrl(item)}));
  }
  function canEdit(item: any) {
    return !folder(item) && (local ? item.editable : manualWrite && item.type === 'manual');
  }
  async function edit(item: any) {
    if (!canEdit(item) || editor) return;
    const file = await execute<FileSession>('library.edit_open', selectionFor(item));
    if (!file) return;
    const text = file.payload.kind === 'sheet' ? JSON.stringify({kind:'sheet', value:JSON.stringify(file.payload.snapshot)})
      : file.payload.content || '';
    leavePreview();
    setEditor({name:title(item),text,original:text,item,file,manual:!local,
      writing: !['sheet','html'].includes(file.payload.kind)?newWriting('write',[]):undefined});
  }
  function startDocument(extension?: 'md' | 'txt',mode:WritingMode='write', entries:any[]=[]) {
    if (pending.current || naming || (mode==='write'&&!currentDestination)) return;
    clearSelection();
    leavePreview();
    const selected=entries.length?entries:mode==='ai'?visible.filter(referenceable).slice(0,3):[];
    const refs=selected.filter(referenceable).map(selectionFor);
    const destination=currentDestination?'current':'public';
    if(destination==='public')extension='md';
    setEditor({name:defaultName(extension),text:'',original:'',extension,manual:!extension,destination,writing:newWriting(mode,refs)});
  }
  function documentText(draft: DocumentDraft) {
    return editorFlush.current ? perform(editorFlush.current) : Promise.resolve(draft.text);
  }
  async function discardDocument() {
    if (!editor) return true;
    if (pending.current || composing) return false;
    const text = await documentText(editor);
    if (text === undefined) return false;
    if (changedDocument(editor, text) &&
        await confirm('放弃未保存的修改？', '当前修改还没有保存。', ['继续编辑', '放弃修改']) !== 1) return false;
    setEditor(null);
    setFailure('');
    return true;
  }
  async function selectDestination(destination:string){
    if(!editor||editor.item)return;
    if(destination==='choose'){
      const other=await execute('library.catalog',{source:'weknora',generation:wkAccount.generation});
      if(!other)return;
      const bases=libraryCollections(other).filter(writeable);
      if(!bases.length){setFailure('WeKnora 暂无可写的文档知识库。');return}
      setOtherCatalog({generation:wkAccount.generation,bases});
      setNotice({text:'已加载可写知识库，请选择保存位置。'});
      return;
    }
    const manual=destination==='current'?manualWrite:destination!=='public';
    const extension=manual?undefined:editor.extension||'md';
    setEditor({...editor,destination,manual,extension,destinationGeneration:manual?wkAccount.generation:undefined,
      name:editor.name===defaultName(editor.extension)?defaultName(extension):editor.name});
  }
  async function saveDocument() {
    if (!editor || pending.current || composing) return;
    const draft = editor;
    const text = await documentText(draft);
    if (text === undefined) return;
    const filename = draft.name.trim();
    if (!filename || draft.manual && !text.trim()) {setFailure(draft.manual ? '请输入文档标题和正文。' : '请输入文件名。');return;}
    const name = draft.extension && !filename.toLowerCase().endsWith('.' + draft.extension) ? filename + '.' + draft.extension : filename;
    const elsewhere=draft.destination&&draft.destination!=='current';
    const target = elsewhere?draft.destination:draft.item ? itemCollection(draft.item) : collection?.id;
    const parent = !elsewhere&&parents.length ? pathId(location) : '';
    let payload: string | object = text;
    try {if (draft.file?.payload.kind === 'sheet') payload = JSON.parse(JSON.parse(text).value);}
    catch (error) {setFailure(errorText(error));return;}
    const change = {collection:target, parent, name, text, payload, item:draft.item ? libraryItemId(draft.item) : undefined, fingerprint:draft.file?.fingerprint};
    const method = draft.item ? 'library.edit_save' : draft.manual ? 'library.create_manual' : 'library.create_file';
    if(draft.manual&&source!=='weknora'&&(!canExport||draft.destinationGeneration!==wkAccount.generation||!exportBases?.some(item=>item.id===target))){
      setFailure('请重新选择 WeKnora 保存位置。');return;
    }
    const result=await (draft.manual
      ? execute(method,{...change,source:'weknora',generation:wkAccount.generation})
      : mutatePublic(method,{...change,source:'local'}));
    if (!result) return;
    setEditor(null);
    if(elsewhere){
      const name=destinations.find(v=>v.id===target)?.name||'资料库';
      if(target==='public'&&!local){
        setNotice({text:'已保存到本地公共资料'});
        return;
      }
      if(draft.manual&&source!=='weknora'){
        host.set(scope+':view:weknora',{...host.get(scope+':view:weknora',emptyView),refreshRequired:true});
        setNotice({text:'已存入「'+name+'」'});return;
      }
      const entry=target==='public'?catalog.public:writeableTargets.find(v=>v.id===target);
      if(entry){
        update({query:'',category:'all'});
        await children(entry,[]);
        await read(result,entry,[]);
      }
      setNotice({text:'已存入「'+name+'」'});return;
    }
    setNotice(result.notice ? {text:result.notice} : null);
    if (collection) {
      update({query:''});
      await children(collection, result.at_root ? [] : parents);
    }
    await read(result,collection,result.at_root ? [] : parents);
  }
  function capture(entries: any[], mode: Clipboard['mode']) {
    setClipboard({mode,items:entries.map(item => ({item:libraryItemId(item),revision:item.revision}))});
    setNotice({text:(mode === 'move' ? '已剪切 ' : '已复制 ') + entries.length + ' 项'});
  }
  async function paste(target = location) {
    if (!publicFiles || !clipboard || pending.current) return;
    const result = await mutatePublic('library.paste', {collection:'public', parent:target?.id === 'public' ? '' : pathId(target), ...clipboard});
    if (!result) return;
    if (clipboard.mode === 'move') {
      const moved = new Set(result.moved);
      const items = clipboard.items.filter(item => !moved.has(item.item));
      setClipboard(items.length ? {...clipboard,items} : null);
      if (moved.size) updateVisits(previous => previous.filter(visit => visit.source !== 'local' ||
        !moved.has(visit.item.id) && !visit.parents.some(parent => moved.has(parent.id))));
    }
    await children(collection,parents,1,searchTerm,true);
    if (result.added.length) setNotice({text:(clipboard.mode === 'move' ? '已移动 ' : '已复制 ') + result.added.length + ' 项'});
    reportFailures(result.failed);
  }
  async function importFiles(paths: string[]) {
    if (!paths.length || !publicFiles || naming) return;
    const result = await mutatePublic('library.import', {collection:'public', parent:parents.length ? pathId(location) : '', paths});
    if (!result) return;
    await children(collection, parents, 1, searchTerm, true);
    if (result.added.length) setNotice({text:'已添加 ' + result.added.length + ' 个文件'});
    reportFailures(result.failed);
  }
  async function scan(folder=false,assistant=false){
    try{
      const value=await rpc('dialog.choose',{kind:folder?'folder':'files'});
      const paths=folder?(value?[value]:[]):value;
      if(alive.current&&paths?.length)setPanel({kind:'scan',paths,assistant});
    }catch(error){setFailure(errorText(error))}
  }
  async function chooseFiles() {
    try {
      if (local) await importFiles(await rpc('dialog.choose', {kind:'files'}) || []);
      else if (source==='weknora'&&remoteUpload)await scan();
      else if (remoteUpload) {
        const path = await rpc('dialog.choose', {kind:'file'});
        if (!path) return;
        const result = await execute('library.upload', {path, collection:collection.id, parent:parents.length ? pathId(location) : ''});
        if (result) {
          setNotice({text:source === 'lexiang' && result.status === 'saved' ? '文件已上传' : '上传已提交，可在后台操作中核对结果。'});
          await children(collection, parents, 1, '', true);
        }
      }
    } catch (error) {setFailure(errorText(error));}
  }
  const openFolder = () => execute('library.open_folder', {collection:collection.id, parent:parents.length ? pathId(location) : ''});

  async function completePanel(result:any){
    const finished=panel;setPanel(null);
    if(!alive.current)return;
    if(finished?.kind==='new'||finished?.kind==='settings'){
      const id=String(result.id||collection?.id);
      const current=await catalogLoad(true);
      const target=libraryCollections(current).find(entry=>entry.id===id);
      if(!target){setNotice({text:'已保存，请刷新知识库列表核对。'});return}
      if(finished.kind==='new'){update({category:'mine'});await selectCollection(target)}
      else update({collection:target});
      setNotice({text:finished.kind==='new'?'已创建「'+target.name+'」':'知识库设置已保存'});
    }else if(finished?.kind==='move'){
      setNotice({text:'已提交移动和重新解析，请稍后刷新核对。'});
      clearSelection();await children(collection,parents);
    }else if(finished?.kind==='scan'){
      const added=result.submitted as {path:string;id:string}[];
      if(finished.assistant){
        setEditor(current=>current?.writing?{...current,writing:{...current.writing,refs:[...current.writing.refs,
          ...added.map(r=>({collection:collection.id,item:r.id,title:r.path.split(/[\\/]/).at(-1)!}))]}}:current);
      }
      await children(collection,parents,1,'',true);
      if(!finished.assistant)setPanel({kind:'uploads'});
      else setNotice({text:'已提交 '+added.length+' 份资料，可在传输中核对解析状态。'});
    }
  }
  async function removeKB(){
    if(!editableLibrary||await confirm('删除知识库？','将删除「'+title(collection)+'」及库内所有资料和索引，无法撤销。',['取消','删除知识库'])!==1||!alive.current)return;
    if(!await execute('library.kb_delete',{collection:collection.id,original:title(collection),generation:account.generation}))return;
    await all('all');update({catalog:null});await catalogLoad(true);setNotice({text:'知识库已删除'});
  }
  function moveRemote(entries:any[]){
    if(entries.some(item=>item.parse_status&&item.parse_status!=='completed')){
      setFailure('仅解析完成的文件可以跨知识库移动，请核对解析状态。');return;
    }
    setPanel({kind:'move',items:entries.map(libraryItemId)});
  }
  async function removeRemote(entries:any[]){
    if(!manualWrite||!entries.every(referenceable)||await confirm('删除资料？','将从「'+heading+'」永久删除 '+entries.length+' 份资料。',['取消','删除'])!==1||!alive.current)return;
    if(!await execute('library.kb_remove',{collection:collection.id,ids:entries.map(libraryItemId),generation:account.generation}))return;
    clearSelection();await children(collection,parents);setNotice({text:'删除请求已提交，请刷新核对。'});
  }
  async function disconnect(){
    if(await confirm('断开'+sourceName+'？','已选资料仍保留，重新连接后可继续使用。',['取消','断开'])!==1||!alive.current)return;
    await execute('library.logout');await loadStatus();
  }
  async function startName(item?: any) {
    if (!publicFiles || pending.current) return;
    if (naming) { nameInput.current?.focus(); return; }
    if (!item && searching) {
      if (!await children(collection, parents, 1)) return;
      update({query:''});
    }
    let name = item ? title(item) : '新建文件夹';
    if (!item) {
      const names = new Set(visible.map(row => title(row).toLocaleLowerCase()));
      for (let index = 2; names.has(name); index++) name = '新建文件夹 (' + index + ')';
    }
    clearSelection();
    setNaming({item, initial:name, value:name});
  }
  function cancelName() {
    if (!naming || pending.current) return;
    if (naming.item) focusRow(naming.item);
    else requestAnimationFrame(() => newFolderButton.current?.focus());
    setNaming(null);
  }
  async function saveName() {
    if (!naming) return;
    const draft = naming;
    const target = await mutatePublic(draft.item ? 'library.rename' : 'library.mkdir', {
      collection:'public', parent:parents.length ? pathId(location) : '',
      item:draft.item ? libraryItemId(draft.item) : undefined, revision:draft.item?.revision, name:draft.value,
    }, message => setNaming(current => current && {...current, error:message}));
    if (!target) return;
    setNaming(null);
    const nextRows = draft.item ? rows.map((row: any) => libraryItemKey(row) === libraryItemKey(draft.item) ? target : row) : [target, ...rows];
    update({rows:nextRows});
    if (draft.item && libraryItemId(draft.item) !== libraryItemId(target)) {
      const id = libraryItemId(draft.item);
      updateVisits(previous => previous.filter(visit => visit.source !== 'local' || visit.item.id !== id && !visit.parents.some(parent => parent.id === id)));
    }
    if (await children(collection, parents, 1, searchTerm, true)) focusRow(target);
    remember(target);
  }
  function reportFailures(items: {name: string; reason: string}[]) {
    if (items.length) setFailure(items.map(item => item.name + '：' + item.reason).join('。'));
  }
  async function trash(entries: any[]) {
    if (!publicFiles || !entries.length || pending.current || naming) return;
    const includesFolders = entries.some(item => item.is_folder);
    if (entries.length > 1 || includesFolders) {
      const listed = entries.slice(0, 6).map(title).join('、');
      const detail = listed + (entries.length > 6 ? ' 等 ' + entries.length + ' 项' : '') + '将移到公共资料回收站。'
        + (includesFolders ? '文件夹内的内容一并移入。' : '');
      if (await confirm('移到回收站？', detail, ['取消', '移到回收站']) !== 1 || !alive.current) return;
    }
    const result = await mutatePublic('library.trash', {collection:'public', items:entries.map(item => ({item:libraryItemId(item), revision:item.revision}))});
    if (!result) return;
    const moved = new Set(result.moved);
    const remaining = rows.filter((item: any) => !moved.has(libraryItemId(item)));
    update({rows:remaining});
    const failed = entries.filter(item => !moved.has(libraryItemId(item)));
    setSelection(previous => new Set([...previous].filter(key => failed.some(item => libraryItemKey(item) === key))));
    anchor.current = '';
    if (result.moved.length) {
      updateVisits(previous => previous.filter(visit => visit.source !== 'local' ||
        !moved.has(visit.item.id) && !visit.parents.some(parent => moved.has(parent.id))));
      await children(collection, parents, 1, searchTerm, true);
      setNotice({text:'已将 ' + result.moved.length + ' 项移到回收站', undo:result.id});
    }
    reportFailures(result.failed);
  }
  async function showRecycle() {
    if (!await discardName()) return;
    const records = await execute<RecycleBatch[]>('library.trash_list');
    if (records) { leavePreview(); clearSelection(); setRecycle(records); }
  }
  async function closeRecycle() {
    if (view.refreshRequired && !await children(collection, parents, 1, searchTerm, true)) return;
    setRecycle(null);
  }
  async function restore(id: string) {
    const result = await mutatePublic('library.restore', {id});
    if (!result) return;
    if (recycle) await showRecycle();
    else if (collection && result.restored.length) {
      const updated = await children(collection, parents, 1, searchTerm, true);
      const restored = new Set(result.restored);
      if (updated) {
        const first = updated.find(item => restored.has(libraryItemId(item)));
        if (first) focusRow(first);
      }
    }
    if (result.restored.length) setNotice({text:'已还原 ' + result.restored.length + ' 项'});
    reportFailures(result.failed);
  }

  function showMenu(item: any | undefined, trigger: HTMLButtonElement | null, point?: {x: number; y: number}) {
    if (busy || naming || !item && !publicFiles) return;
    const items = item && selection.has(libraryItemKey(item)) ? chosen : item ? [item] : [];
    const rect = trigger?.getBoundingClientRect();
    setMenu({row:item, items, anchor:{x:point?.x ?? rect?.left ?? 0, below:point?.y ?? rect?.bottom ?? 0, above:point?.y ?? rect?.top ?? 0, trigger}});
  }
  function openMenu(kind: Exclude<Menu['kind'], 'recent' | undefined>, trigger: HTMLButtonElement) {
    const rect = trigger.getBoundingClientRect();
    setMenu(menu?.kind === kind ? null : {kind,items:[],anchor:{x:rect.left, below:rect.bottom, above:rect.top, trigger}});
  }
  async function switchSource(next: string) {
    if (!await discardName()) return;
    setRecent(false); setRecentTarget(null);leavePreview();setRecycle(null);setSource(next);
  }
  async function goUp() {
    if (!await discardName()) return;
    if (parents.length) {
      update({query:''});
      if (await children(collection,parents.slice(0,-1))) focusRow(parents.at(-1));
    } else await all(!collection && category.startsWith('org:') ? 'spaces' : category);
  }
  function keys(event: KeyboardEvent<HTMLElement>) {
    const target = event.target as HTMLElement;
    if(panel||event.nativeEvent.isComposing)return;
    if(preview&&!editor&&event.key==='Escape'&&!(event.target as HTMLElement).closest('input,textarea')){event.preventDefault();if(full)setFull(false);else leavePreview();return}
    if (editor && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {event.preventDefault();void saveDocument();return;}
    if (editor && event.key === 'Escape') {event.preventDefault();void discardDocument();return;}
    if (target.closest('input:not([type="checkbox"]), textarea, select, [contenteditable="true"]') || busy || naming || recycle || preview || editor || recent) return;
    const command = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
    const index = visible.findIndex(item => libraryItemKey(item) === target.closest<HTMLElement>('[data-library-row]')?.dataset.libraryRow);
    const item = visible[index] || chosen[0];
    if (key === 'escape' && selection.size) {
      event.preventDefault(); clearSelection();
    } else if (command && key === 'a' && pickable.length) {
      event.preventDefault(); dismissMenu(); setSelection(new Set(pickable.map(libraryItemKey)));
    } else if (command && ['c','x'].includes(key) && publicFiles && (chosen.length || item) && !window.getSelection()?.toString()) {
      event.preventDefault(); capture(chosen.length ? chosen : [item],key === 'x' ? 'move' : 'copy');
    } else if (command && key === 'v' && publicFiles && clipboard) {
      event.preventDefault(); void paste();
    } else if (command && event.shiftKey && key === 'n' && publicFiles) {
      event.preventDefault(); void startName();
    } else if (command && key === 'z' && publicFiles && notice?.undo) {
      event.preventDefault(); void restore(notice.undo);
    } else if (key === 'f2' && publicFiles && item && chosen.length <= 1) {
      event.preventDefault(); void startName(chosen[0] || item);
    } else if (key === 'delete' && publicFiles && (chosen.length || item) && !event.shiftKey) {
      event.preventDefault(); void trash(chosen.length ? chosen : [item]);
    } else if ((event.shiftKey && key === 'f10') || key === 'contextmenu') {
      if (!item && !publicFiles) return;
      event.preventDefault(); showMenu(item, target.closest('button'));
    } else if (key === 'enter' && index >= 0 && target.matches('.library-item-name')) {
      event.preventDefault();
      void browse(visible[index]);
    } else if (command && key === ' ' && item && canPick(item)) {
      event.preventDefault(); choose(item, true);
    } else if (event.altKey && ['arrowleft', 'arrowup'].includes(key) && (parents.length || collection && !publicFiles || category.startsWith('org:'))) {
      event.preventDefault(); void goUp();
    } else if (key === 'f5') {
      event.preventDefault(); void refresh();
    } else if (key === 'f3') {
      event.preventDefault(); setSearchOpen(true);requestAnimationFrame(()=>searchInput.current?.focus());
    } else if (index >= 0 && ['arrowup', 'arrowdown'].includes(key)) {
      const next = visible[Math.max(0, Math.min(index + (key === 'arrowup' ? -1 : 1), visible.length - 1))];
      event.preventDefault();
      focusRow(next);
    }
  }

  function menuEntry(Icon: typeof Plus, label: string, action: () => void, shortcut?: string, dangerous = false) {
    return <button type="button" role="menuitem" className={dangerous ? 'error-text' : undefined} onClick={() => {
      dismissMenu(); action();
    }}><Icon size={15}/><span>{label}</span>{shortcut && <kbd>{shortcut}</kbd>}</button>;
  }
  const clipboardControls = (items: any[]) => publicFiles && items.length > 0 && <>
    {menuEntry(Scissors, '剪切', () => capture(items,'move'), 'Ctrl+X')}
    {menuEntry(Copy, '复制', () => capture(items,'copy'), 'Ctrl+C')}
  </>;
  const recentMenu = menu?.kind === 'recent' ? menu.row as LibraryVisit : null;
  const renderedMenu = menu && createPortal(<SidebarMenu anchor={menu.anchor} onClose={dismissMenu}
    className={menu.kind === 'source' ? 'library-source-menu' : menu.kind==='collection'?'library-menu library-collections':'library-menu'}
    matchTriggerWidth={menu.kind === 'source'}
    label={menu.kind === 'source' ? '选择资料空间' : menu.kind === 'create' ? '添加' : menu.items.length > 1 ? '所选资料操作' : '资料操作'}
    first={menu.kind === 'source' ? sources.map(([id,name]) => {
      return <button key={id} role="menuitemradio" aria-checked={source === id} onClick={() => {dismissMenu();void switchSource(id);}}>
        <LibraryMark source={id}/><span>{name}</span>{source === id && <Check size={15}/>}
      </button>;
    }) : menu.kind==='collection'?<>
      {local?<>{catalog?.public&&menuEntry(Folder,'公共资料',()=>void selectCollection(catalog.public))}
        {menuEntry(BookOpen,'项目资料',()=>void all())}</>:<>
        {personal&&menuEntry(Folder,title(personal),()=>void selectCollection(personal))}
        {menuEntry(BookOpen,labels.all,()=>void all('all'))}
        {labels.mine&&menuEntry(Folder,labels.mine,()=>void all('mine'))}
        {source!=='tencent-docs'&&menuEntry(Users,labels.groups,()=>void all('spaces'))}
        {source==='weknora'&&menuEntry(Plus,'新建知识库',()=>setPanel({kind:'new'}))}
      </>}
      {!!collections.length&&<div className="sidebar-menu-separator" role="separator"/>}
      {collections.map(item=><Fragment key={item.id}>{menuEntry(local?Folder:BookOpen,title(item),()=>void selectCollection(item))}</Fragment>)}
    </>:menu.kind==='manage'?<>
      {menuEntry(RefreshCw,'刷新资料',()=>void refresh(),'F5')}
      {!local&&collection&&!searching&&menuEntry(Link2,personal?.id===collection.id?'引用个人文件':labels.collection,()=>void reference([collection],true))}
      {publicFiles&&menuEntry(ExternalLink,'在资源管理器中打开当前目录',()=>void openFolder())}
      {publicFiles&&menuEntry(Trash2,'公共资料回收站',()=>void showRecycle())}
      {source==='weknora'&&collection&&collection.indexing_strategy?.wiki_enabled!==false&&menuEntry(BookOpen,'查看 Wiki',()=>setPanel({kind:'wiki'}))}
      {editableLibrary&&menuEntry(Settings2,'知识库设置',()=>setPanel({kind:'settings'}))}
      {!local&&menuEntry(LogOut,'断开连接',()=>void disconnect())}
      {editableLibrary&&menuEntry(Trash2,'删除知识库',()=>void removeKB(),undefined,true)}
    </>:menu.kind==='create'?<>
      {menuEntry(Upload,local?'添加文件':'上传文件',()=>void chooseFiles())}
      {manualWrite&&menuEntry(FolderPlus,'上传文件夹',()=>void scan(true))}
      {publicFiles&&menuEntry(FolderPlus,'文件夹',()=>void startName(),'Ctrl+Shift+N')}
      {currentDestination&&<>
        <div className="sidebar-menu-separator" role="separator"/>
        {menuEntry(Pencil,local?'Markdown 文档':'专注写作',()=>start('write'),local?'.md':undefined)}
        {local&&menuEntry(FileText,'纯文本',()=>startDocument('txt'),'.txt')}
        {menuEntry(Columns2,'对照原文',()=>start('compare',chosen))}
        {menuEntry(Sparkles,'AI 整理',()=>start('ai',chosen))}
      </>}
      {source==='weknora'&&<><div className="sidebar-menu-separator" role="separator"/>
        {menuEntry(Plus,'新建知识库',()=>setPanel({kind:'new'}))}</>}

    </> : recentMenu ? <>
      {menuEntry(FolderOpen, '打开', () => void openRecent(recentMenu), 'Enter')}
      {menuEntry(MapPin, '打开所在位置', () => void openRecent(recentMenu,true))}
      {menuEntry(Star,favorite(recentMenu)?'取消收藏':'收藏资料',()=>toggleFavorite(recentMenu))}
      {!starred&&menuEntry(X,'从最近移除',()=>updateVisits(entries=>entries.filter(item=>libraryVisitKey(item)!==libraryVisitKey(recentMenu))))}
    </> : <>
      {menu.row && menu.items.length === 1 && <>
        {menuEntry(menu.row.is_folder ? FolderOpen : FileText, '打开', () => void browse(menu.row), 'Enter')}
        {publicFiles && menu.row.is_folder && menuEntry(FolderPlus, '在此新建', () => void browseChildren(menu.row).then(opened => {
          if (opened && newFolderButton.current) openMenu('create', newFolderButton.current);
        }))}
        {source === 'lexiang' && !menu.row.is_folder && menu.row.has_children && menuEntry(Folder, '浏览子页面', () => void browseChildren(menu.row))}
        {!directory&&menuEntry(Star,favorite(favoriteVisit(menu.row))?'取消收藏':'收藏资料',()=>toggleFavorite(favoriteVisit(menu.row)))}
        {canOrganize&&referenceable(menu.row)&&menuEntry(Columns2,'对照原文',()=>start('compare',[menu.row]))}
        {canEdit(menu.row) && menuEntry(Pencil, '编辑', () => void edit(menu.row))}
      </>}
      {menu.items.length > 0 && menu.items.every(referenceable) && menuEntry(Plus, '添加到当前对话', () => void reference(menu.items))}
      {manualWrite&&menu.items.length>0&&menu.items.every(referenceable)&&<>
        {menuEntry(MoveRight,'移动到知识库',()=>moveRemote(menu.items))}
        {menuEntry(Trash2,'删除资料',()=>void removeRemote(menu.items),undefined,true)}
      </>}
      {clipboardControls(menu.items)}
      {menu.row && menu.items.length === 1 && <>
        {publicFiles && menu.row.is_folder && clipboard && menuEntry(ClipboardPaste, '粘贴到此文件夹', () => void paste(menu.row))}
        {publicFiles && menuEntry(Pencil, '重命名', () => void startName(menu.row), 'F2')}
        {local && (menu.row.is_folder
          ? menuEntry(ExternalLink, '在资源管理器中打开', () => void execute('library.open_folder', {collection:itemCollection(menu.row),parent:pathId(menu.row)}))
          : menuEntry(ExternalLink, '在本机打开', () => void external(menu.row)))}
        {local && menuEntry(MapPin, '在资源管理器中显示', () => void external(menu.row, true))}
        {!local && platformUrl(menu.row) && menuEntry(ExternalLink, source === 'weknora' ? '在 WeKnora 打开知识库' : '在原平台打开', () => void external(menu.row))}
      </>}
      {!menu.row && <>
        {clipboard && menuEntry(ClipboardPaste, '粘贴', () => void paste(), 'Ctrl+V')}
        {menuEntry(FolderPlus, '新建文件夹', () => void startName(), 'Ctrl+Shift+N')}
        {menuEntry(RefreshCw, '刷新', () => void refresh(), 'F5')}
      </>}
    </>} last={!menu.kind && publicFiles && menu.items.length > 0 && menuEntry(Trash2, '移到回收站', () => void trash(menu.items), 'Del', true)}/>, document.body);

  const searchBox = !preview && !recycle && !editor && !recent && <form className="page-search library-search" role="search" onSubmit={event => {
    event.preventDefault();
    if (catalogSearch || !collection && !query.trim()) return;
    void children(collection, parents, 1, query.trim());
  }}>
    <input ref={searchInput} type="search" aria-label="搜索资料" placeholder={spaceList ? '搜索' + labels.groups
      : local ? (directory ? '搜索项目' : '搜索文件名') : source === 'weknora' && collection ? '搜索库内资料' : labels.search}
      value={query} disabled={Boolean(naming)} onChange={event => {
        const value = event.target.value;
        update({query:value});
        if (searching && !value.trim()) {
          if (collection) void children(collection, parents, 1);
          else void all();
        }
      }}/>
    <button className="icon-button" type="submit" aria-label="搜索" disabled={busy || Boolean(naming)}><Search size={17}/></button>
  </form>;
  const nameEditor = naming && <form className="library-row library-naming" onSubmit={event => {event.preventDefault(); void saveName();}}
    onKeyDown={event => {if (event.key === 'Escape') {event.stopPropagation(); cancelName();}}}>
    <div>
      {!naming.item || naming.item.is_folder ? <Folder size={17}/> : <FileText size={17}/>}
      <input ref={nameInput} required value={naming.value} readOnly={busy}
        aria-label={naming.item ? '新名称' : '文件夹名称'} aria-invalid={Boolean(naming.error)} aria-describedby={naming.error ? 'library-name-error-' + scope : undefined}
        onChange={event => setNaming({...naming, value:event.target.value, error:undefined})}/>
      <button type="submit" className="icon-button" aria-label="确认名称" title="确认名称 · Enter" disabled={busy}><Check size={17}/></button>
      <button type="button" className="icon-button" aria-label="取消命名" title="取消命名 · Esc" disabled={busy} onClick={cancelName}><X size={17}/></button>
    </div>
    {naming.error && <p role="alert" className="error-text" id={'library-name-error-' + scope}>{naming.error}</p>}
  </form>;
  const treeView = gallery && collection && !searching && (local || source==='weknora');
  const treeFolders = treeView ? visible.filter(folder) : [];
  const showTree = treeView && (treeFolders.length>0 || parents.length>0);
  const mainRows = showTree ? visible.filter(item=>!folder(item)) : visible;
  const folderInsert = mainRows.findIndex(item => !item.is_folder);

  async function navigateTree(trail:any[]) {
    if (!await discardName()) return;
    update({query:''});
    if (await children(collection,trail) && trail.length) remember(trail.at(-1),collection,trail.slice(0,-1));
  }

  const listing=!preview&&!editor&&!recycle&&!recent;
  const breadcrumb = listing && (parents.length > 0 || collection && !publicFiles || category.startsWith('org:'));
  const icon=(label:string,Icon:typeof Plus,action:()=>void,selected?:boolean)=> <button className="icon-button" aria-label={label}
    title={label} aria-pressed={selected} disabled={busy||composing} onClick={action}><Icon size={17}/></button>;
  const favoriteButton=(item:any)=>{
    const visit=favoriteVisit(item);
    return visit&&icon(favorite(visit)?'取消收藏':'收藏资料',Star,()=>toggleFavorite(visit),favorite(visit));
  };
  function renderRow(item:any,inTree=false) {
    const key = libraryItemKey(item);
    const selected = selection.has(key);
    const isFolder = folder(item), name = title(item), ext = isFolder ? name.length : suffixStart(name);
    const meta = showPath ? (directory ? item.path : item.relative) : showSpace ? (item.sharedWith?.join('、') || (item.group === 'mine' ? '我的知识库' : ''))
      : showOrigin ? title([...collections, collection].find(entry => entry?.id === itemCollection(item)) || {title:'—'})
      : isFolder ? '' : item.file_type || item.item_type || '';
    const disclosure = (event: MouseEvent<HTMLButtonElement>) => showMenu(item, event.currentTarget);
    if (namingKey === key) return nameEditor;
    return <div className={'library-row' + (selected ? ' library-selected' : '') + (isFolder?' lib-folder':'')} data-library-row={key}
        onContextMenu={event => {
          if (directory) return;
          event.preventDefault(); event.stopPropagation();
          showMenu(item, event.currentTarget.querySelector('.library-item-name'), {x:event.clientX, y:event.clientY});
        }}
        onClick={event => {
          if ((event.target as HTMLElement).closest('button,.library-check')) return;
          void browse(item);
        }}>
        {!directory && <label className="library-check">{canPick(item) &&
          <input type="checkbox" aria-label={'选择 ' + name} disabled={busy || Boolean(naming)} checked={selected}
            onClick={event => {rangePick.current = event.shiftKey;}}
            onChange={() => {choose(item,true,rangePick.current);rangePick.current = false;}}/>}</label>}
        <button type="button" className="library-item-name" disabled={busy || Boolean(naming)}
          title={item.relative || name} aria-label={name} onClick={() => void browse(item)}>
          {gallery&&!inTree&&<LibraryCover source={source} item={item} folder={isFolder} collection={directory&&!local} space={spaceList}/>}
          <span className="lib-caption">
            {inTree && <FolderMark name={name}/>}
            {isFolder?(!gallery&&(spaceList?<Users size={17}/>:directory&&!local?<BookOpen size={17}/>:<Folder size={17}/>)):<FileMark item={item}/>}
            <span className="library-name"><span>{name.slice(0, ext)}</span>{ext < name.length && <span>{name.slice(ext)}</span>}</span>
          </span>
        </button>
        {!gallery&&detailColumn && <span className="library-item-meta" title={meta}>{meta}</span>}
        {!gallery&&showDate&&<time className="library-date">{date(item.updated_at || item.update_time || item.modified_time)}</time>}
        {!directory&&<span className="lib-star">{favoriteButton(item)}</span>}
        {directory ? <ChevronRight size={16} className="library-row-more" aria-hidden="true"/> : <button type="button" className="icon-button library-row-more" aria-haspopup="menu"
          aria-expanded={Boolean(menu?.row && libraryItemKey(menu.row) === key)} aria-label={'操作 ' + name} title="更多操作" disabled={busy || Boolean(naming)} onClick={disclosure}><Ellipsis size={17}/></button>}
      </div>;
  }
  const start=(mode:WritingMode,items:any[]=[])=>startDocument(local?'md':undefined,mode,items);
  const extLabel=local?'在本机打开':source==='weknora'?'在 WeKnora 打开知识库':'在原平台打开';
  const readScope=scope+':'+source+':'+view.identity;
  const previewItems=visible.filter(referenceable);
  const selectButton=<button className="icon-button library-picker" title="切换目录" aria-label="切换目录" aria-haspopup="menu"
    aria-expanded={menu?.kind==='collection'} disabled={busy} onClick={e=>openMenu('collection',e.currentTarget)}><ChevronDown size={16}/></button>;
  return <div className={'library-space library-hub'+(full?' library-full':'')}>
    {!editor&&!full&&<nav className="library-spaces" aria-label="资料空间">
      <div className="library-source-tabs">{sources.map(([id,name])=><button type="button" key={id}
        aria-current={source===id&&!recent?'page':undefined} disabled={busy} onClick={()=>void switchSource(id)}>
        <LibraryMark source={id}/><span>{id==='local'?'本地资料':name}</span></button>)}</div>
      <button className="library-source-select" aria-label={'选择资料空间 · '+sourceName} aria-haspopup="menu"
        aria-expanded={menu?.kind==='source'} disabled={busy} onClick={event=>openMenu('source',event.currentTarget)}>
        <LibraryMark source={source}/><span>{sourceName}</span><ChevronDown size={15}/></button>
      <span className="lib-spacer"/>
      {icon('最近',Clock3,()=>void showRecent(),recent&&!starred)}
      {icon('收藏',Star,()=>void showRecent(true),recent&&starred)}
      {source==='weknora'&&connected&&icon('传输',CloudUpload,()=>setPanel({kind:'uploads'}))}
    </nav>}
    <section className="library-main" aria-label={sourceName} onKeyDown={keys}>
      {(connected || recent) && <header className="library-heading">
        <div className="library-location">
          {breadcrumb && <button className="icon-button" aria-label="返回上一级" title="返回上一级 · Alt+↑" disabled={busy} onClick={() => void goUp()}><ArrowLeft size={17}/></button>}
          {(preview || recycle || editor) && <button className="icon-button" aria-label="返回列表" title="返回列表" disabled={busy||composing}
            onClick={() => editor ? void discardDocument() : recycle ? void closeRecycle() : leavePreview()}><ArrowLeft size={17}/></button>}
          {breadcrumb && <nav aria-label="当前位置" className="library-breadcrumb">
            {category.startsWith('org:') && <span><button disabled={busy} onClick={() => void all('spaces')}>{labels.groups}</button><ChevronRight size={13}/></span>}
            {collection && !publicFiles && collection.id !== personal?.id && <span><button disabled={busy} onClick={() => void all()}>{categoryTitle}</button><ChevronRight size={13}/></span>}
            {parents.length > 0 && <span><button disabled={busy} onClick={async () => {if (await discardName()) {update({query:''});void children(collection, []);}}}>{title(collection)}</button><ChevronRight size={13}/></span>}
            {parents.slice(0, -1).map((item: any, index: number) => <span key={pathId(item)}>
              <button disabled={busy} onClick={async () => {if (await discardName()) {update({query:''});void children(collection, parents.slice(0, index + 1));}}}>{title(item)}</button><ChevronRight size={13}/>
            </span>)}
            <h2 aria-current="location" title={heading}>{heading}</h2>
          </nav>}
          {editor && !editor.item ? <input className="library-editor-name" aria-label={editor.manual ? '文档标题' : '文件名'} autoFocus value={editor.name} disabled={busy||composing}
            onFocus={event=>event.target.select()} onChange={event => setEditor({...editor, name:event.target.value})}/>
            : !breadcrumb && <h2 title={preview?title(preview):undefined}>{editor?.name || (preview ? title(preview) : recent ? starred?'收藏':'最近' : recycle ? '回收站' : searching && !local && source !== 'weknora' ? '搜索结果' : heading)}</h2>}
          {listing&&selectButton}
          {listing&&<button className="icon-button" aria-label="资料库操作" title="资料库操作" aria-haspopup="menu" disabled={busy}
            onClick={e=>openMenu('manage',e.currentTarget)}><Ellipsis size={17}/></button>}
        </div>
        {editor&&<>
          {!editor.item&&destinations.length>1?<select className="lib-destination" aria-label="保存位置" disabled={busy||composing}
            value={editor.destination} onChange={event=>void selectDestination(event.target.value)}>{destinations.map(entry=><option key={entry.id} value={entry.id}>{entry.name}</option>)}</select>
            :<span className="lib-destination" title={editor.item?heading:destinations[0]?.name}>{editor.item?heading:destinations[0]?.name}</span>}
          <button type="button" className="primary" disabled={busy||composing} onClick={()=>void saveDocument()}><Check size={16}/>保存</button></>}
        {listing&&<div className="library-toolbar">
          {icon('搜索资料',Search,()=>{setSearchOpen(!searchOpen);requestAnimationFrame(()=>searchInput.current?.focus())},searchOpen)}
          <div className="lib-views" role="group" aria-label="资料视图">
            {icon('立体书架',LibraryBig,()=>{setLayout('gallery');if(scroller.current)scroller.current.scrollTop=0},gallery)}
            {icon('清单管理',List,()=>{setLayout('list');if(scroller.current)scroller.current.scrollTop=0},!gallery)}
          </div>
          {canOrganize&&<button className="lib-ai" title="AI 整理" aria-label="AI 整理" disabled={busy||Boolean(naming)} onClick={()=>start('ai',chosen)}><Sparkles size={17}/><span>AI 整理</span></button>}
          {publicFiles&&clipboard&&icon('粘贴到当前文件夹',ClipboardPaste,()=>void paste())}
          {local&&directory&&<button className="primary" onClick={()=>addProject(false)}><FolderPlus size={16}/>新建项目</button>}
          {source==='weknora'&&directory&&<button className="primary" disabled={busy} onClick={()=>setPanel({kind:'new'})}><Plus size={16}/>新建知识库</button>}
          {(publicFiles||remoteUpload)&&<button type="button" ref={newFolderButton} className="primary" disabled={busy||Boolean(naming)}
            aria-haspopup="menu" aria-expanded={menu?.kind==='create'} onClick={event=>openMenu('create',event.currentTarget)}><Plus size={16}/>添加<ChevronDown size={14}/></button>}
        </div>}
        {preview&&!editor&&<div className="library-document-tools">
          {favoriteButton(preview)}
          {canEdit(preview)&&icon('编辑',Pencil,()=>void edit(preview))}
          {source==='lexiang'&&preview.has_children&&icon('浏览子页面',FolderOpen,()=>void browseChildren(preview))}
          {(local||platformUrl(preview))&&icon(extLabel,ExternalLink,()=>void external(preview))}
          {icon(full?'退出专注阅读':'专注阅读',full?Minimize2:Expand,()=>setFull(!full))}
          <button className="primary" disabled={busy||preview.readable===false} onClick={()=>void reference([preview])}><Plus size={16}/>添加到当前对话</button>
        </div>}
        {(searchOpen||query||searching)&&searchBox}
      </header>}
      <JobProgress job={readJob || job}/>
      {failure && <ErrorState message={failure}/>}
      {notice && <div className="library-notice" role="status"><span>{notice.text}</span>
        {notice.undo && <button type="button" className="text-link" disabled={busy} onClick={() => void restore(notice.undo!)}>撤销</button>}
        <button type="button" className="icon-button" aria-label="关闭提示" onClick={() => setNotice(null)}><X size={15}/></button>
      </div>}
      {recent ? <div className="library-list-scroll library-recent-list" data-detail>
        {recentVisits.length > 0 && <div className="library-columns">
          <span className="library-name-heading">名称</span><span className="library-item-meta">位置</span><span className="library-date">最近使用</span>
        </div>}
        {recentVisits.map(visit => {
          const name = visit.item.title, where = [visit.source === 'local' ? '' : sources.find(([id]) => id === visit.source)?.[1],
            visit.collectionName, visit.parents.at(-1)?.title].filter(Boolean).join(' / ');
          const context = (trigger: HTMLButtonElement, event?: MouseEvent) => {
            const rect = trigger.getBoundingClientRect();
            setMenu({kind:'recent', row:visit, items:[], anchor:{x:event?.clientX ?? rect.left, below:event?.clientY ?? rect.bottom,
              above:event?.clientY ?? rect.top, trigger}});
          };
          return <div className="library-row" key={libraryVisitKey(visit)}
            onContextMenu={event => {
              const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.library-row-more');
              if (trigger) {event.preventDefault();context(trigger,event);}
            }}>
            <button type="button" className="library-item-name" title={name} disabled={busy} onClick={() => void openRecent(visit)}>
              {visit.item.is_folder ? <Folder size={17}/> : <FileText size={17}/>}<span className="library-name"><span>{name}</span></span>
            </button>
            <span className="library-item-meta" title={where}>{where}</span>
            <time className="library-date">{new Date(visit.time).toLocaleString('zh-CN', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time>
            <button type="button" className="icon-button library-row-more" aria-label={'操作 ' + name} aria-haspopup="menu"
              onClick={event => context(event.currentTarget)}><Ellipsis size={17}/></button>
          </div>;
        })}
        {!recentVisits.length && <Empty icon={Clock3} title={starred?'暂无收藏':'暂无最近资料'} detail=""/>}
      </div> : !connected ? <div className="library-connection">
        <h2><LibraryMark source={source}/>连接 {sourceName}</h2>
        {status?.sources[source]?.error && !failure && <ErrorState message={status.sources[source].error}/>}
        {source === 'tencent-docs' ? <div className="button-row">
          <button className="primary" disabled={busy} onClick={async () => {
            const result = await execute('library.authorize');
            if (result) {setAuthUrl(result.url); await perform(() => rpc('external.open', {url:result.url}));}
          }}><ExternalLink size={16}/>在浏览器授权</button>
          {authUrl && <button className="secondary" disabled={busy} onClick={async () => { if (await execute('library.confirm')) await loadStatus(); }}>已完成授权</button>}
        </div> : <form onSubmit={async event => {
          event.preventDefault();
          if (await execute('library.login', form)) {setForm({...form, password:'', token:''}); await loadStatus();}
        }}>
          {source === 'weknora' && <div className="segmented" role="group" aria-label="登录方式">
            {[['email','邮箱账号'], ['ldap','LDAP 账号']].map(([method, label]) =>
              <button key={method} type="button" aria-pressed={form.login_method === method}
                className={form.login_method === method ? 'selected' : ''} disabled={busy}
                onClick={() => setForm({...form, login_method:method})}>{label}</button>)}
          </div>}
          <div className="form-grid">{(source === 'weknora' ? [['url', '服务地址', 'url'],
            ['email', form.login_method === 'ldap' ? '用户名' : '邮箱地址', form.login_method === 'ldap' ? 'text' : 'email'], ['password', '密码', 'password']]
            : [['company', '企业标识', 'text'], ['token', '访问令牌', 'password']]).map(([key, label, type]) =>
            <Field key={key} label={label} wide><input required type={type} autoComplete="off" value={form[key as keyof typeof form]} onChange={event => setForm({...form, [key]:event.target.value})}/></Field>)}</div>
          <button className="primary" disabled={busy}><Link2 size={16}/>连接</button>
        </form>}
      </div> : <>
        {editor && <div className="library-document library-editor" inert={busy}>
          {editor.file && ['sheet','html'].includes(editor.file.payload.kind) ? <OfficeEditor file={editor.file} text={editor.text}
            onChange={text => setEditor(current => current && {...current,text})} error={onError}
            register={(_, flush) => {editorFlush.current = flush;}}/>
            : editor.writing?<LibraryWriting source={source} generation={account?.generation} draft={editor.writing} disabled={composing||busy} working={setComposing}
              answer={answer?messageText(answer.content):undefined} value={editor.text} options={previewItems.map(selectionFor)}
              change={({text,...patch})=>setEditor(current=>current?.writing?{...current,text:text??current.text,writing:{...current.writing,...patch}}:current)}
              upload={manualWrite?()=>void scan(false,true):undefined}
              render={(data,item)=><LibraryPreview key={item.item} data={data} name={item.title} scope={readScope}/>}/>
            : <textarea aria-label="正文" value={editor.text} onChange={event=>setEditor({...editor,text:event.target.value})}/>}
        </div>}
        {preview&&!editor&&<div className="lib-split">
          {!full&&<aside className="lib-reading-list">
            <div className="lib-reading-head"><strong>{heading}</strong>{selectButton}</div>
            <div className="lib-reading-scroll">{previewItems.map(item=>
              <button key={libraryItemKey(item)} title={title(item)} aria-label={title(item)} aria-current={libraryItemKey(item)===libraryItemKey(preview)?'page':undefined}
                onClick={()=>{if(libraryItemKey(item)!==libraryItemKey(preview))void browse(item)}}>
                <LibraryCover source={source} item={item}/><span>{title(item)}</span></button>)}</div>
            {canOrganize&&<div className="lib-reading-actions">
              <button onClick={()=>start('compare',[preview])} title="对照原文" aria-label="对照原文"><Columns2 size={16}/><span>对照原文</span></button>
              {icon('AI 整理',Sparkles,()=>start('ai',[preview]))}</div>}
          </aside>}
          <div className="library-document">
            <div className="library-document-content">{preview.data ? <LibraryPreview key={libraryItemKey(preview)} data={preview.data} name={title(preview)} scope={readScope}/>
              : reading ? <p className="muted" role="status">正在读取资料…</p>
                : <button className="secondary" onClick={()=>void read(preview)}>重试</button>}</div>
          </div>
        </div>}
        {recycle && <div className="library-list-scroll" aria-label="公共资料回收站">
          {!recycle.length && <Empty icon={Trash2} title="回收站为空" detail=""/>}
          {recycle.map(item => <div key={item.id} className="library-recycle-row">
            <div><strong>{item.items.length === 1 ? item.items[0].name : item.items.length + ' 项资料'}</strong>
              <small>{item.items.map(entry => entry.relative).join('、')}</small></div>
            <time>{date(item.time)}</time>
            <button className="secondary" type="button" disabled={busy} onClick={() => void restore(item.id)}><ArchiveRestore size={16}/>还原</button>
          </div>)}
        </div>}
        <div className={'library-list-view' + (dragging ? ' library-dragging' : '')} hidden={Boolean(preview || recycle || editor)}
          onDragOver={event=>{if((publicFiles||manualWrite)&&!busy&&!naming&&event.dataTransfer.types.includes('Files')){event.preventDefault();setDragging(true)}}}
          onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node))setDragging(false)}}
          onDrop={event=>{event.preventDefault();setDragging(false);if(busy||naming)return;
            const paths=Array.from(event.dataTransfer.files).map(file=>window.cowork.pathForFile(file)).filter(Boolean);
            if(publicFiles)void importFiles(paths);else if(manualWrite&&paths.length)setPanel({kind:'scan',paths});
          }}>
          {batch&&<div className="lib-selection">
            {icon('取消选择',X,()=>clearSelection())}
            <span role="status">已选 {chosen.length} 项</span>
            <button disabled={busy} onClick={()=>setSelection(new Set(pickable.map(libraryItemKey)))}>全选</button>
            {publicFiles&&icon('剪切',Scissors,()=>capture(chosen,'move'))}
            {publicFiles&&icon('复制',Copy,()=>capture(chosen,'copy'))}
            {publicFiles&&icon('将所选项移到回收站',Trash2,()=>void trash(chosen))}
            {manualWrite&&chosen.every(referenceable)&&<>
              {icon('移动到知识库',MoveRight,()=>moveRemote(chosen))}
              {icon('删除资料',Trash2,()=>void removeRemote(chosen))}
            </>}
            {chosen.every(referenceable)&&<button type="button" className="primary" disabled={busy} onClick={()=>void reference(chosen)}>添加到当前对话</button>}
          </div>}
          {dragging&&<p className="muted" role="status">{publicFiles?'松开以复制到公共资料':'松开以核对上传内容'}</p>}
          {view.unavailable?.length > 0 && <p className="error-text">目录不可用：{view.unavailable.join('、')}。恢复目录后刷新。</p>}
          <div className="lib-browser" ref={browser}>
            {showTree&&<LibraryFolders key={JSON.stringify([source,view.identity,collection.id])} source={source} collection={collection}
              parents={parents} folders={treeFolders} roots={view.folderTree||[]} disabled={busy||Boolean(naming)}
              renderFolder={item=>renderRow(item,true)} navigate={trail=>void navigateTree(trail)}/>}
            <div ref={scroller} className={'library-list-scroll'+(gallery?' library-gallery':'')+(gallery&&!directory?' lib-books':'')}
              data-multi={!directory || undefined} data-detail={detailColumn || undefined} data-no-date={!showDate || undefined}
              onScroll={event => {dismissMenu(); if (!preview && !recycle) update({scroll:event.currentTarget.scrollTop});}}
              onContextMenu={event => {
                if (!publicFiles || (event.target as HTMLElement).closest('input,button,.library-row')) return;
                event.preventDefault(); showMenu(undefined, null, {x:event.clientX, y:event.clientY});
              }}
              onClick={event => {if (event.target === event.currentTarget) clearSelection();}}>
              {!gallery && !spaceList && (visible.length > 0 || naming) && <div className="library-columns">
                {!directory && <label className="library-check" title={selectedCount === pickable.length && pickable.length > 0 ? '取消全选' : '全选已加载资料 · Ctrl+A'}>
                  <input ref={allInput} type="checkbox" aria-label="全选已加载资料" disabled={busy || !pickable.length || Boolean(naming)}
                    checked={pickable.length > 0 && selectedCount === pickable.length}
                    onChange={event => {
                      const checked = event.target.checked;
                      if (checked) setSelection(new Set(pickable.map(libraryItemKey))); else clearSelection();
                      dismissMenu();
                    }}/>
                </label>}
                <span className="library-name-heading">名称</span>
                {detailColumn && <span className="library-item-meta">{showSpace ? (source === 'lexiang' ? '团队' : '所属空间') : showPath ? '位置' : showOrigin ? '知识库' : '类型'}</span>}
                {showDate&&<span className="library-date">修改时间</span>}
              </div>}
              {mainRows.map((item,index)=><Fragment key={libraryItemKey(item)}>
                {naming&&!naming.item&&index===folderInsert&&nameEditor}
                {renderRow(item)}
              </Fragment>)}
              {naming && !naming.item && folderInsert < 0 && nameEditor}
              {!busy && !naming && !mainRows.length && !more && <Empty title={searching || query.trim() ? '没有找到资料' : treeFolders.length ? '此目录下只有文件夹' : publicFiles ? '此文件夹为空' : spaceList ? '暂无' + labels.groups : '这里还没有资料'}
                detail={local && directory && !query.trim() ? '可新建项目或关联本机目录。' : ''}/>}
              {busy && !job && <p className="muted" role="status">正在处理…</p>}
              {!directory && more && <button className="secondary library-load-more" disabled={busy || Boolean(naming)} onClick={() => void children(collection, parents, page + 1, searchTerm)}>加载更多</button>}
            </div>
          </div>
        </div>
      </>}
      {renderedMenu}
      {panel&&<LibraryActions panel={panel} collection={collection} parent={parents.length?pathId(location):''} generation={account?.generation}
        targets={writeableTargets} close={()=>setPanel(null)} confirm={confirm} complete={result=>void completePanel(result)}/>}
    </section>
  </div>;
}

export function LibraryPreview({data,name,scope,page}:{data:any;name:string;scope:string;page?:number}) {
  const kind=data.payload?.preview_kind;
  useEffect(()=>{
    if(!data.payload?.url||data.payload.native_snapshot)return;
    const url=data.payload.url;
    return ()=>{void rpc('file.release_preview',{url}).catch(error=>console.warn('library_preview_release_failed',error.message))};
  },[data]);
  if(kind==='office_native')return <NativeOfficePreview key={data.path} file={{...data,id:data.id||data.fingerprint}} scope={scope+':'+data.path} releaseOnUnmount/>;
  if(kind==='external')return <Empty icon={FileText} title="在本机应用中查看这份资料" detail="可以打开原文件，或将它添加到当前对话。"/>;
  if(kind==='pdf')return <Suspense fallback={<p className="muted" role="status">正在打开阅读器…</p>}><PdfReader url={data.payload.url} identity={scope+':'+data.path} name={name} initialPage={page}/></Suspense>;
  if(kind==='image')return <img className="library-preview-image" alt="资料预览" src={data.payload.url}/>;
  if(kind==='html')return <iframe title="资料预览" sandbox="allow-scripts" src={data.payload.url}/>;
  if(data.html)return <iframe title="资料预览" sandbox="" referrerPolicy="no-referrer" srcDoc={'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: https:; style-src \'unsafe-inline\'">'+data.html}/>;
  const text=typeof data==='string'?data:data.text||data.content||JSON.stringify(data,null,2);
  return data.format==='text'?<pre>{text}</pre>:<article className="markdown"><Markdown remarkPlugins={[remarkGfm]}>{typeof text==='string'?text:JSON.stringify(text,null,2)}</Markdown></article>;
}

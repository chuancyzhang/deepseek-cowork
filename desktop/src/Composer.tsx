import {chatLink, useChatInput, useChatTargets} from './ChatLinks';
import {brandedModel} from './host/enterpriseIdentity';
import {useEnterpriseAccount} from './host/EnterpriseAccount';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ArrowLeft, ArrowUp, BookOpen, Check, ChevronDown, ChevronRight, FileText, Folder, Link, LoaderCircle, MessageCircleQuestion, MessageSquare, Paperclip, Play, Plus, Puzzle, Wrench, Search, ShieldCheck, SlidersHorizontal, Square, UserRound, X } from 'lucide-react';
import type { Attachment, Conversation, Settings, ModePlugin } from './types';
import type {Drafts} from './drafts';
import {handleComposerEnter} from './composerKeys';
import {folderLabel} from './projects';
import { isLongPaste, receiveAttachments, receivePastedText } from './attachments';
import DraftAttachmentChip from './DraftAttachmentChip';
import ImageAttachments, {isImageAttachment} from './ImageAttachment';
import {enterpriseExpertModel, enterpriseSource, useEnterpriseCapabilities, type EnterpriseCapabilityKind} from './enterpriseCapabilities';

const call = <T = any,>(method: string, params?: any) => window.cowork.call<T>(method, params);
export function CompactComposer({value,change,active,stopping,busy,disabled,submit,stop,attach,children,cid,openChat}:{
  cid?:string;openChat:(id:string)=>void;
  value:import('./drafts').Draft;change:(v:import('./drafts').Draft)=>void;active:boolean;stopping:boolean;busy:boolean;disabled:boolean;
  submit:()=>void;stop:()=>void;attach:()=>void;children:React.ReactNode;
}){
  const canSend=!disabled&&!busy&&!stopping&&Boolean(value.text.trim()||value.attachments.length);
  const primaryStop=active&&!canSend;
  const input=useRef<HTMLTextAreaElement>(null);
  const linked=useChatInput(value.text,text=>change({...value,text}),input,openChat,cid);
  const [mention,setMention]=useState<number|null>(null),[query,setQuery]=useState('');
  const options=useChatTargets(mention!==null,cid);
  const picker=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(mention===null)return;
    const dismiss=(e:PointerEvent)=>{if(!picker.current?.contains(e.target as Node))setMention(null);};
    document.addEventListener('pointerdown',dismiss);
    return ()=>document.removeEventListener('pointerdown',dismiss);
  },[mention]);
  return <div className="side-composer">{children}
    {value.attachments.map(a=><button className="context-chip" key={a.path} title={'移除 '+a.name} onClick={()=>change({...value,attachments:value.attachments.filter(item=>item.path!==a.path)})}>{a.name}<X size={12}/></button>)}
    {mention!==null&&<div className="side-mention" role="dialog" aria-label="选择聊天" ref={picker} onKeyDown={e=>{
      if(e.key==='Escape'){e.stopPropagation();setMention(null);input.current?.focus();}
    }}>
      <input autoFocus aria-label="搜索聊天" placeholder="搜索聊天" value={query} onChange={e=>setQuery(e.target.value)}/>
      {options.loading?'正在读取…':options.error||<div className="picker-list">
        {options.items.filter(item=>[item.title,item.project].some(s=>s?.toLowerCase().includes(query.toLowerCase()))).map(item=>
          <button key={item.id} className="picker-row" onClick={()=>{
            input.current?.focus();linked.replace(mention,mention+1,chatLink(item.id)+' ');setMention(null);
          }}><MessageSquare size={14}/><span>{item.title}{item.archived?' · 已归档':''}<small>{item.project}</small></span></button>)}
        <small className="empty-chats">暂无匹配聊天</small>
      </div>}
    </div>}
    <span className="chat-input"><textarea autoFocus ref={input} aria-label="侧边聊天消息" placeholder="输入问题，@ 提及聊天…" {...linked.field}
      onChange={e=>{
        const pos=linked.change(e);
        if(e.target.value[e.target.selectionStart-1]==='@'){setMention(pos-1);setQuery('');}
      }} onKeyDown={e=>handleComposerEnter(e,canSend?submit:undefined)}/>{linked.overlay}</span>
    {linked.error&&<small className="error-text" role="alert">{linked.error}</small>}
    <div><button className="icon-button" title="添加附件" disabled={busy} onClick={attach}><Paperclip size={16}/></button>
      {active&&canSend&&<button className="text-link" onClick={stop}>停止当前回答</button>}
      <button className="send-button" title={primaryStop?(stopping?'正在停止':'停止当前回答'):active?'补充消息':'发送'}
        disabled={primaryStop?stopping:!canSend} onClick={primaryStop?stop:submit}>
        {primaryStop?<Square size={15}/>:<ArrowUp size={16}/>}</button></div>
  </div>;
}
type Props = {
  openChat:(id:string)=>void;
  useAction?: (id:string)=>Promise<void>;
  conversation: Conversation | null; conversations: Conversation[]; settings: Settings | null;
  text: string; setText: (value: string) => void; attachments: Attachment[]; setAttachments: (value: Attachment[]) => void;
  skills: string[]; active: boolean; sending: boolean; textarea: RefObject<HTMLTextAreaElement | null>;
  ensureConversation: () => Promise<string>; preferences: (value: Record<string, any>, conversationId?: string) => Promise<void>;
  send: () => Promise<void>; stop: () => Promise<void>; attach: () => Promise<void>; permission: (enabled: boolean) => Promise<void>;
  selectModel: (id: string) => Promise<void>; route: (name: string) => Promise<void>; error: (message: string) => void;
  browseLibrary: () => Promise<void>;
  openFile: (path: string) => void; drafts: Drafts;
  home?: boolean;
  setupModel?: () => void;
  modes?: ModePlugin[]; creation?: boolean; enterCreation?: () => Promise<void>; exitCreation?: () => Promise<void>;
};
const QuickConnection=lazy(()=>import('./management/ConnectionForm'));
const categories = [['mode', '模式', SlidersHorizontal], ['experts', '专家', UserRound], ['skills', '工具', Wrench], ['conversations', '对话', MessageSquare], ['variables', '常用文本', FileText]] as const;
const menuHeights = {
  add: {min: 180, max: 324, preferAbove: 324},
  mention: {min: 208, max: 350, preferAbove: 350},
  permission: {min: 160, max: 500, preferAbove: 240},
  model: {min: 208, max: 420, preferAbove: 300},
};
type ComposerMenu = keyof typeof menuHeights;
const enterpriseKinds: Partial<Record<string, EnterpriseCapabilityKind>> = {skills: 'skill', experts: 'expert'};
const enterpriseSelection = (key: string) => key.startsWith('enterprise.') || key.startsWith('mcp-server-enterprise_');
function restoreRemovedModelFocus(row: HTMLButtonElement | null) {
  if (!row) return;
  return () => {
    if (document.activeElement === row)
      row.closest('.model-menu')?.querySelector('input')?.focus({preventScroll:true});
  };
}
type ModelSync = {status:'ready'; count:number} | {status:'inactive'|'login_required'|'loading'} | {status:'error'; message:string};

export default function Composer(props: Props) {
  const {packageBrandName, signedIn, state: account, act, busy:accountBusy} = useEnterpriseAccount();
  const { conversation, conversations, settings, text, setText, attachments, setAttachments, skills, active, sending, textarea, error } = props;
  const [menu, setMenu] = useState<ComposerMenu | ''>(''), [section, setSection] = useState(''), [query, setQuery] = useState(''), [items, setItems] = useState<any[]>([]), [busy, setBusy] = useState(false), [failure, setFailure] = useState('');
  const [pending, setPending] = useState<{skills: string[]; expert: any; references: string[]; defaultModel?: string} | null>(null), [mentionStart, setMentionStart] = useState(-1), [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const linked=useChatInput(text,setText,textarea,props.openChat,conversation?.id);
  const selectingLinks=menu==='mention'&&section==='conversations';
  const chatOptions=useChatTargets(selectingLinks,conversation?.id);
  const [expanded, setExpanded] = useState<string[]>([]);
  const root = useRef<HTMLDivElement>(null), latest = useRef(props); latest.current = props;
  const modelTrigger = useRef<HTMLButtonElement>(null), menuPanel = useRef<HTMLDivElement>(null);
  const [syncAttempt, retrySync] = useState(0);
  const [modelSync, setModelSync] = useState<ModelSync>({status:'inactive'});
  const generation = signedIn ? account?.generation : undefined;
  useLayoutEffect(() => {
    if (menu !== 'model' || !generation) {
      setModelSync({status:'inactive'});
      return;
    }
    let current = true;
    setModelSync({status:'loading'});
    call<ModelSync>('enterprise.sync_models', {generation}).then(result => {
      if (current) setModelSync(result);
    }).catch((error:Error) => {
      if (current) setModelSync({status:'error', message:error.message});
    });
    return () => {current = false;};
  }, [menu, generation, syncAttempt]);
  const folders = useRef<HTMLDetailsElement>(null);
  const [connecting,setConnecting]=useState<{name:string;cid?:string}|null>(null);
  const [toolChoices,setToolChoices]=useState<{name:string;display_name:string;connectable?:boolean}[]|null>(null);
  const needsCatalog=skills.length>0 || !active && text.trim().length>=3;
  useEffect(()=>window.cowork.onEvents(events=>{
    if(events.some(event=>event.event==='skills_changed'))setToolChoices(null);
  }),[]);
  useEffect(()=>{
    if(!needsCatalog||toolChoices)return;
    let alive=true;
    void call<any[]>('skills.list',{picker:true}).then(list=>{
      if(alive)setToolChoices(list);
    }).catch(failure=>{if(alive)error(failure.message);});
    return ()=>{alive=false;};
  },[conversation?.id,needsCatalog,toolChoices]);
  const suggestion=useMemo(()=>{
    if(active||!text.trim()||connecting)return;
    const draft=text.toLocaleLowerCase();
    return toolChoices?.find(item=>item.connectable && item.display_name?.length>=3 &&
      draft.includes(item.display_name.toLocaleLowerCase()));
  },[toolChoices,text,active,connecting]);
  const previousId = useRef(conversation?.id), hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lists = useRef(new Map<string, Promise<any[]>>());
  const prefs = conversation?.meta || {}, refs: any[] = prefs.conversation_refs || [], knowledge: any[] = prefs.knowledge_refs || [];
  const roots: string[] = prefs.workspace_roots || [];
  const enterpriseKind = enterpriseKinds[section];
  const enterprise = useEnterpriseCapabilities(Boolean(menu && enterpriseKind) || skills.some(enterpriseSelection));
  const enterpriseItems = enterprise.catalog?.items || [];
  const models = useMemo(() => settings?.models.map(item => brandedModel(item, packageBrandName)) || [], [settings?.models, packageBrandName]);
  const chatModels = models.filter(item => item.chat_supported !== false &&
    (item.configured || account?.connection_source !== 'package'));
  const model = models.find(model => model.id === (prefs.selected_model_id || settings?.selected_model_id));
  const selectedId = prefs.selected_model_id || settings?.selected_model_id;
  const nativeOptions = !prefs.team_space_required && !prefs.creation_session &&
    !enterpriseSelection(prefs.conversation_agent?.id || '') && !skills.some(enterpriseSelection);
  const efforts = nativeOptions ? model?.engine_efforts : undefined;
  const effort = prefs.reasoning_effort || model?.reasoning_effort;
  const engineIssue = nativeOptions && !active && model?.configured && model.chat_supported !== false &&
    (model.engine_issue || (effort && efforts && !efforts.includes(effort) ? '当前引擎不支持所选推理深度。' : ''));
  const until = model?.authorization_until;
  const [, tick] = useState(0);
  useEffect(() => {
    if (until == null || until*1000 <= Date.now()) return;
    const timer = setTimeout(() => tick(n=>n+1), until*1000 - Date.now()+1);
    return () => clearTimeout(timer);
  },[until]);
  const expired = until != null && until * 1000 <= Date.now() && signedIn;
  const signedOut = selectedId?.startsWith('enterprise:') && account && !signedIn;
  const needsModel = Boolean(settings && !active && (!model?.configured || signedOut || expired) && props.setupModel);
  const canSelect = chatModels.some(item => item.configured && (signedIn || !item.id.startsWith('enterprise:')));
  const enterpriseSetup = account?.connection_source === 'package' || Boolean(account?.connection);
  const setupHint = expired ? ['企业模型授权需要更新，输入和附件已保留。', accountBusy ? '正在刷新…' : '刷新授权']
    : canSelect ? ['当前模型不可用。', '选择对话模型']
    : !enterpriseSetup ? ['连接模型后即可开始对话。', '配置模型']
    : signedIn ? ['暂无可用的企业模型。', '查看授权']
    : ['登录企业账号后即可开始对话。', '登录企业账号'];
  const modelLabel = selectedId?.startsWith('enterprise:') && !model ? '请重新选择对话模型' :
    needsModel && !canSelect ? '未连接模型' : model?.label || '选择对话模型';
  function configureModel() {
    if (expired) void act('enterprise.refresh');
    else if (canSelect) open('model');
    else props.setupModel?.();
  }
  function sendMessage() {
    if (needsModel && (text.trim() || attachments.length)) {configureModel(); return;}
    void props.send();
  }
  const modes = [{mode:'execution',name:'直接推进',description:'讨论、执行并完成任务',scope:'run'},...(props.modes || []).filter(item=>item.enabled)];
  function close() { clearTimeout(hover.current); lists.current.clear(); setMenu(''); setSection(''); setQuery(''); setPending(null); setExpanded([]); }
  function open(target: ComposerMenu, part = '') { clearTimeout(hover.current); lists.current.clear(); setMenu(target); setSection(part); setQuery(''); setFailure(''); }
  function enterSection(id: string) { clearTimeout(hover.current); if (id !== section) {setSection(id); setQuery('');} }
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (folders.current?.open && !folders.current.contains(event.target as Node)) folders.current.open = false;
      if (!root.current?.contains(event.target as Node)) close();
    };
    const dismissFolders = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !folders.current?.open) return;
      event.preventDefault();
      event.stopPropagation();
      folders.current.open = false;
      folders.current.querySelector('summary')?.focus({preventScroll:true});
    };
    const blur = () => close();
    document.addEventListener('pointerdown', outside); window.addEventListener('blur', blur);
    document.addEventListener('keydown', dismissFolders, true);
    return () => {
      clearTimeout(hover.current); document.removeEventListener('pointerdown', outside); window.removeEventListener('blur', blur);
      document.removeEventListener('keydown', dismissFolders, true);
    };
  }, []);
  useEffect(() => { setConnecting(null);if (previousId.current) close(); previousId.current = conversation?.id; }, [conversation?.id]);
  useEffect(() => {
    if (!menu || !enterpriseKind) return;
    return window.cowork.onEvents(events => {if (events.some(event => event.event === 'enterprise_changed')) close();});
  }, [menu, enterpriseKind]);
  useLayoutEffect(() => { if (textarea.current) { textarea.current.style.height = 'auto'; textarea.current.style.height = Math.min(180, Math.max(70, textarea.current.scrollHeight)) + 'px'; } }, [text, textarea]);
  useLayoutEffect(() => {
    const composer = root.current, panel = menuPanel.current;
    const trigger = menu === 'model' ? modelTrigger.current : composer;
    if (!menu || !composer || !trigger || !panel) return;
    const surface = composer.closest('.conversation');
    const limits = menuHeights[menu];
    const place = () => {
      const anchor = trigger.getBoundingClientRect(), area = surface?.getBoundingClientRect();
      const margin = 8, gap = 6;
      const inset = surface ? parseFloat(getComputedStyle(surface).paddingTop) : 0;
      const top = Math.max(0, (area?.top ?? 0) + inset) + margin;
      const bottom = Math.min(innerHeight, area?.bottom ?? innerHeight) - margin;
      const above = anchor.top - gap - top, below = bottom - anchor.bottom - gap;
      const upwards = above >= limits.preferAbove || above >= below;
      const height = Math.min(limits.max, Math.max(0, bottom - top), Math.max(limits.min, upwards ? above : below));
      const edge = upwards ? Math.min(bottom, Math.max(top + height, anchor.top - gap))
        : Math.max(top, Math.min(bottom - height, anchor.bottom + gap));
      let offset: string;
      if (menu === 'model') {
        const left = Math.max(0, area?.left ?? 0) + margin;
        const right = Math.min(innerWidth, area?.right ?? innerWidth) - margin;
        const width = Math.max(0, Math.min(320, composer.clientWidth, right - left));
        panel.style.width = width + 'px';
        panel.style.left = Math.max(left, Math.min(anchor.right, right) - width) + 'px';
        offset = (upwards ? innerHeight - edge : edge) + 'px';
      } else {
        // Keep the menu attached as context chips change the composer's height.
        offset = `calc(100% + ${upwards ? anchor.top - edge : edge - anchor.bottom}px)`;
        if (menu === 'add' || menu === 'mention') panel.style.height = height + 'px';
      }
      panel.style.top = upwards ? 'auto' : offset;
      panel.style.bottom = upwards ? offset : 'auto';
      panel.style.maxHeight = height + 'px';
    };
    place();
    if (menu === 'model') panel.querySelector<HTMLInputElement>('input')?.focus({preventScroll:true});
    const observer = new ResizeObserver(place);
    observer.observe(composer);
    if (surface) observer.observe(surface);
    const welcome = surface?.querySelector('.welcome');
    if (welcome) observer.observe(welcome);
    surface?.addEventListener('scroll', place);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      surface?.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
    };
  }, [menu]);
  useEffect(() => {
    if (menu !== 'model') return;
    const frame = requestAnimationFrame(() => {
      const list = menuPanel.current?.querySelector('.picker-list');
      const selected = list?.querySelector('[aria-pressed="true"]');
      if (!list || !selected) return;
      const box = list.getBoundingClientRect(), row = selected.getBoundingClientRect();
      if (row.top < box.top || row.bottom > box.bottom) {
        const heading = selected.previousElementSibling;
        const start = heading?.classList.contains('model-group') ? heading.getBoundingClientRect().top : row.top;
        list.scrollTop += (row.bottom - start <= box.height ? start : row.top) - box.top;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [menu, query, model?.id]);
  useEffect(() => {
    setLoading(false); setItems([]); setFailure('');
    if (!menu || !section || ['mode', 'conversations', 'library'].includes(section)) return;
    let alive = true; setLoading(true);
    const method = section === 'experts' ? 'experts.list' : section === 'variables' ? 'variables.list' : 'skills.list';
    let request = lists.current.get(method);
    if (!request) {request = call<any[]>(method,method==='skills.list'?{picker:true}:undefined); lists.current.set(method, request);}
    const currentRequest = request;
    void request.then(value => {
      if (!alive)return;
      setItems(value);
      if(method==='skills.list')setToolChoices(value);
    }).catch(failure => {
      if (lists.current.get(method) === currentRequest) lists.current.delete(method);
      if (alive) setFailure(failure.message);
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [menu, section]);
  async function applyPreference(value: Record<string, any>, dismiss = false) { setBusy(true); setFailure(''); try { await props.preferences(value); if (dismiss) close(); } catch (failure) { setFailure((failure as Error).message); } finally { setBusy(false); } }
  async function reference(sourceId: string) {
    const cid = await props.ensureConversation();
    const ref = await call('conversation.reference', {conversation_id: cid, source_id: sourceId});
    await props.preferences({conversation_refs: [...refs.filter(item => item.session_id !== sourceId), ref]}, cid);
  }
  async function select(item: any) {
    if (section === 'experts') {
      const expert = item.id ? {id: item.id, name: item.name} : {};
      const defaultModel = item.enterprise ? enterpriseExpertModel(item.enterprise, conversation, settings) : undefined;
      if (pending) setPending({...pending, expert, defaultModel});
      else await applyPreference({conversation_agent: expert, ...(defaultModel ? {selected_model_id: defaultModel} : {})}, true);
    }
    if (section === 'skills') {
      if(item.connectable&&!skills.includes(item.name)){
        close();setConnecting({name:item.name,cid:conversation?.id});return;
      }
      const selected = pending?.skills || skills, next = selected.includes(item.name) ? selected.filter(name => name !== item.name) : [...selected, item.name];
      if (pending) setPending({...pending, skills: next}); else await applyPreference({selected_skill_names: next});
    }
    if (section === 'conversations') {
      if (pending) setPending({...pending, references: pending.references.includes(item.id) ? pending.references.filter(id => id !== item.id) : [...pending.references, item.id]});
      else { setBusy(true); try { if (refs.some(ref => ref.session_id === item.id)) await props.preferences({conversation_refs: refs.filter(ref => ref.session_id !== item.id)}); else await reference(item.id); } catch (failure) { setFailure((failure as Error).message); } finally { setBusy(false); } }
    }
    if (section === 'variables') {
      const field = textarea.current;
      if (!field) return;
      const start = field.selectionStart, end = field.selectionEnd;
      setBusy(true); setFailure('');
      try {
        const value = await call<string>('variables.text', {id: item.id});
        if (latest.current.conversation?.id !== conversation?.id || field !== textarea.current || !field.isConnected) return;
        if (latest.current.text !== text || field.value !== linked.field.value) throw Error('草稿已更新，请重新选择文本。');
        close(); field.focus(); field.setSelectionRange(start, end);
        // Chromium keeps insertText in its native undo stack.
        if (!document.execCommand('insertText', false, value)) {
          linked.replace(linked.rawAt(start),linked.rawAt(end,true),value);
        }
      } catch (reason) {setFailure((reason as Error).message);} finally {setBusy(false);}
    }
  }
  async function applyMention() {
    if (!pending) return;
    setBusy(true);
    try {
      if(pending.defaultModel || pending.expert?.id!==prefs.conversation_agent?.id ||
         pending.skills.join('\n')!==skills.join('\n')){
        const cid=await props.ensureConversation();
        await props.preferences({conversation_agent:pending.expert,selected_skill_names:pending.skills,
          ...(pending.defaultModel?{selected_model_id:pending.defaultModel}:{})},cid);
        if(latest.current.conversation?.id!==cid)return;
      }
      if(mentionStart>=0 && latest.current.text===text && text[mentionStart]==='@'){
        const links=pending.references.map(chatLink).join(' ');
        textarea.current?.focus();
        linked.replace(mentionStart,mentionStart+1,links?links+' ':'');
      }
      close(); textarea.current?.focus();
    } catch (failure) { setFailure((failure as Error).message); } finally { setBusy(false); }
  }
  async function importFiles(files: File[] | string, start = 0, end = start) {
    let cid = conversation?.id || '';
    let added: Attachment[];
    try {
      cid = await props.ensureConversation();
      added = typeof files === 'string' ? await receivePastedText(cid, files) : await receiveAttachments(cid, files);
    } catch (failure) {
      if (typeof files !== 'string') throw failure;
      const draft = props.drafts.get(cid).value;
      props.drafts.change(cid, {...draft, text: draft.text.slice(0, start) + files + draft.text.slice(draft.text === text ? end : start)});
      throw new Error('文字附件未保存，原文已保留在草稿。' + (failure as Error).message);
    }
    const draft = props.drafts.get(cid).value;
    props.drafts.change(cid, {...draft, attachments: [...draft.attachments, ...added.filter(item => !draft.attachments.some(old => old.path === item.path))]});
  }
  const personal = section === 'conversations' ? selectingLinks ? chatOptions.items : conversations.filter(item => item.id !== conversation?.id && !item.meta.archived && item.has_messages)
    : section === 'experts' ? [{id: '', name: '默认助手', description: ''}, ...items.filter(item => item.enabled !== false)]
    : section === 'variables' ? items.filter(item => item.kind === 'text') : items.filter(item => item.source_kind !== 'core_builtin' && (item.enabled !== false && !item.connectable || menu==='add' && item.connectable));
  const list = [...personal, ...enterpriseItems.filter(item => (item.kind === enterpriseKind || section === 'skills' && item.kind === 'mcp') && item.selection_key && item.enabled !== false).map(item => ({
    ...(item.kind === 'expert' ? {id: item.selection_key, name: item.name} : {name: item.selection_key, display_name: item.name}),
    description: item.description, enterprise: item,
  }))];
  function selected(item: any) { return section === 'conversations' ? (pending?.references || refs.map(ref => ref.session_id)).includes(item.id) : section === 'experts' ? ((pending?.expert || prefs.conversation_agent)?.id || '') === item.id : (pending?.skills || skills).includes(item.name); }
  const matching = list.filter(item => [item.name,item.display_name,item.title,item.project,item.description].some(part => String(part || '').toLocaleLowerCase().includes(query.toLocaleLowerCase())));
  return <div ref={root} className={'composer-shell ' + (dragging ? 'dragging' : '')} onDragOver={event => {event.preventDefault(); setDragging(true);}} onDragLeave={event => {if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false);}} onDrop={event => {event.preventDefault(); setDragging(false); void importFiles([...event.dataTransfer.files]).catch(failure => error(failure.message));}} onKeyDown={event => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    if (menu === 'model') modelTrigger.current?.focus({preventScroll:true});
    section && menu === 'add' ? setSection('') : close();
  }}>
    <div className="composer">
      {suggestion&&<button type="button" className="text-link connection-suggestion" disabled={busy||sending}
        onClick={()=>{close();setConnecting({name:suggestion.name,cid:conversation?.id});}}>
        <Link size={14}/>连接{suggestion.display_name}</button>}
      {attachments.some(isImageAttachment) && conversation && <ImageAttachments key={conversation.id}
        cid={conversation.id} files={attachments.filter(isImageAttachment)} onOpen={props.openFile}
        onRemove={path => setAttachments(attachments.filter(item => item.path !== path))}/>}
      {(skills.length > 0 || refs.length > 0 || knowledge.length > 0 || attachments.some(file => !isImageAttachment(file))) && <div className="composer-contexts">
        {refs.map(ref => <div className="context-chip conversation-chip" key={ref.id}><MessageSquare size={13}/><button title={'查看引用快照：' + ref.title} onClick={() => {open('add', 'conversations');}}><span>对话 {ref.title}</span></button><button aria-label={'移除引用 ' + ref.title} onClick={() => void applyPreference({conversation_refs: refs.filter(item => item.id !== ref.id)})}><X size={12}/></button></div>)}
        {skills.map(name => {
          const category = 'skills';
          const managed = enterpriseSelection(name), label = (managed ? '企业' : '') + '工具';
          const display = managed ? enterpriseItems.find(item => item.selection_key === name)?.name || (enterprise.loading ? '正在读取' : '当前不可用') : toolChoices?.find(tool=>tool.name===name)?.display_name||name;
          return <div className="context-chip skill-chip" key={name}><Wrench size={13}/><button disabled={busy} title={'选择' + label + '：' + display} aria-label={'选择' + label + ' ' + display} aria-haspopup="dialog" aria-expanded={menu === 'add' && section === category} onClick={() => open('add', category)}><span>{label} {display}</span></button><button disabled={busy} aria-label={'移除能力 ' + display} onClick={() => void applyPreference({selected_skill_names: skills.filter(item => item !== name)})}><X size={12}/></button></div>;
        })}
        {knowledge.map((ref, index) => <div className="context-chip knowledge-chip" key={JSON.stringify(ref)}><BookOpen size={13}/><button title={ref.title || ref.name} onClick={() => void props.browseLibrary().catch(failure => error(failure.message))}><span>资料 {ref.title || ref.name}</span></button><button aria-label={'移除资料 ' + (ref.title || ref.name)} onClick={() => void applyPreference({knowledge_refs: knowledge.filter((_, i) => i !== index)})}><X size={12}/></button></div>)}
        {attachments.filter(file => !isImageAttachment(file)).map(file => <DraftAttachmentChip key={file.path} file={file} cid={conversation?.id || ''} draft={{text, attachments}} input={textarea}
          change={value => props.drafts.change(conversation?.id || '', value)} open={props.openFile} disabled={sending} error={error} remove={() => setAttachments(attachments.filter(item => item.path !== file.path))}/>)}
      </div>}
      <span className="chat-input"><textarea ref={textarea} aria-label="消息输入" placeholder={active ? '补充要求，或留下下一步想法…' : props.creation ? '说说你的想法，或选中预览里的区域…' : props.home ? '描述任务…' : '描述任务，输入 @ 提及聊天或选择专家'} {...linked.field} onFocus={event => {event.currentTarget.dataset.cursorOwner = conversation?.id || ''; if (menu && menu !== 'mention') close();}} onPointerDown={() => {if (menu && menu !== 'mention') close();}} onChange={event => {
        if (menu && menu !== 'mention') close();
        const pos=linked.change(event);
        if(event.target.value[event.target.selectionStart-1]==='@'){
          setMentionStart(pos-1);setPending({skills:[...skills],expert:prefs.conversation_agent||{},references:[]});
          open('mention',prefs.team_space_required||prefs.creation_session?'experts':'conversations');
        }
      }} onKeyDown={event => handleComposerEnter(event, menu ? undefined : sendMessage)} onPaste={event => {
        const files = [...event.clipboardData.files];
        if (files.length) {event.preventDefault(); void importFiles(files).catch(failure => error(failure.message)); return;}
        const value = event.clipboardData.getData('text/plain');
        if (isLongPaste(value)) {
          event.preventDefault();
          void importFiles(value, linked.rawAt(event.currentTarget.selectionStart), linked.rawAt(event.currentTarget.selectionEnd,true)).catch(failure => error(failure.message));
        }
      }}/>{linked.overlay}</span>
      {linked.error&&<small role="alert" className="error-text">{linked.error}</small>}
      <div className="composer-toolbar"><div className="composer-left">
        <button className="icon-button" title="添加上下文" aria-label="添加上下文" aria-expanded={menu === 'add'} onClick={() => menu === 'add' ? close() : open('add')}><Plus size={18}/></button>
        <button className="text-tool" title={settings?.god_mode ? '完全访问' : '请求批准'} onClick={() => menu === 'permission' ? close() : open('permission')}><ShieldCheck size={14}/><span>{settings?.god_mode ? '完全访问' : '请求批准'}</span></button>
        <button className="text-tool" title={enterpriseSelection(prefs.conversation_agent?.id || '') ? '选择专家 · 当前为企业专家' : '选择专家'} onClick={() => open('add','experts')}><UserRound size={14}/><span>{prefs.conversation_agent?.name || '专家'}</span></button>
        {prefs.mode === 'grilling' && <div className="mode-chip">{!active && <button aria-label="取消拷问模式" onClick={() => void applyPreference({mode: 'execution', grill_execution_confirmed: false})}><X size={12}/></button>}<button onClick={() => open('add','mode')}>拷问模式</button></div>}
        {props.creation && <div className="mode-chip"><button onClick={()=>open('add','mode')}>创造模式</button></div>}
      </div><div className="composer-right"><button ref={modelTrigger} className="model-trigger" aria-expanded={menu === 'model'} aria-haspopup="dialog" title={modelLabel} onClick={() => menu === 'model' ? close() : open('model')}><span>{modelLabel}{prefs.reasoning_effort ? ' · ' + prefs.reasoning_effort : ''}</span><ChevronDown size={12}/></button><button className="send-button" title={active && !text.trim() && !attachments.length ? '停止任务' : '发送消息'} disabled={sending || conversation?.run?.status === 'stopping' || !active && !text.trim() && !attachments.length} onClick={() => active && !text.trim() && !attachments.length ? void props.stop() : sendMessage()}>{sending ? <LoaderCircle className="spin" size={18}/> : active && !text.trim() && !attachments.length ? <Square size={15} fill="currentColor"/> : <ArrowUp size={20}/>}</button></div></div>
    </div>
    {needsModel && (props.home || expired || signedOut) ? <p className="composer-model-warning" role="status">
      {setupHint[0]}<button className="text-link" disabled={expired && accountBusy} onClick={configureModel}>{setupHint[1]}</button>
    </p> : model?.chat_supported === false && <p className="composer-model-warning" role="alert">当前模型用于{model.purpose_label}。<button className="text-link" onClick={()=>open('model')}>请选择对话模型</button>，输入与附件会保留。</p>}
    {engineIssue && <p className="composer-model-warning" role="alert">{engineIssue}
      <button className="text-link" onClick={()=>open('model')}>调整模型</button></p>}
    {!props.home && <div className="composer-footer">{roots.length > 1 ? <details ref={folders} className="composer-folders" key={conversation?.id}>
      <summary><Folder size={13}/>工作目录 · {folderLabel(prefs.workspace_dir, roots)} +{roots.length - 1}</summary>
      <div>{roots.map(path => <div key={path}>{path}{path === prefs.workspace_dir && <small> · 主文件夹</small>}</div>)}</div>
    </details> : prefs.team_space_required ? <span title={prefs.workspace_dir}><Folder size={13}/> 项目工作目录</span> : <button title={prefs.workspace_dir || '聊天工作目录'} onClick={async () => {try {const path = await call<string | null>('dialog.workspace'); if (path) {const cid = await props.ensureConversation(); await call('conversation.workspace', {conversation_id: cid, path});}} catch (failure) {error((failure as Error).message);}}}><Folder size={13}/><span>工作目录 · {prefs.workspace_source === 'chat' || !prefs.workspace_dir ? '聊天工作目录' : prefs.workspace_dir.split(/[\\/]/).pop()}</span></button>}<span>Enter 发送 · Ctrl+Enter 换行</span></div>}
    {menu && <div key={menu} ref={menuPanel} className={'composer-menu ' + menu + '-menu'} role="dialog" aria-label={menu === 'model' ? '选择对话模型' : menu === 'permission' ? '执行权限' : '添加上下文'}>
      {['add','mention'].includes(menu) ? <>
        <nav className="composer-menu-nav">{categories.filter(([id]) => menu !== 'mention' || ['experts','skills'].includes(id) || id==='conversations'&&!prefs.team_space_required&&!prefs.creation_session).map(([id,label,Icon]) => <button key={id} className={section === id ? 'selected' : ''} onMouseEnter={() => {clearTimeout(hover.current); if (menu === 'add' && section !== id) hover.current = setTimeout(() => enterSection(id), 100);}} onMouseLeave={() => clearTimeout(hover.current)} onClick={() => enterSection(id)} onKeyDown={event => {if (event.key === 'ArrowRight') {event.preventDefault(); enterSection(id);}}}><Icon size={15}/><span>{label}</span><ChevronRight size={13}/></button>)}{menu === 'add' && <>{settings?.plugin_actions?.map(action=><button key={action.id} onClick={()=>{close();void props.useAction?.(action.id).catch(failure=>error(failure.message));}}><Play size={15}/>{action.label}{!action.configured&&<small>需配置</small>}</button>)}<hr/><button onClick={() => {close(); void props.browseLibrary().catch(failure => error(failure.message));}}><BookOpen size={15}/>浏览资料库</button><button onClick={() => {close(); void props.attach();}}><Paperclip size={15}/>添加文件</button>{active && (text.trim() || attachments.length > 0) && <button disabled={conversation?.run?.status === 'stopping'} onClick={() => {close(); void props.stop();}}><Square size={14}/>停止当前任务</button>}</>}</nav>
        {section && <section className="composer-submenu"><div className="submenu-heading"><button className="icon-button submenu-back" title="返回" onClick={() => setSection('')}><ArrowLeft size={14}/></button><strong>{categories.find(([id]) => id === section)?.[1]}</strong></div>
          {section === 'mode' ? <div className="picker-list">
            {modes.map(item => <button className="picker-row" disabled={busy || item.scope==='run' && active && !props.creation || props.creation && item.mode==='grilling'} key={item.mode} onClick={async()=>{setBusy(true);try {if(item.mode==='creation'){await props.enterCreation?.();close();}else if(props.creation){await props.exitCreation?.();close();}else await applyPreference({mode:item.mode,grill_execution_confirmed:false},true);}catch(reason){setFailure((reason as Error).message);}finally{setBusy(false);}}}>{item.mode==='grilling'?<MessageCircleQuestion size={16}/>:item.mode==='creation'?<Puzzle size={16}/>:<Play size={16}/>}<span>{item.name}<small>{props.creation&&item.mode==='grilling'?'退出创造后可选择拷问模式':item.description}</small></span>{(props.creation?'creation':prefs.mode||'execution')===item.mode&&<Check size={14}/>}</button>)}
            <button className="picker-row" onClick={()=>{close();void props.route('plugins');}}>管理模式插件<ChevronRight size={14}/></button>
          </div> : <>
            <label className="picker-search"><Search size={14}/><input autoFocus={selectingLinks} aria-label="搜索上下文" placeholder="搜索" value={query} onChange={event => setQuery(event.target.value)}/></label>
            {selectingLinks && chatOptions.error&&<p role="alert" className="error-text">{chatOptions.error}</p>}
            {loading || selectingLinks && chatOptions.loading ? <div className="picker-empty"><LoaderCircle size={16} className="spin"/>正在读取…</div> : <div className="picker-list">{matching.map(item => {
              const key = section + ':' + (item.id || item.name), isExpanded = expanded.includes(key), selectable = section !== 'variables'&&!item.connectable;
              const label = item.display_name || item.title || item.name, description = String(item.description || '');
              return <div className={'context-option ' + (selected(item) ? 'checked' : '')} key={key}>
                <button className="picker-row" aria-pressed={selectable ? selected(item) : undefined} disabled={busy || item.enterprise?.available === false} onClick={() => void select(item)}>
                  {selectable && <span className={'context-check ' + (section === 'experts' ? 'single' : '')}>{selected(item) && <Check size={12}/>}</span>}
                  <span>{label}{selectingLinks&&<small>{item.project || (item.owner?'侧边聊天':'独立聊天')}{item.archived?' · 已归档':''}</small>}{item.connectable&&<small>连接并启用</small>}{item.enterprise && <small>{enterpriseSource(packageBrandName ?? enterprise.catalog?.platform_name, item.enterprise)}{item.enterprise.available === false && (' · ' + (item.enterprise.reason || '不可用'))}</small>}</span>
                </button>
                {description && <div className="context-description"><p className={isExpanded ? 'expanded' : ''}>{description}</p><button aria-expanded={isExpanded} aria-label={(isExpanded ? '收起' : '展开') + label + '说明'} onClick={() => setExpanded(previous => isExpanded ? previous.filter(id => id !== key) : [...previous, key])}>{isExpanded ? '收起说明' : '展开说明'}</button></div>}
              </div>;
            })}{enterpriseKind && enterprise.loading && <div className="picker-empty" role="status"><LoaderCircle size={14} className="spin"/>正在读取企业能力…</div>}
            {enterpriseKind && enterprise.failure && <p role="alert" className="error-text">{enterprise.failure} <button className="text-link" onClick={enterprise.reload}>重试</button></p>}
            {section === 'variables' && <button className="picker-row" onClick={() => {close();void props.route('variables');}}>管理常用文本<ChevronRight size={14}/></button>}
            {section === 'skills' && <button className="picker-row" onClick={() => {close();void props.route('tools');}}>管理工具与连接<ChevronRight size={14}/></button>}
            {!matching.length && !(enterpriseKind && enterprise.loading) && <p className="picker-empty">{query ? '没有匹配的内容' : '暂无可选内容'}</p>}</div>}
          </>}{failure && <p role="alert" className="error-text">{failure}</p>}
        </section>}
        {pending && <div className="mention-actions"><button className="secondary" onClick={close}>取消</button><button className="primary" disabled={busy} onClick={() => void applyMention()}>应用选择</button></div>}
      </> : menu === 'permission' ? <section className="single-menu">{[[false, '请求批准', '需要授权的操作先询问你'], [true, '完全访问', '在当前用户权限范围内直接执行']].map(([enabled, label, detail]) => <button key={String(enabled)} className="picker-row" disabled={busy} aria-pressed={Boolean(settings?.god_mode) === enabled} onClick={async () => {setBusy(true); try {await props.permission(Boolean(enabled)); close();} catch (failure) {setFailure((failure as Error).message);} finally {setBusy(false);}}}><ShieldCheck size={16}/><span>{label}<small>{detail}</small></span>{Boolean(settings?.god_mode) === enabled && <Check size={14}/>}</button>)}{failure && <p className="error-text">{failure}</p>}</section> : <section className="single-menu"><label className="picker-search"><Search size={14}/><input aria-label="搜索对话模型" placeholder="搜索对话模型" value={query} onChange={event => setQuery(event.target.value)}/></label><div className="picker-list">{[...new Set(chatModels.map(item => item.channel_id))].map(channel => {
        const models = chatModels.filter(item => item.channel_id === channel && [item.label, item.model_name].some(text => text.toLocaleLowerCase().includes(query.toLocaleLowerCase()))) || [];
        return models.length > 0 && <div key={channel}><div className="model-group">{models[0].channel_display_name}</div>{models.map(item => <button className="picker-row" key={item.id} ref={restoreRemovedModelFocus} disabled={busy} aria-pressed={item.id === model?.id} onClick={async () => {setBusy(true); try {await props.selectModel(item.id); close();} catch (failure) {setFailure((failure as Error).message);} finally {setBusy(false);}}}><span>{item.display_name || item.model_name}{!item.configured ? <small>未配置</small> : nativeOptions && item.engine_issue && <small>当前引擎不支持</small>}</span>{item.id === model?.id && <Check size={14}/>}</button>)}</div>;
      })}
        {modelSync.status === 'loading' && <p className="muted" role="status">正在同步企业模型…</p>}
        {modelSync.status === 'error' && <p className={until && !expired ? 'muted' : 'error-text'} role="alert">企业模型列表未能更新。{modelSync.message} <button className="text-link" onClick={() => retrySync(value => value + 1)}>重试</button></p>}
        {modelSync.status === 'login_required' && <p role="status">企业登录已失效，请退出后重新登录。 <button className="text-link" onClick={() => {close(); void props.route('enterprise');}}>前往企业账号</button></p>}
        {modelSync.status === 'ready' && !modelSync.count && !query && <p className="muted">当前账号暂无已授权的企业模型</p>}
        {!chatModels.some(item => [item.label, item.model_name].some(text => text.toLocaleLowerCase().includes(query.toLocaleLowerCase()))) &&
          (modelSync.status === 'inactive' || (modelSync.status === 'ready' && query)) &&
          <p className="muted">{query ? '没有匹配的对话模型' : '尚未配置对话模型'}</p>}
      </div><label className="reasoning-select">推理深度<select disabled={busy} value={prefs.reasoning_effort || ''} onChange={event => void applyPreference({reasoning_effort: event.target.value})}>{['', ...new Set([...(model?.reasoning_efforts || ['none','low','medium','high','xhigh','max']), ...(prefs.reasoning_effort ? [prefs.reasoning_effort] : [])])].map(level => <option key={level} value={level} disabled={Boolean(level && efforts && !efforts.includes(level))}>{({none:'关闭',low:'低',medium:'中',high:'高',xhigh:'更高',max:'最高'} as Record<string,string>)[level] || level || '服务默认'}</option>)}</select></label>{failure && <p className="error-text">{failure}</p>}<button className="picker-row" onClick={() => {close(); void props.route('settings');}}>管理对话模型<ChevronRight size={14}/></button></section>}
    </div>}
    {connecting&&connecting.cid===conversation?.id&&<Suspense fallback={null}><QuickConnection name={connecting.name} close={()=>setConnecting(null)}
      saved={async()=>{
        if(latest.current.conversation?.id!==connecting.cid)return;
        await props.preferences({selected_skill_names:[...new Set([...latest.current.skills,connecting.name])]},connecting.cid);
        setConnecting(null);textarea.current?.focus();
      }}/></Suspense>}
  </div>;
}

import {useEffect,useState,type ReactNode} from 'react';
import {Check,Columns2,History,MessageSquare,Pencil,SquarePen,X} from 'lucide-react';
import {useWorkbench} from '../host/Host';
import Dialog from '../Dialog';
import {appBackend} from '../host/sdk';
import {appChatMatches} from '../projects';
import {AppSwitcher} from './AppNavigation';
import BuiltinWorkbench from './BuiltinWorkbench';
import type {AppLayout} from './registry';
import {useApps} from './useApps';

const labels:Record<AppLayout,string>={focus:'专注内容',split:'并排对话',float:'浮动对话'};

type Access={enabled:boolean;reviewed:boolean;source:string};
function useAppBackend(){
  const {registry,confirm}=useWorkbench(),app=registry.activeApp!;
  const supported=app.capabilities?.includes('backend');
  const [access,setAccess]=useState<Access>(),[open,setOpen]=useState(false);
  const [error,setError]=useState(''),[saving,setSaving]=useState(false),[attempt,retry]=useState(0);
  const [dirty,setDirty]=useState(false);
  useEffect(()=>{
    if(!supported||registry.switching)return;
    let current=true;
    setError('');
    void appBackend<Access>(registry,'status').then(value=>{
      if(current){setAccess(value);setOpen(!value.reviewed);}
    }).catch(reason=>{if(current){setOpen(true);setError(reason.message);}});
    return ()=>{current=false;};
  },[app.hash,registry.switching,attempt]);
  async function save(allow:boolean,values?:FormData){
    if(saving)return;
    setSaving(true);setError('');
    try{
      await registry.track(appBackend(registry,allow?'allow':'disable',values&&Object.fromEntries(values)));
      setAccess({...access!,reviewed:true,enabled:allow});setOpen(false);setDirty(false);
    }catch(reason){setError((reason as Error).message);}
    finally{setSaving(false);}
  }
  async function close(){
    if(saving||dirty&&await confirm('放弃输入？','凭据尚未保存。',['继续填写','放弃'])!==1)return;
    if(access&&!access.reviewed)return save(false);
    setOpen(false);setDirty(false);
  }
  const dialog=open&&<Dialog className="backend-access" title={access?.enabled?'应用后台':'允许运行应用后台？'} onClose={()=>void close()}>
    <p>{registry.activeProject?.name||'独立使用'} · {app.name}</p>
    {access&&<>
      <div>此版本的 Python 代码可以联网、读写本机文件和运行程序。请只允许你信任的代码。</div>
      <details><summary>查看后台代码</summary><pre>{access.source}</pre></details>
    </>}
    {error&&<p role="alert">{error}</p>}
    {!access?<button className="secondary" onClick={()=>retry(attempt+1)}>重试</button>:
      access.enabled?<div className="button-row">
        <button className="secondary" disabled={saving} onClick={()=>void close()}>关闭</button>
        <button className="secondary" disabled={saving} onClick={()=>void save(false)}>
          {app.backendSecrets?.length?'停用并清除凭据':'停用后台'}</button>
      </div>:<form autoComplete="off" onChange={()=>setDirty(true)} onSubmit={e=>{e.preventDefault();void save(true,new FormData(e.currentTarget));}}>
        {app.backendSecrets?.map(name=><label key={name}>{name}<input type="password" name={name} autoComplete="new-password" maxLength={8192} required/></label>)}
        {!!app.backendSecrets?.length&&<p>凭据加密保存在本机，运行时交给这段代码。分享应用时不会打包凭据。</p>}
        <div className="button-row">
          <button type="button" className="secondary" disabled={saving} onClick={()=>void close()}>暂不运行</button>
          <button type="submit" className="primary" disabled={saving}>{saving?'正在保存…':'允许此版本'}</button>
        </div>
      </form>}
  </Dialog>;
  return {dialog,ready:!supported||!!access?.reviewed,
    blocked:!access&&error&&<div role="alert">{error} <button className="secondary" onClick={()=>retry(attempt+1)}>重试</button></div>,
    manage:supported?()=>{if(access)setError('');setOpen(true);}:undefined};
}

function ChatPanel({close}:{close:()=>void}){
  const apps=useApps(),c=useWorkbench();
  const list=c.conversations.filter(row=>row.id!==c.current?.id&&row.has_content!==false&&
    appChatMatches(row,apps.activeProject,apps.active?.id,apps.active?.chatId));
  return <aside className="app-chat-panel" aria-label="应用对话">
    <div>
      <select aria-label="切换对话" value={c.current?.id||''} disabled={apps.busy}
        onChange={event=>void c.switchConversation(event.target.value)}>
        <option value={c.current?.id||''}>{c.current?.title||'新对话'}</option>
        {list.map(chat=><option key={chat.id} value={chat.id}>{chat.display_title||chat.title}</option>)}
      </select>
      <button className="icon-button" aria-label="新建应用对话" title="新建聊天" disabled={apps.busy}
        onClick={()=>void apps.run(()=>apps.newChat(apps.activeProject,apps.active))}><SquarePen size={15}/></button>
      <button className="icon-button" title="收起对话" aria-label="收起对话" onClick={close}><X size={16}/></button>
    </div>
    <BuiltinWorkbench embedded/>
  </aside>;
}

export default function AppSurface({children}:{children:ReactNode}){
  const c=useWorkbench(),apps=useApps(),app=apps.active!,project=apps.activeProject;
  const backend=useAppBackend();
  const key=project?apps.projectKey(project):app.id;
  const history=c.registry.inventory.workspaceLayouts?.[key]||['focus'];
  const original=history[0];
  const [preview,setPreview]=useState<AppLayout>(),[compare,setCompare]=useState(false);
  const [override,setOverride]=useState<boolean>();
  const layout=compare?original:preview||original;
  useEffect(()=>{if(c.interaction)setOverride(true);},[c.interaction?.request_id]);
  useEffect(()=>{if(c.workspaceOpen)setOverride(true);},[c.workspaceOpen]);
  const open=override??(layout!=='focus');
  function choose(next?:AppLayout){setPreview(next);setCompare(false);setOverride(undefined);}
  async function save(){
    await apps.change('layout',app.id,{project:project&&key,layout:preview});
    choose();
  }
  return <div className="app-surface">
    <header className="app-bar">
      <AppSwitcher onBackend={backend.manage}/>
      <button className="icon-button" title="调整布局" aria-label="调整布局" aria-pressed={!!preview}
        onClick={()=>choose(preview?undefined:original)}><Columns2 size={16}/></button>
      <button className="icon-button" title={open?'收起对话':'展开对话'} aria-label="应用对话" aria-expanded={open}
        onClick={()=>setOverride(!open)}><MessageSquare size={16}/></button>
      {c.registry.inventory.modes?.some(item=>item.mode==='creation'&&item.enabled)&&
        <button className="icon-button" title="继续设计" aria-label="继续设计" disabled={apps.busy} onClick={()=>void apps.run(()=>apps.design(app))}><Pencil size={15}/></button>}
    </header>
    <div className={'app-content layout-'+layout}>
      <div className="app-content-main">{backend.ready?children:!backend.dialog&&(backend.blocked||<p role="status">正在检查应用后台…</p>)}</div>
      {open?<ChatPanel close={()=>setOverride(false)}/>:layout==='float'&&
        <button className="app-float-launch primary" aria-label="展开浮动对话" onClick={()=>setOverride(true)}><MessageSquare size={18}/></button>}
    </div>
    {backend.dialog}
    {preview&&<div className="layout-tray">
      <div className="layout-choices">
        {(Object.keys(labels) as AppLayout[]).map(name=><button key={name} aria-label={labels[name]} title={labels[name]} aria-pressed={preview===name&&!compare}
          disabled={apps.busy} onClick={()=>choose(name)}>
          <span className={'layout-sketch sketch-'+name} aria-hidden="true"/></button>)}
      </div>
      <div className="layout-actions">
        {history.length>1&&<label><History size={14}/><select aria-label="布局历史" value="" disabled={apps.busy}
          onChange={e=>choose(history[Number(e.target.value)])}>
          <option value="" disabled>历史</option>
          {history.slice(1).map((value,i)=><option key={i} value={i+1}>{i===0?'上一版':i+1+' 版前'} · {labels[value]}</option>)}
        </select></label>}
        {preview!==original&&<button className="secondary" disabled={apps.busy} aria-pressed={compare} onClick={()=>{setCompare(!compare);setOverride(undefined);}}>{compare?'看修改':'看原版'}</button>}
        <button className="primary" disabled={apps.busy||compare||preview===original} onClick={()=>void apps.run(save)}><Check size={14}/>{project?'仅用于此项目':'用于独立版'}</button>
        <button className="icon-button" title="取消调整" aria-label="取消调整" disabled={apps.busy} onClick={()=>choose()}><X size={15}/></button>
      </div>
    </div>}
  </div>;
}

import {useEffect,useState,type ReactNode} from 'react';
import {Check,Columns2,History,MessageSquare,Pencil,SquarePen,X} from 'lucide-react';
import {useWorkbench} from '../host/Host';
import {appChatMatches} from '../projects';
import {AppSwitcher} from './AppNavigation';
import BuiltinWorkbench from './BuiltinWorkbench';
import type {AppLayout} from './registry';
import {useApps} from './useApps';

const labels:Record<AppLayout,string>={focus:'专注内容',split:'并排对话',float:'浮动对话'};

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
      <AppSwitcher/>
      <button className="icon-button" title="调整布局" aria-label="调整布局" aria-pressed={!!preview}
        onClick={()=>choose(preview?undefined:original)}><Columns2 size={16}/></button>
      <button className="icon-button" title={open?'收起对话':'展开对话'} aria-label="应用对话" aria-expanded={open}
        onClick={()=>setOverride(!open)}><MessageSquare size={16}/></button>
      {c.registry.inventory.modes?.some(item=>item.mode==='creation'&&item.enabled)&&
        <button className="icon-button" title="继续设计" aria-label="继续设计" disabled={apps.busy} onClick={()=>void apps.run(()=>apps.design(app))}><Pencil size={15}/></button>}
    </header>
    <div className={'app-content layout-'+layout}>
      <div className="app-content-main">{children}</div>
      {open?<ChatPanel close={()=>setOverride(false)}/>:layout==='float'&&
        <button className="app-float-launch primary" aria-label="展开浮动对话" onClick={()=>setOverride(true)}><MessageSquare size={18}/></button>}
    </div>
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

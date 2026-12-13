import {useEffect,useRef,useState,type MouseEvent} from 'react';
import {createPortal} from 'react-dom';
import {ArrowLeft,Check,ChevronDown,Ellipsis,History,PanelsTopLeft,Pencil,Pin,PinOff,Plus,Settings2,Sparkles,Star,Folder,FolderPlus,Link2} from 'lucide-react';
import SidebarMenu,{type MenuAnchor} from '../SidebarMenu';
import {useWorkbench} from '../host/Host';
import type {SavedApp} from './registry';
import {useApps} from './useApps';
import './apps.css';

function anchor(event:MouseEvent<HTMLButtonElement>):MenuAnchor{
  const trigger=event.currentTarget,r=trigger.getBoundingClientRect();
  return {trigger,x:event.type==='contextmenu'?event.clientX:r.left,above:r.top-4,below:r.bottom+4};
}

export function SidebarApps(){
  const apps=useApps();
  const [menu,setMenu]=useState<{app:SavedApp;pos:MenuAnchor}>();
  const dragged=useRef('');
  const [over,setOver]=useState('');
  if(!apps.list.length)return null;
  const close=()=>setMenu(undefined);
  function act(fn:()=>Promise<unknown>){close();void apps.run(fn);}
  const item=menu?.app;
  return <section className="sidebar-apps" aria-label="置顶应用">
    {apps.list.filter(app=>app.pinned).map(app=>
      <div key={app.id} className={'saved-app-row'+(over===app.id?' drop-target':'')} draggable={!apps.busy}
        onDragStart={event=>{event.stopPropagation();dragged.current=app.id;event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('application/x-cowork-app',app.id);}}
        onDragOver={event=>{if(dragged.current&&dragged.current!==app.id){event.preventDefault();setOver(app.id);}}}
        onDragLeave={()=>setOver('')} onDragEnd={()=>{dragged.current='';setOver('');}}
        onDrop={event=>{
          const id=dragged.current;
          if(!id||id===app.id)return;
          event.preventDefault();event.stopPropagation();dragged.current='';setOver('');
          act(()=>apps.change('move',id,{target:app.id}));
        }}>
        <button className="saved-app-open" title={app.name} disabled={apps.busy} onClick={()=>act(()=>apps.open(app))}
          onContextMenu={event=>{event.preventDefault();setMenu({app,pos:anchor(event)});}}>
          <PanelsTopLeft size={15}/><span>{app.name}</span>
          {app.failure&&<small>重试</small>}
        </button>
        <button className="icon-button" aria-label={app.name+' 操作'} aria-haspopup="menu" aria-expanded={item?.id===app.id}
          disabled={apps.busy}
          onClick={event=>setMenu(item?.id===app.id?undefined:{app,pos:anchor(event)})}><Ellipsis size={15}/></button>
      </div>)}
    {menu&&item&&createPortal(<SidebarMenu label="应用操作" anchor={menu.pos} onClose={close} first={<>
      <button role="menuitem" onClick={()=>act(()=>apps.change('pin',item.id))}>{item.pinned?<PinOff size={15}/>:<Pin size={15}/>}{item.pinned?'取消置顶':'置顶'}</button>
      <button role="menuitem" onClick={()=>{close();apps.setDialog({app:item,kind:'rename'});}}><Pencil size={15}/>重命名</button>
      <button role="menuitem" onClick={()=>act(()=>apps.design(item))}><Sparkles size={15}/>继续设计</button>
      <button role="menuitem" onClick={()=>{close();apps.setDialog({app:item,kind:'versions'});}}><History size={15}/>历史版本</button>
    </>}/>,document.body)}
  </section>;
}

export function AppStartup(){
  const c=useWorkbench(),apps=useApps();
  const started=useRef(false);
  useEffect(()=>{
    if(started.current||c.loading||c.serviceError)return;
    started.current=true;
    // A pending update or reload may explicitly resume a chat. Honor it first.
    if(c.selectedId.current||c.creationOpen||apps.startup==='home')return;
    const id=apps.startup==='last'?apps.lastApp:apps.startup;
    const app=apps.list.find(item=>item.id===id);
    const key=apps.startup==='last'?c.registry.inventory.lastProject:undefined;
    const project=key?c.settings?.projects.find(p=>apps.projectKey(p)===key&&!p.archived&&!p.hidden):undefined;
    if(key&&!project){c.setNotice('上次的项目不可用，已保留应用和聊天。');return;}
    if(app)void apps.run(()=>apps.open(app,project));
  },[c.loading,c.serviceError]);
  return null;
}

export function AppSwitcher(){
  const apps=useApps(),active=apps.active;
  const [pos,setPos]=useState<MenuAnchor>();
  const close=()=>setPos(undefined);
  const act=(fn:()=>Promise<unknown>)=>{close();void apps.run(fn);};
  if(!active)return null;
  const project=apps.activeProject,title=active.name;
  return <div className="workbench-switch">
    <button aria-label={project?'返回项目':'返回 Cowork'} title={project?'返回项目':'返回 Cowork'} disabled={apps.busy}
      onClick={()=>act(project?()=>apps.showProject(project):apps.back)}><ArrowLeft size={15}/><span>{project?'项目':'Cowork'}</span></button>
    <button className="active-workbench" title={title} disabled={apps.busy} aria-haspopup="menu" aria-expanded={!!pos}
      onClick={event=>setPos(pos?undefined:anchor(event))}><PanelsTopLeft size={16}/><span>{title}</span><ChevronDown size={14}/></button>
    {pos&&createPortal(<SidebarMenu anchor={pos} onClose={close} label="切换应用" className="switch-app-menu" first={<>
      <button role="menuitem" onClick={()=>act(apps.back)}><ArrowLeft size={15}/>返回 Cowork</button>
      <div className="sidebar-menu-separator"/>
      <button role="menuitem" onClick={()=>act(async()=>{
        await apps.back();await apps.newChat(project);
      })}><PanelsTopLeft size={15}/>普通聊天</button>
      {apps.list.map(app=><button key={app.id} role="menuitem" title={app.name} onClick={()=>act(()=>apps.open(app,project))}>
        {active.id===app.id?<Check size={15}/>:<PanelsTopLeft size={15}/>}<span>{app.name}</span></button>)}
      <div className="sidebar-menu-separator"/>
      <button role="menuitem" onClick={()=>act(()=>apps.design(active))}><Sparkles size={15}/>继续设计</button>
      <button role="menuitem" onClick={()=>{close();apps.setDialog({kind:'versions',app:active});}}><History size={15}/>历史版本</button>
      <button role="menuitem" onClick={()=>act(()=>apps.change('startup',apps.startup===active.id?'home':active.id))}>
        <Star size={15}/>{apps.startup===active.id?'启动时返回首页':'设为启动应用'}</button>
      <button role="menuitem" onClick={()=>act(apps.manage)}><Settings2 size={15}/>管理应用</button>
    </>}/>,document.body)}
  </div>;
}

export function LocationSwitcher(){
  const c=useWorkbench(),apps=useApps(),app=apps.active,project=apps.activeProject;
  const [pos,setPos]=useState<MenuAnchor>();
  if(!app)return null;
  const projects=c.settings?.projects.filter(item=>!item.archived&&!item.hidden)||[];
  const close=()=>setPos(undefined);
  const enter=(next?:typeof project)=>{close();void apps.run(()=>apps.open(app,next));};
  return <>
    <button className="app-location" disabled={apps.busy} title={project?.path||'选择项目'} aria-haspopup="menu"
      aria-expanded={!!pos} onClick={event=>setPos(pos?undefined:anchor(event))}>
      <Folder size={15}/><span>{project?.name||'独立使用'}</span><ChevronDown size={14}/>
    </button>
    {pos&&createPortal(<SidebarMenu anchor={pos} label="选择使用位置" className="switch-app-menu" onClose={close} first={<>
      <button role="menuitem" onClick={()=>enter()}>{project?<PanelsTopLeft size={15}/>:<Check size={15}/>}独立使用</button>
      {projects.map(item=><button role="menuitem" key={item.path} title={item.path} onClick={()=>enter(item)}>
        {project?.path===item.path?<Check size={15}/>:<Folder size={15}/>}<span>{item.name}</span>
        {!apps.linked(item).some(a=>a.id===app.id)&&<Link2 size={13} aria-label="关联"/>}
      </button>)}
      <div className="sidebar-menu-separator"/>
      <button role="menuitem" onClick={()=>{close();apps.setDialog({kind:'link',app});}}><FolderPlus size={15}/>新建项目</button>
      {project&&<>
        <button role="menuitem" onClick={()=>{close();void apps.run(()=>apps.showProject(project));}}><Folder size={15}/>打开当前项目</button>
        <button role="menuitem" onClick={()=>{close();apps.setDialog({kind:'link',app,project});}}><Link2 size={15}/>移入独立对话</button>
        <button role="menuitem" onClick={()=>{close();apps.setDialog({kind:'project',project});}}><Settings2 size={15}/>管理关联</button>
      </>}
    </>}/>,document.body)}
  </>;
}

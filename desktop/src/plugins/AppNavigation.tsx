import {useEffect,useRef,useState,type MouseEvent} from 'react';
import {createPortal} from 'react-dom';
import {ArrowLeft,Check,ChevronDown,Ellipsis,History,LayoutGrid,PanelsTopLeft,Pencil,Pin,PinOff,Plus,Settings2,Sparkles,Star} from 'lucide-react';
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
  return <section className="sidebar-apps" aria-label="我的应用">
    <div className="sidebar-section spaced"><span>我的应用</span>
      <button title="创建应用" disabled={apps.busy} onClick={()=>act(()=>apps.design())}><Plus size={15}/></button>
    </div>
    {apps.list.filter((app,i)=>i<4||app.pinned).map(app=>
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
          {app.pinned?<Pin size={14}/>:<PanelsTopLeft size={15}/>}<span>{app.name}</span>
          {app.failure&&<small>重试</small>}
        </button>
        <button className="icon-button" aria-label={app.name+' 操作'} aria-haspopup="menu" aria-expanded={item?.id===app.id}
          disabled={apps.busy}
          onClick={event=>setMenu(item?.id===app.id?undefined:{app,pos:anchor(event)})}><Ellipsis size={15}/></button>
      </div>)}
    <button className="saved-app-all" disabled={apps.busy} onClick={()=>act(apps.manage)}><LayoutGrid size={13}/>查看全部</button>
    {menu&&item&&createPortal(<SidebarMenu label="应用操作" anchor={menu.pos} onClose={close} first={<>
      <button role="menuitem" onClick={()=>act(()=>apps.change('pin',item.id))}>{item.pinned?<PinOff size={15}/>:<Pin size={15}/>}{item.pinned?'取消置顶':'置顶'}</button>
      <button role="menuitem" onClick={()=>{close();apps.setDialog({app:item,kind:'rename'});}}><Pencil size={15}/>重命名</button>
      <button role="menuitem" onClick={()=>act(()=>apps.design(item))}><Sparkles size={15}/>继续设计</button>
      <button role="menuitem" onClick={()=>{close();apps.setDialog({app:item,kind:'versions'});}}><History size={15}/>历史版本</button>
    </>}/>,document.body)}
  </section>;
}

export function AppSwitcher({show,toggle}:{show:boolean;toggle:(open:boolean)=>void}){
  const c=useWorkbench(),apps=useApps(),active=apps.active;
  const [pos,setPos]=useState<MenuAnchor>();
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
  const close=()=>toggle(false);
  const act=(fn:()=>Promise<unknown>)=>{close();void apps.run(fn);};
  if(!active||c.creationOpen)return null;
  const project=apps.activeProject;
  const title=project?project.name+' · '+active.name:active.name;
  return <div className="workbench-switch">
    <span className="navigation-divider"/>
    <button aria-label="返回 Cowork" title="返回 Cowork" disabled={apps.busy} onClick={()=>act(apps.back)}><ArrowLeft size={15}/><span>Cowork</span></button>
    <button className="active-workbench" title={title} disabled={apps.busy} aria-haspopup="menu" aria-expanded={show}
      onClick={event=>{setPos(anchor(event));toggle(!show);}}><span>{title}</span><ChevronDown size={14}/></button>
    {show&&pos&&createPortal(<SidebarMenu anchor={pos} onClose={close} label="切换应用" className="switch-app-menu" first={<>
      <button role="menuitem" onClick={()=>act(apps.back)}><ArrowLeft size={15}/>返回 Cowork</button>
      <div className="sidebar-menu-separator"/>
      {project&&<button role="menuitem" onClick={()=>act(()=>apps.open(active))}><PanelsTopLeft size={15}/>独立打开此应用</button>}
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

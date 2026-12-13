import {useEffect,useState} from 'react';
import {ArchiveRestore,Code2,Copy,History,PanelsTopLeft,Pencil,Pin,PinOff,Sparkles,Trash2} from 'lucide-react';
import Dialog from '../Dialog';
import LinkProject from './LinkProject';
import PluginFrame from './PluginFrame';
import type {Plugin,ProjectRecord} from '../types';
import {useApps,type AppPreview} from './useApps';
import type {AppVersion,SavedApp} from './registry';
import {useWorkbench} from '../host/Host';

function caption(version:AppVersion){
  return [version.version&&'v'+version.version,version.savedAt?new Date(version.savedAt).toLocaleString():'旧版记录',version.hash.slice(0,8)].filter(Boolean).join(' · ');
}

export function AppNameDialog({title,initial,submit,onSave,onClose}:{
  title:string;initial:string;submit:string;onSave:(name:string)=>Promise<void>;onClose:()=>void;
}){
  const [name,setName]=useState(initial),[saving,setSaving]=useState(false),[error,setError]=useState('');
  return <Dialog title={title} onClose={()=>{if(!saving)onClose();}} className="app-name-dialog">
    <form onSubmit={async event=>{
      event.preventDefault();if(saving||!name.trim())return;
      setSaving(true);setError('');
      try{await onSave(name.trim());onClose();}catch(reason){setError((reason as Error).message);setSaving(false);}
    }}>
      <label>应用名称<input autoFocus maxLength={80} value={name} onFocus={event=>event.target.select()}
        onChange={event=>setName(event.target.value)}/></label>
      {error&&<p role="alert">{error}</p>}
      <div className="button-row"><button type="button" className="secondary" disabled={saving} onClick={onClose}>取消</button>
        <button type="submit" className="primary" disabled={saving||!name.trim()}>{saving?'正在保存…':submit}</button></div>
    </form>
  </Dialog>;
}

function AppRevisionPreview({entry,onClose,onSaved}:{entry:AppPreview;onClose:()=>void;onSaved:()=>void}){
  const apps=useApps(),{app,version,name}=entry;
  const [plugin,setPlugin]=useState<Plugin>(),[error,setError]=useState(''),[saving,setSaving]=useState(false);
  const current=app?.versions[0].hash===version.hash;
  useEffect(()=>{
    let alive=true,loaded:Plugin|undefined;
    void apps.preview(version,app).then(value=>{
      if(!alive)return apps.discard(value);
      loaded=value;setPlugin(value);
    }).catch(reason=>{if(alive)setError(reason.message);});
    return ()=>{alive=false;if(loaded)void apps.discard(loaded).catch(reason=>console.warn('app_preview_release_failed',reason.name));};
  },[version.hash]);
  async function save(){
    if(!plugin||saving)return;
    setSaving(true);
    try{
      await apps.save(plugin,{target:app,name,open:!!app&&apps.active?.id===app.id});
      onSaved();
    }catch(reason){setSaving(false);setError((reason as Error).message);}
  }
  return <Dialog title={name} className="app-version-preview" onClose={()=>{if(!saving)onClose();}}>
    <p className="muted">示例预览 · {caption(version)}</p>
    {plugin&&<div className="preview-frame"><PluginFrame plugin={plugin} mode="preview"
      extension={plugin.contributes.find(e=>e.kind==='workbench'&&e.target==='main')!} scope={{extensionId:'preview'}}/></div>}
    {!plugin&&!error&&<p role="status">正在读取…</p>}
    {error&&<p role="alert">{error}</p>}
    <div className="button-row">
      <button className="secondary" disabled={saving} onClick={onClose}>返回</button>
      {!current&&<button className="primary" disabled={!plugin||saving} onClick={()=>void save()}>{saving?'正在保存…':app?'恢复这个版本':'找回到我的应用'}</button>}
    </div>
  </Dialog>;
}

function ProjectAppDialog({project,onClose}:{project:ProjectRecord;onClose:()=>void}){
  const apps=useApps(),[id,setId]=useState(apps.defaultApp(project)?.id||'');
  const [links,setLinks]=useState(()=>apps.linked(project).map(app=>app.id));
  const [error,setError]=useState(''),[saving,setSaving]=useState(false);
  async function save(){
    setSaving(true);setError('');
    try{
      const key=apps.projectKey(project);
      if(apps.activeProject&&apps.projectKey(apps.activeProject)===key&&apps.active&&!links.includes(apps.active.id))await apps.back();
      await apps.change('project',id,{project:key,links});
      onClose();
    }
    catch(reason){setError((reason as Error).message);setSaving(false);}
  }
  return <Dialog title={project.name+' · 关联应用'} onClose={()=>{if(!saving)onClose();}}>
    <div className="project-links">
      {apps.list.map(item=><label key={item.id}><input type="checkbox" checked={links.includes(item.id)} disabled={saving}
        onChange={e=>{
          setLinks(e.target.checked?[...links,item.id]:links.filter(x=>x!==item.id));
          if(id===item.id&&!e.target.checked)setId('');
        }}/>{item.name}</label>)}
      {!apps.list.length&&<button className="secondary" onClick={()=>{onClose();void apps.run(apps.manage);}}>前往应用库</button>}
    </div>
    <label>点击项目名时<select disabled={saving} aria-label="项目默认应用" value={id} onChange={e=>{const value=e.target.value;setId(value);if(value&&!links.includes(value))setLinks([...links,value]);}}>
      <option value="">进入项目</option>
      {apps.list.map(app=><option key={app.id} value={app.id}>打开 {app.name}</option>)}
    </select></label>
    <p>取消关联会保留应用、项目对话和文件。</p>
    {error&&<p role="alert">{error}</p>}
    <div className="button-row"><button className="secondary" disabled={saving} onClick={onClose}>取消</button>
      <button className="primary" disabled={saving} onClick={()=>void save()}>保存</button></div>
  </Dialog>;
}

export function AppDialogs(){
  const apps=useApps(),{dialog,setDialog}=apps;
  const [entry,setEntry]=useState<AppPreview>();
  const close=()=>{setEntry(undefined);setDialog(null);};
  if(!dialog)return null;
  if(dialog.kind==='link')return <LinkProject app={dialog.app} project={dialog.project} onClose={close}/>;
  if(dialog.kind==='project')return <ProjectAppDialog project={dialog.project} onClose={close}/>;
  const {app,kind}=dialog;
  if(kind!=='versions')return <AppNameDialog title={kind==='copy'?'另存为新应用':'重命名应用'}
    initial={kind==='copy'?app.name.slice(0,75)+' 副本':app.name} submit="保存" onClose={close}
    onSave={name=>kind==='copy'?apps.copy(app,name):apps.change('rename',app.id,{name})}/>;
  if(entry)return <AppRevisionPreview entry={entry} onClose={()=>setEntry(undefined)} onSaved={close}/>;
  return <Dialog title={app.name+' · 历史版本'} onClose={close} className="saved-app-versions">
    <p>恢复前可先预览。当前版本会保留，聊天和业务文件不变。</p>
    {app.versions.map((version,index)=><div key={version.hash} className="app-revision-row">
      <div>{!index&&<strong>当前版本 </strong>}{caption(version)}</div>
      <button className="secondary" onClick={()=>setEntry({app,version,name:app.name})}>预览</button>
    </div>)}
  </Dialog>;
}

export function AppLibrary({query}:{query:string}){
  const c=useWorkbench(),apps=useApps();
  const [found,setFound]=useState<(AppVersion&{name:string})[]>(),[searching,setSearching]=useState(false);
  const [entry,setEntry]=useState<AppPreview>(),[error,setError]=useState('');
  const results=apps.list.filter(app=>app.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const action=(fn:()=>Promise<unknown>)=>void apps.run(fn);
  async function exportApp(id:string){
    const saved=await window.cowork.call<{path:string}|null>('plugins.export',{id});
    if(saved)c.setNotice('应用源码已保存到 '+saved.path);
  }
  async function discover(){
    setSearching(true);setError('');
    try{setFound(await window.cowork.call('plugins.apps_discover'));}
    catch(reason){setError((reason as Error).message);}
    finally{setSearching(false);}
  }
  function edit(app:SavedApp,kind:'rename'|'copy'|'versions'){apps.setDialog({app,kind});}
  return <section className="saved-app-library" aria-label="我的应用">
    <div className="app-library-tools">
      <h3>我的应用</h3>
      <button className="primary" disabled={apps.busy} onClick={()=>action(()=>apps.design())}><Sparkles size={14}/>创建应用</button>
      <button className="secondary" disabled={searching} onClick={()=>found?setFound(undefined):void discover()}>
        <ArchiveRestore size={14}/>{searching?'查找中…':found?'收起找回列表':'从本机找回'}</button>
    </div>
    {error&&<p role="alert">{error}</p>}
    {found&&<div className="app-recovery-list">
      <p className="muted">{found.length?'以下工作台只保留了本地文件。请预览并选择要找回的版本。':'没有找到其他可恢复的工作台。'}</p>
      {found.map(version=><div className="app-revision-row" key={version.hash}><span>{version.name} · {caption(version)}</span>
        <button className="secondary" onClick={()=>setEntry({version,name:version.name})}>预览</button></div>)}
    </div>}
    {entry&&<AppRevisionPreview entry={entry} onClose={()=>setEntry(undefined)} onSaved={()=>{
      setFound(list=>list?.filter(item=>item.hash!==entry.version.hash));setEntry(undefined);c.setNotice('已找回「'+entry.name+'」。');
    }}/>}
    {!!apps.list.length&&<label className="app-startup">启动 Cowork 时
      <select value={apps.startup} disabled={apps.busy} onChange={e=>{const id=e.target.value;action(()=>apps.change('startup',id));}}>
        <option value="home">聊天首页</option><option value="last">上次使用的应用</option>
        {apps.list.map(app=><option key={app.id} value={app.id}>{app.name}</option>)}
      </select></label>}
    {!apps.list.length&&!query&&<p className="muted">在创造模式里设计应用，保存后可以独立使用，也可以关联到项目。</p>}
    {results.map(app=><section key={app.id} className="plugin-card saved-app-card">
      <div className="plugin-icon"><PanelsTopLeft size={21}/></div><div>
        <h3>{app.name}<small>{app.pinned?'已置顶 · ':''}{app.versions.length} 个版本</small></h3>
        {app.failure&&<p role="alert">{app.failure}</p>}
        <div className="button-row">
          <button className="secondary" disabled={apps.busy} onClick={()=>action(()=>apps.open(app))}>{app.failure?'重试打开':'打开'}</button>
          <button className="secondary" disabled={apps.busy} onClick={()=>action(()=>apps.design(app))}><Sparkles size={14}/>继续设计</button>
          <button className="secondary" onClick={()=>edit(app,'versions')}><History size={14}/>历史版本</button>
          <button className="secondary" onClick={()=>edit(app,'copy')}><Copy size={14}/>另存为新应用</button>
          <button className="icon-button" title="重命名" onClick={()=>edit(app,'rename')}><Pencil size={15}/></button>
          <button className="icon-button" title={app.pinned?'取消置顶':'置顶'} onClick={()=>action(()=>apps.change('pin',app.id))}>{app.pinned?<PinOff size={15}/>:<Pin size={15}/>}</button>
          <button className="icon-button" title="导出可编辑源码" onClick={()=>action(()=>exportApp(app.id))}><Code2 size={15}/></button>
          <button className="icon-button" title="删除应用" onClick={()=>action(()=>apps.remove(app))}><Trash2 size={15}/></button>
        </div>
      </div>
    </section>)}
  </section>;
}

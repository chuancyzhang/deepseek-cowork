import {useEffect,useState} from 'react';
import Dialog from '../Dialog';
import ProjectDialog from '../ProjectDialog';
import {useWorkbench} from '../host/Host';
import type {Conversation,ProjectRecord} from '../types';
import type {SavedApp} from './registry';
import {useApps} from './useApps';

export default function LinkProject({app,project,onClose}:{app:SavedApp;project?:ProjectRecord;onClose:()=>void}){
  const c=useWorkbench(),apps=useApps();
  const [created,setCreated]=useState<ProjectRecord>(),[makeDefault,setDefault]=useState(!project);
  const [chats,setChats]=useState<Conversation[]>(),[selected,setSelected]=useState<string[]>([]);
  const [moveOnly]=useState(()=>!!project&&apps.linked(project).some(item=>item.id===app.id));
  const [saving,setSaving]=useState(false),[error,setError]=useState(''),[linked,setLinked]=useState(moveOnly);
  const [loadError,setLoadError]=useState(''),[attempt,retry]=useState(0);
  const target=project||created;
  useEffect(()=>{
    let live=true;
    void apps.scopedChats(undefined,app).then(rows=>{if(live)setChats(rows.filter(row=>row.has_content!==false));}).catch(reason=>{if(live)setLoadError(reason.message);});
    return ()=>{live=false;};
  },[app.id,attempt]);
  async function enter(destination:ProjectRecord){
    setSaving(true);setError('');
    let bound=linked,moved=false;
    try{
      const key=apps.projectKey(destination);
      if(!bound){
        await apps.change('link',app.id,{project:key,makeDefault});
        setLinked(true);bound=true;
      }
      if(selected.length){
        if(apps.active)await apps.back();
        await window.cowork.call('conversation.move_to_project',{project_path:destination.path,
          workbench_app_id:app.id,conversation_ids:selected,legacy_id:app.chatId});
        moved=true;setChats(rows=>rows?.filter(row=>!selected.includes(row.id)));setSelected([]);
        await c.refreshList();
      }
      await apps.open(app,destination,moved?selected[0]:undefined);
      onClose();
    }catch(reason){
      console.warn('app_project_link_failed',app.id,{bound,moved,error:(reason as Error).name});
      setError((bound?'已关联。':!project?'项目已创建。':'')+(moved?'所选对话已移入。':'')+(reason as Error).message);
      setSaving(false);
    }
  }
  const options=<div className="link-project-options">
    {!moveOnly&&<p>之后在「{app.name}」里新建的对话会归入此项目。</p>}
    {moveOnly&&chats?.length===0&&<p>没有可移入的独立对话。</p>}
    {loadError&&<p role="alert">{loadError} <button type="button" className="text-link" onClick={()=>{setLoadError('');retry(attempt+1);}}>重新读取</button></p>}
    {!loadError&&!chats&&<span role="status">正在读取独立对话…</span>}
    {!!chats?.length&&<details open={moveOnly||undefined}>
      <summary>移入已有对话　{selected.length} / {chats.length}</summary>
      <p className="muted">只移入勾选的对话，原工作目录和文件保持不变。</p>
      <div className="project-links">{chats.map(row=><label key={row.id}>
        <input type="checkbox" disabled={saving||c.runningConversations.has(row.id)} checked={selected.includes(row.id)}
          onChange={e=>setSelected(e.target.checked?[...selected,row.id]:selected.filter(id=>id!==row.id))}/>
        {row.display_title||row.title}{c.runningConversations.has(row.id)&&'（运行中）'}</label>)}</div>
    </details>}
    {!moveOnly&&<label><input type="checkbox" checked={makeDefault} disabled={saving||linked} onChange={e=>setDefault(e.target.checked)}/>将「{app.name}」设为项目默认应用</label>}
  </div>;
  if(!target)return <ProjectDialog root={c.settings?.project_workspace_root} confirm={c.confirm} onClose={onClose}
    submitLabel="创建并进入" onSave={async(name,path,roots)=>{
      const saved=await window.cowork.call<ProjectRecord>('project.save',{name,path:path||undefined,workspace_roots:roots});
      setCreated(saved);
      c.setSettings(old=>old&&{...old,projects:[saved,...old.projects]});
      await enter(saved);
    }}>{options}</ProjectDialog>;
  return <Dialog title={moveOnly?'移入「'+target.name+'」':'在「'+target.name+'」使用 '+app.name} onClose={()=>{if(!saving)onClose();}}>
    {options}
    {error&&<p role="alert" className="error-text">{error}</p>}
    <div className="button-row">
      <button className="secondary" disabled={saving} onClick={onClose}>{linked?'关闭':'取消'}</button>
      <button className="primary" disabled={saving||moveOnly&&!selected.length} onClick={()=>void enter(target)}>{saving?'正在打开…':moveOnly?'移入并打开':linked?'重试':'关联并进入'}</button>
    </div>
  </Dialog>;
}

import {useEffect,useState} from 'react';
import {FolderOpen,House,Link2Off,MessageSquare,PanelsTopLeft,Pencil,Plus,Search,SquarePen} from 'lucide-react';
import {conversationTime} from '../runtime';
import MoreActions from '../MoreActions';
import {useWorkbench} from '../host/Host';
import type {Conversation,ProjectRecord} from '../types';
import {useApps} from './useApps';

export function ProjectTitle({project}:{project:ProjectRecord}){
  const c=useWorkbench(),apps=useApps();
  return <div className="project-page-title">
    <FolderOpen size={23}/><h2 title={project.path}>{project.name}</h2>
    <MoreActions label="项目选项" error={c.error} actions={[
      [apps.linked(project).length?'管理关联应用':'关联应用',PanelsTopLeft,async()=>apps.setDialog({kind:'project',project})],
      ['打开文件夹',FolderOpen,()=>c.projectAction('open_folder',project)],
      ['编辑项目',Pencil,()=>c.projectAction('edit',project)],
    ]}/>
  </div>;
}

export function ProjectPage({project}:{project:ProjectRecord}){
  const c=useWorkbench(),apps=useApps(),linked=apps.linked(project),key=apps.projectKey(project);
  const [rows,setRows]=useState<Conversation[]>(),[error,setError]=useState(''),[query,setQuery]=useState(''),[attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let live=true;
    void apps.scopedChats(project)
      .then(items=>{if(live){setRows(items.filter(row=>row.has_content!==false));setError('');}}).catch(reason=>{if(live)setError(reason.message);});
    return ()=>{live=false;};
  },[project.path,c.conversations,attempt]);
  const results=rows?.filter(row=>(row.display_title||row.title).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const manage=()=>apps.setDialog({kind:'project',project});
  const start=()=>void apps.run(()=>apps.newChat(project));
  if(project.archived||project.hidden)return <div className="loading">项目已归档，可从侧栏的归档中恢复。</div>;
  return <section className="project-page"><div className="project-overview">
    <header><ProjectTitle project={project}/>
      <button className="primary" disabled={apps.busy} onClick={start}><SquarePen size={15}/>新建聊天</button>
    </header>
    {linked.length>0&&<section aria-label="项目应用">
      <div className="project-section-title"><h3>应用</h3>
        <button className="icon-button" title="关联应用" aria-label="关联应用" onClick={manage}><Plus size={16}/></button>
      </div>
      <div className="project-apps">{linked.map(app=>{
        const primary=apps.defaultApp(project)?.id===app.id;
        return <div className="project-app" key={app.id}>
          <button disabled={apps.busy} title={app.name} onClick={()=>void apps.run(()=>apps.open(app,project))}>
            <PanelsTopLeft size={18}/><span>{app.name}</span>{primary&&<House size={14} aria-label="默认应用"/>}
          </button>
          <MoreActions label={app.name+' 操作'} error={c.error} actions={[
            [primary?'取消默认':'设为默认',House,()=>apps.change('project',primary?'':app.id,{project:key})],
            ['继续设计',Pencil,()=>apps.run(()=>apps.design(app,project))],
            ['解除关联',Link2Off,async()=>{
              if(await c.confirm('解除与「'+app.name+'」的关联？','应用、对话和文件都会保留。',['取消','解除关联'])!==1)return;
              await apps.change('unlink',app.id,{project:key});
            }],
          ]}/>
        </div>;
      })}</div>
    </section>}
    <section aria-label="项目对话">
      <div className="project-section-title"><h3>对话</h3>
        {!!rows?.length&&<label className="project-search"><Search size={14}/><input type="search" aria-label="搜索项目对话" placeholder="搜索对话" value={query} onChange={e=>setQuery(e.target.value)}/></label>}
      </div>
      {error?<p role="alert">{error} <button className="text-link" onClick={()=>setAttempt(attempt+1)}>重新读取</button></p>
        :!results?<p role="status">正在读取对话…</p>:!results.length?<p className="muted">{query?'没有匹配的对话':'还没有对话'}</p>:null}
      {results?.map(chat=>{
        const app=linked.find(item=>item.id===chat.meta.workbench_app_id);
        return <button className="project-thread" key={chat.id} disabled={apps.busy} onClick={()=>void apps.run(()=>apps.selectChat(chat,project))}>
          {chat.meta.creation_session?<Pencil size={15} aria-label="设计对话"/>:app?<PanelsTopLeft size={15}/>:<MessageSquare size={15}/>}
          <span>{chat.display_title||chat.title}</span>{app&&<small>{app.name}</small>}
          <time>{conversationTime(chat.updated_at)?.label}</time>
        </button>;
      })}
    </section>
  </div></section>;
}

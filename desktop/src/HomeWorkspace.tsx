import {useEffect, useMemo, useRef, useState} from 'react';
import {ArrowDown, ArrowUp, ArrowUpRight, Boxes, Check, ChevronRight, Copy,
  Folder, History, LoaderCircle, MessageSquare, Pin, Plus, RotateCcw, Share2,
  Sparkles, Star, X, type LucideIcon} from 'lucide-react';
import {useHostField} from './host/context';
import {useWorkbench} from './host/Host';
import {rpc, operation} from './managementApi';
import {openReusableTask, taskInProject, type ReusableTask, type TaskTemplate} from './reusableTasks';
import {arrangements, homeChats, homeModules, homeScope, moveModule, original, presets, tones,
  type HomeLayout, type LayoutHistory, type ModuleId} from './homeLayout';
import Dialog from './Dialog';
import {useApps} from './plugins/useApps';
import {ProjectTitle} from './plugins/ProjectPage';
import {ProjectBoard} from './ProjectBoard';
import {exportTask, importTask} from './management/expertMethod';
import './home.css';

type Block = {icon: LucideIcon; rows: {title: string; detail?: string; run: () => void; share?: () => void}[];
  empty: string; action?: () => void};
type Blocks = Record<ModuleId, Block>;
type Preview = {layout: HomeLayout; request: string; reason: string};
type Snapshot = Preview & {base: number; beforeSuggestion?: Preview};
const moduleKeys = Object.keys(homeModules) as ModuleId[];
const headline = '今天，想一起完成什么？';

function Layout({layout, blocks, name, preview = false, projectHome=false}: {
  layout: HomeLayout; blocks: Blocks; name: string; preview?: boolean;projectHome?:boolean;
}) {
  const decorated = layout.modules.length > 0 || layout.tone !== 'neutral';
  return <div className={'home-board tone-' + layout.tone + ' home-' + layout.layout}>
    <div className={decorated ? 'home-banner' : ''}>
      {decorated && <small><Folder size={14}/>{name}</small>}
      <h2>{layout.title || (!decorated&&projectHome?name:headline)}</h2>
    </div>
    {layout.modules.length > 0 && <div className="home-grid">
      {layout.modules.map(id => {
        const block = blocks[id], Icon = block.icon;
        return <section key={id} className="home-block" aria-label={homeModules[id]}>
          <div className="home-block-head"><Icon size={15}/><strong>{homeModules[id]}</strong>
            {block.action && !preview && <button type="button" title={'打开' + homeModules[id]}
              onClick={block.action}><ChevronRight size={15}/></button>}
          </div>
          {block.rows.length ? (id==='shortcuts'?block.rows:block.rows.slice(0,4)).map((row,index) =>
            <div key={index} className="home-entry">
              <button type="button" onClick={row.run} disabled={preview} title={row.title}>
                <span>{row.title}</span>{row.detail && <small>{row.detail}</small>}
              </button>
              {row.share && !preview && <button type="button" className="icon-button" title="分享做法"
                aria-label={'分享做法 ' + row.title} onClick={row.share}><Share2 size={14}/></button>}
            </div>) : <p className="home-empty">{block.empty}</p>}
        </section>;
      })}
    </div>}
  </div>;
}

function HomeEditor({scope, name, history, blocks, finish, close, reload}: {
  scope: string; name: string; history: LayoutHistory; blocks: Blocks;
  finish: (value: LayoutHistory) => void; close: () => void; reload: () => void;
}) {
  const c = useWorkbench();
  const active = history.value[0]?.layout ?? original;
  const [pending, setPending] = useHostField<Snapshot|null>('form:home:v1:' + scope, null);
  const draft: Snapshot = pending || {layout: active, base: history.revision, request: '', reason: ''};
  const [status, setStatus] = useState<'generating'|'saving'|''>('');
  const [failure, setFailure] = useState('');
  const [compare, setCompare] = useState(false);
  const [versions, setVersions] = useState(false);
  const abort = useRef<AbortController|null>(null);
  const leaving = useRef(false);
  const {layout} = draft;
  const changed = JSON.stringify(layout) !== JSON.stringify(active);
  const conflict = draft.base !== history.revision;
  const modelId = c.current?.meta.selected_model_id || c.settings?.selected_model_id;
  const model = c.settings?.models.find(m => m.id === modelId);
  useEffect(() => () => {abort.current?.abort();}, []);

  function edit(changes: Partial<HomeLayout>, reason = '') {
    setCompare(false);setFailure('');
    setPending({...draft, layout: {...layout,...changes}, reason, beforeSuggestion:undefined});
  }
  async function leave() {
    if (status === 'saving' || leaving.current) return;
    leaving.current = true;
    abort.current?.abort();
    try {
      if (pending && (changed || draft.request.trim())) {
        const choice = await c.confirm('如何处理首页草稿？','当前首页不会改变。保留草稿后，可以回来继续调整。',
          ['继续编辑','保留草稿并离开','放弃草稿']);
        if (choice < 1) return;
        if (choice === 2) setPending(null);
      } else setPending(null);
      close();
    } finally { leaving.current = false; }
  }
  async function suggest() {
    if (!draft.request.trim() || status || abort.current) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setStatus('generating');setFailure('');
    try {
      const proposal: {layout: HomeLayout; reason: string} = await operation('home.propose', {
        request:draft.request,layout,model_id:modelId,
      }, undefined, ctrl.signal);
      if (!ctrl.signal.aborted) {
        setPending({...draft,...proposal,request:'',beforeSuggestion:{layout,request:draft.request,reason:draft.reason}});
        setCompare(false);
      }
    } catch (error) {
      if (!ctrl.signal.aborted) setFailure((error as Error).message);
    } finally { abort.current=null;setStatus(''); }
  }
  async function apply() {
    if (status || !changed || conflict) return;
    setStatus('saving');setFailure('');
    try {
      const saved = await rpc<LayoutHistory>('home.apply',{scope, layout, revision: history.revision});
      setPending(null);finish(saved);
    } catch (error) {setFailure((error as Error).message);reload();}
    finally {setStatus('');}
  }
  return <Dialog title={'定制首页 · ' + name} className="home-dialog" onClose={() => void leave()}>
    <div className="home-designer">
      <section className="home-controls">
        <label htmlFor="home-instruction">说说想怎么改</label>
        <textarea id="home-instruction" rows={3} maxLength={800} value={draft.request} disabled={!!status}
          placeholder="把常用任务放在最上面，换成靛蓝色，其他保持不变。"
          onChange={e=>setPending({...draft,request:e.target.value})}/>
        <div className="home-command">
          <small title={model?.label}>{model?.display_name || model?.model_name || '当前模型'}</small>
          {status==='generating'?<button className="secondary" onClick={()=>abort.current?.abort()}>停止</button>:
            <button className="secondary" disabled={!!status || !draft.request.trim()} onClick={()=>void suggest()}><Sparkles size={14}/>生成预览</button>}
        </div>
        <div role="status" className="home-reason">{status==='generating'?'正在生成首页，当前布局仍保留…':draft.reason}
          {draft.beforeSuggestion&&!status&&<button type="button" onClick={()=>{
            setPending({...draft,...draft.beforeSuggestion,request:draft.request||draft.beforeSuggestion!.request,beforeSuggestion:undefined});
            setCompare(false);setFailure('');
          }}>撤销这次生成</button>}
        </div>
        <fieldset disabled={!!status}>
          <legend>试试不同的布局</legend>
          <div className="home-picks">{Object.entries(presets).map(([label, value])=>
            <button key={label} type="button" onClick={()=>edit(value)}>{label}</button>)}</div>
          <label>标题<input maxLength={32} placeholder={headline} value={layout.title} onChange={e=>edit({title:e.target.value})}/></label>
          <div className="home-picks">{Object.entries(tones).map(([id, label])=>
            <button key={id} type="button" className={'tone-'+id} aria-pressed={layout.tone===id}
              onClick={()=>edit({tone:id as HomeLayout['tone']})}><span/>{label}</button>)}</div>
          <div className="home-picks">{Object.entries(arrangements).map(([id,label])=>
            <button key={id} type="button" aria-pressed={layout.layout===id}
              onClick={()=>edit({layout:id as HomeLayout['layout']})}>{label}</button>)}</div>
          <strong>首页内容</strong>
          {layout.modules.map((id,n)=><div key={id} className="home-module">
            <span>{homeModules[id]}</span>
            <button className="icon-button" aria-label={'上移'+homeModules[id]} disabled={!n}
              onClick={()=>edit({modules:moveModule(layout.modules,id,-1)})}><ArrowUp size={14}/></button>
            <button className="icon-button" aria-label={'下移'+homeModules[id]} disabled={n===layout.modules.length-1}
              onClick={()=>edit({modules:moveModule(layout.modules,id,1)})}><ArrowDown size={14}/></button>
            <button className="icon-button" aria-label={'隐藏'+homeModules[id]} onClick={()=>edit({modules:layout.modules.filter(k=>k!==id)})}><X size={14}/></button>
          </div>)}
          <div className="home-picks">{moduleKeys.filter(id=>!layout.modules.includes(id)).map(id=>
            <button key={id} onClick={()=>edit({modules:[...layout.modules,id]})}><Plus size={13}/>{homeModules[id]}</button>)}</div>
        </fieldset>
      </section>
      <section className="home-proposal">
        <div className="home-preview-head"><strong>{compare?'当前首页':'草稿预览'}</strong>
          <button aria-pressed={compare} onClick={()=>setCompare(!compare)}>{compare?'回到草稿':'对比原版'}</button>
          <button aria-expanded={versions} onClick={()=>setVersions(!versions)}><History size={14}/>版本</button>
        </div>
        {versions && <div className="home-versions">{history.value.map((v,n)=><button key={v.at+'-'+(history.revision-n)} disabled={!!status}
          onClick={()=>{edit(v.layout);setVersions(false);}}>
          {new Date(v.at*1000).toLocaleString()} · {v.layout.title || '默认标题'}{n===0?'（正在使用）':''}</button>)}
          <button disabled={!!status} onClick={()=>{edit(original);setVersions(false);}}><RotateCcw size={14}/>恢复最初的首页</button>
        </div>}
        <Layout layout={compare?active:layout} blocks={blocks} name={name} preview projectHome={scope.startsWith('project:')}/>
        <div className="home-preview-composer">描述任务… <ArrowUp size={17}/></div>
      </section>
    </div>
    {conflict && <p className="home-warning" role="alert">首页已在别处更新。请先对比原版。
      <button onClick={()=>setPending({...draft,base:history.revision})}>以当前版本为基础继续编辑</button></p>}
    {failure && <p role="alert" className="home-warning">{failure}</p>}
    <footer className="home-footer"><small>只改变本页显示，保留原始资料和聊天。</small>
      <button className="secondary" disabled={status==='saving'} onClick={()=>void leave()}>取消</button>
      <button className="primary" disabled={!!status || !changed || compare || conflict} onClick={()=>void apply()}>
        {status==='saving'?<LoaderCircle size={14} className="spin"/>:<Check size={14}/>}应用首页</button>
    </footer>
  </Dialog>;
}

function Transfer({task, close, onImport}: {task?: ReusableTask; close: ()=>void; onImport: (template: TaskTemplate)=>void}) {
  const c=useWorkbench();
  const [name,setName]=useState(task?.name||'');
  const [text,setText]=useState(task?.prompt||'');
  const [message,setMessage]=useState('');
  const [copied,setCopied]=useState({name,text});
  async function leave(){
    if((name!==copied.name||text!==copied.text) && await c.confirm('放弃这次编辑？',
      '当前输入会丢失，已保存的做法不受影响。',['继续编辑','放弃编辑'])!==1)return;
    close();
  }
  async function handle(){
    try {
      if(!task)return onImport(importTask(text));
      await rpc('clipboard.write',{text:exportTask({name,prompt:text,requires_files:task.requires_files})});
      setCopied({name,text});
      setMessage('已复制。对方在「常用任务 → 导入做法」粘贴即可核对。');
    }catch(e){setMessage((e as Error).message);}
  }
  return <Dialog title={task?'分享做法':'导入做法'} onClose={()=>void leave()} className="home-transfer">
    <p>{task?'请删去私人信息。这里只改分享副本，不附带聊天、文件、账号或定时设置。':'粘贴对方分享的做法。下一步可以核对内容并另存一份，不会直接运行。'}</p>
    {task&&<><input aria-label="分享名称" value={name} onChange={e=>{setMessage('');setName(e.target.value);}}/>
      <p>{task.requires_files?'接收人每次运行前需自选文件。':'接收人可直接使用这份说明。'}</p></>}
    <textarea rows={8} aria-label="做法内容" value={text} placeholder={task?'填写要分享的说明':'粘贴完整的做法'} onChange={e=>{setMessage('');setText(e.target.value);}}/>
    {message&&<p role="status">{message}</p>}
    <footer className="home-footer"><button className="secondary" onClick={()=>void leave()}>关闭</button>
      <button className="primary" disabled={!text.trim()} onClick={()=>void handle()}>{task?<><Copy size={14}/>复制做法</>:'核对并另存'}</button></footer>
  </Dialog>;
}

export function TaskTransferDialog() {
  const c=useWorkbench();
  const [transfer,setTransfer]=useHostField<{task?:ReusableTask}|null>('task:transfer',null);
  if(!transfer)return null;
  const project=homeScope(c.current,c.settings?.projects||[]).project;
  return <Transfer task={transfer.task} close={()=>setTransfer(null)}
    onImport={value=>{setTransfer(null);openReusableTask(c.host,value,project);}}/>;
}

export default function HomeWorkspace() {
  const c=useWorkbench();
  const projects=c.settings?.projects || [];
  const binding=homeScope(c.current,projects);
  return <ScopedHome key={binding.scope} {...binding}/>;
}

function ScopedHome({scope,name,project}: ReturnType<typeof homeScope>) {
  const c=useWorkbench();
  const [history,setHistory]=useState<LayoutHistory|null>(null);
  const [allTasks,setTasks]=useState<ReusableTask[]>([]);
  const [failure,setFailure]=useState('');
  const [taskFailure,setTaskFailure]=useState('');
  const [attempt,refresh]=useState(0);
  const [taskAttempt,reloadTasks]=useState(0);
  const [editing,setEditing]=useHostField('home:open',false);
  const [draft]=useHostField<Snapshot|null>('form:home:v1:'+scope,null);
  const projects=c.settings?.projects || [];
  useEffect(()=>{
    let active=true;
    rpc<LayoutHistory>('home.get',{scope})
      .then(value=>{if(active){setHistory(value);setFailure('');}})
      .catch(e=>{if(active)setFailure(e.message);});
    return ()=>{active=false;};
  },[scope,attempt]);
  useEffect(()=>{
    let active=true;
    rpc<ReusableTask[]>('favorites.list',{include_issues:false})
      .then(value=>{if(active){setTasks(value);setTaskFailure('');}})
      .catch(e=>{if(active)setTaskFailure(e.message);});
    const off=window.cowork.onEvents(events=>{
      if(events.some(e=>e.event==='schedule_changed'))reloadTasks(n=>n+1);
    });
    return ()=>{active=false;off();};
  },[taskAttempt]);
  const tasks=allTasks.filter(item=>taskInProject(item,project));
  const savedTasks=tasks.filter(item=>item.reusable);
  const openPage=(page:string,tab?:string)=>()=>{
    if(tab)c.host.set('management:tab:'+page,tab);
    void c.goRoute(page);
  };
  const chats = useMemo(()=>homeChats([...c.conversations,...c.sidebarConversations],projects,scope,c.current?.id),
    [c.conversations,c.sidebarConversations,projects,scope,c.current?.id]);
  const items = (pinned:boolean)=>chats.filter(v=>!!v.meta.pinned===pinned).map(v=>({
    title:v.display_title||v.title,run:()=>void c.switchConversation(v.id),
  }));
  const blocks: Blocks={
    tasks:{icon:Star,action:openPage('favorites','favorites'),empty:taskFailure?'任务暂时无法读取。':'在回答的「⋯」里选「存为常用任务」。',
      rows:tasks.map(t=>t.reusable
        ? {title:t.name,detail:t.requires_files?'选新资料':'复用',run:()=>openReusableTask(c.host,t,project),share:()=>c.host.set('task:transfer',{task:t})}
        : {title:t.name,detail:'查看任务',run:()=>{c.host.set('management:favoriteSearch',t.name);openPage('favorites','favorites')();}})},
    recent:{icon:MessageSquare,empty:'这里还没有最近聊天。',rows:items(false)},
    pinned:{icon:Pin,empty:'在侧栏置顶聊天后，可以从这里打开。',rows:items(true)},
    actions:{icon:Sparkles,empty:'在能力中启用可用的快捷操作。',action:openPage('capabilities','apps'),
      rows:(c.settings?.plugin_actions||[]).map(v=>({title:v.label,detail:v.configured?'':'需配置',
        run:()=>void c.usePluginAction(v.id).catch(e=>c.error(e.message))}))},
    shortcuts:{icon:Boxes,empty:'',rows:[
      {title:'全部能力',run:openPage('capabilities','catalog')},{title:'资料库',run:openPage('library')},{title:'专家与团队',run:openPage('capabilities','experts')},
      {title:'团队项目',run:openPage('team')},{title:'导入做法',run:()=>c.host.set('task:transfer',{})}]},
    projects:{icon:Folder,empty:'在侧栏新建项目，或在输入框下方选择已有目录。',
      rows:projects.filter(p=>!p.hidden&&!p.archived).map(p=>({title:p.name,run:()=>void c.newConversation(p.path,c.selectedId.current).catch(e=>c.error(e.message))}))},
  };
  const layout=history?.value[0]?.layout || original;
  const apps=useApps(),projectApp=project&&apps.defaultApp(project);
  return <>
    {project&&!layout.modules.length&&!layout.title&&layout.tone==='neutral'
      ?<ProjectTitle project={project}/>:<Layout layout={layout} name={name} blocks={blocks}/>}
    {project&&projectApp&&<div className="home-saved"><button disabled={apps.busy} onClick={()=>void apps.run(()=>apps.open(projectApp,project))}>
      <ArrowUpRight size={14}/><span>打开 {projectApp.name}</span></button></div>}
    <ProjectBoard scope={scope}/>
    {history&&!layout.modules.length&&!layout.title&&layout.tone==='neutral'&&savedTasks.length>0&&<div className="home-saved">
      {savedTasks.slice(0,3).map(task=><button key={task.id} title={task.name} onClick={()=>openReusableTask(c.host,task,project)}>
        <Star size={14}/><span>{task.name}</span><ArrowUpRight size={13}/></button>)}
      <button onClick={blocks.tasks.action}>全部任务</button>
    </div>}
    {failure && <p role="alert" className="home-warning">首页设置未能加载。{failure} <button onClick={()=>refresh(n=>n+1)}>重试</button></p>}
    {taskFailure && <p role="alert" className="home-warning">常用任务未能加载。{taskFailure} <button onClick={()=>reloadTasks(n=>n+1)}>重试</button></p>}
    {draft&&!editing&&<button className="home-resume" onClick={()=>setEditing(true)}>继续调整未应用的首页</button>}
    {editing&&!history&&<Dialog title="定制首页" onClose={()=>setEditing(false)}>
      {failure?<p role="alert">{failure} <button className="secondary" onClick={()=>refresh(n=>n+1)}>重试</button></p>:<p role="status">正在读取首页…</p>}
    </Dialog>}
    {editing&&history&&<HomeEditor name={name} scope={scope} history={history} blocks={blocks} reload={()=>refresh(n=>n+1)}
      close={()=>setEditing(false)} finish={saved=>{setHistory(saved);setEditing(false);}}/>}
  </>;
}

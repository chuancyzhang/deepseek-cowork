import {useEffect, useRef, useState} from 'react';
import {Check, ExternalLink, Eye, FileSpreadsheet, FileText, LoaderCircle, Pencil, Presentation, RefreshCw, SlidersHorizontal, Square} from 'lucide-react';
import {TaskReview} from './ReusableTask';
import {useOptionalWorkbench} from './host/Host';
import type {ReusableTask} from './reusableTasks';
import type {Conversation, FileSession} from './types';
import {Markdown} from './MessageBubble';
import FilePreview from './FilePreview';
import OfficeEditor from './OfficeEditor';
import type {ReviewEdit} from './reviews';

const call = <T = any,>(method: string, params?: any) => window.cowork.call<T>(method, params);
const active = (run: any) => ['queued','running','stopping'].includes(run?.status);
type Props = {
  cid: string; id: string; conversation: Conversation; edit?: ReviewEdit;
  change: (edit: ReviewEdit) => void; openReview: (id: string) => void; openFile: (path: string) => Promise<void>;
  saved: () => void; register: (path: string, flush?: () => Promise<string>) => void;
  confirm: (title: string, detail: string, choices: string[]) => Promise<number>;
};

export default function ReviewWorkspace(props: Props) {
  const {cid, id, edit, change, confirm} = props;
  const workbench=useOptionalWorkbench();
  const [entry, setEntry] = useState<any>(null), [failure, setFailure] = useState(''), [busy, setBusy] = useState('');
  const [setup, setSetup] = useState(false), [editing, setEditing] = useState(false), [inventory, setInventory] = useState<any[]>([]);
  const [file, setFile] = useState<FileSession | null>(null);
  const alive = useRef(true), sequence = useRef(0), fileSequence = useRef(0), flush = useRef<(() => Promise<string>) | undefined>(undefined);
  const latest = useRef({props, entry, file}); latest.current = {props, entry, file};
  const previewUrls = useRef(new Set<string>());
  const releasePreview = (url:string) => void call('file.release_preview',{url}).catch(error=>console.warn('native_preview_release_failed',error.message));
  const dirty = Boolean(edit && (Object.keys(edit.patch).length || edit.officeText));
  const conflict = dirty && entry && edit!.revision !== entry.revision;
  const data = entry ? {...entry, ...edit?.patch} : null;
  const content = data?.content || {};
  const generating = entry?.status === 'generating' && active(entry?.run);
  const preparing = entry && (entry.status === 'setup' || setup || entry.status === 'generating');

  async function refresh() {
    const token = ++sequence.current;
    const result = await call('reviews.get', {conversation_id:cid, id});
    if (alive.current && token === sequence.current) setEntry((current:any)=>current?.revision>result.revision ? current : result);
    return result;
  }
  useEffect(() => {
    alive.current = true;
    void refresh().catch(error=>setFailure(error.message));
    const off = window.cowork.onEvents(events=>{
      const current=latest.current.entry;
      if (events.some(event=>event.event === 'service_reconnected' || event.conversation_id === cid && (
        event.event === 'review_changed' && event.data?.id === id ||
        current?.status==='generating' && current.run_id && (event.event==='conversation_changed' ||
          event.event==='runtime' && event.run?.id===current.run_id && !active(event.run))))) {
        void refresh().catch(error=>{if(alive.current)setFailure(error.message);});
      }
    });
    return ()=>{alive.current=false;sequence.current++;fileSequence.current++;off();previewUrls.current.forEach(releasePreview);previewUrls.current.clear();};
  }, [cid,id]);
  useEffect(()=>{
    if (entry?.kind === 'skill' && entry.status!=='generating') {
      let current = true;
      void call<any[]>('skills.inventory').then(items=>{if(current)setInventory(items.filter(item=>item.editable));}).catch(error=>{if(current)setFailure(error.message);});
      return ()=>{current=false;};
    }
  }, [entry?.kind,entry?.status,entry?.catalog_pending]);
  useEffect(()=>{
    if (entry?.kind === 'office' && entry.file_path && entry.status !== 'saved') void readFile(false).catch(error=>{if(alive.current)setFailure(error.message);});
  }, [entry?.file_path]);
  useEffect(()=>{if(entry?.status === 'ready'){setSetup(false);}},[entry?.status]);

  function patch(value: Record<string, any>) {
    const state = latest.current, local = state.props.edit;
    state.props.change({...local, revision:local && (Object.keys(local.patch).length || local.officeText) ? local.revision : state.entry.revision, patch:{...local?.patch,...value}});
  }
  function officeText(text: string) {
    const state=latest.current, local=state.props.edit;
    state.props.change({...local, revision:local && (Object.keys(local.patch).length || local.officeText) ? local.revision : state.entry.revision,
      patch:local?.patch || {}, officeText:text, filePath:state.file?.path, fingerprint:state.file?.fingerprint});
  }
  async function readFile(discard: boolean, ask = true) {
    const token=++fileSequence.current, local=latest.current.props.edit;
    if (discard && ask && local?.officeText && await confirm('重新载入草稿文件？','将用文件中的内容替换表格编辑。可以取消并先保存草稿。',['取消','重新载入']) !== 1) return;
    const value=await call<FileSession>('reviews.open',{conversation_id:cid,id,...(!discard && local?.officeText ? {fingerprint:local.fingerprint} : {})});
    if (!alive.current || token!==fileSequence.current) {
      if(value.payload.native_snapshot)releasePreview(value.payload.url);
      return;
    }
    if(value.payload.native_snapshot)previewUrls.current.add(value.payload.url);
    setFile(value);
    const current = latest.current.props.edit;
    change({revision:current?.revision ?? latest.current.entry.revision,patch:current?.patch || {},officeText:discard?'':current?.officeText,filePath:value.path,fingerprint:value.fingerprint});
    return value;
  }
  async function loadLatest() {
    if(await confirm('载入最新草稿？','将替换当前尚未保存的编辑。可以取消并先复制内容。',['取消','载入最新草稿'])!==1)return;
    setBusy('reload');setFailure('');
    try {
      const opened=entry.kind==='office'?await readFile(true,false):undefined;
      if(alive.current)change({revision:entry.revision,patch:{},...(opened?{filePath:opened.path,fingerprint:opened.fingerprint}:{})});
    }catch(error){if(alive.current)setFailure((error as Error).message);}finally{if(alive.current)setBusy('');}
  }
  async function persist() {
    const state = latest.current, local=state.props.edit;
    if (local && (Object.keys(local.patch).length || local.officeText) && local.revision!==state.entry.revision) throw new Error('草稿已更新，当前编辑仍保留。请先核对最新版本。');
    const text = flush.current ? await flush.current() : local?.officeText || '';
    if (!Object.keys(local?.patch || {}).length && !text) return state.entry;
    const value=await call('reviews.update',{conversation_id:cid,id,revision:state.entry.revision,value:local?.patch || {},
      ...(text && state.file ? {file_id:state.file.id,payload:JSON.parse(text)} : {})});
    if (alive.current) {
      setEntry(value); change({revision:value.revision,patch:{},filePath:state.file?.path,fingerprint:value.file_fingerprint || state.file?.fingerprint});
      if (state.file) {
        const nextFile={...state.file,fingerprint:text ? value.file_fingerprint : state.file.fingerprint};
        latest.current.file=nextFile; setFile(nextFile);
      }
    }
    return value;
  }
  async function perform(action: 'generate' | 'save' | 'draft', previous?:ReusableTask) {
    setBusy(action);setFailure('');
    try {
      const value=action==='generate'&&entry.kind==='task'?entry:await persist();
      if(action==='draft') return;
      const result=await call('reviews.'+action,{conversation_id:cid,id:value.id,revision:value.revision,
        ...(previous?{task_id:previous.id,task_revision:previous.revision}:{}),
        ...(action==='save' && file ? {fingerprint:latest.current.file?.fingerprint || file.fingerprint} : {})});
      if(!alive.current)return;
      if(result.id!==id) {props.openReview(result.id);return;}
      setEntry((current:any)=>current?.revision>result.revision ? current : result);
      change({revision:result.revision,patch:{}});setSetup(false);setEditing(false);
      if(action==='save'&&entry.kind==='office')props.saved();
    } catch(error) {if(alive.current){setFailure((error as Error).message);void refresh().catch(()=>{});}}
    finally {if(alive.current)setBusy('');}
  }
  async function stop() {
    setBusy('stop');setFailure('');
    try{
      if(entry.kind==='task')await call('jobs.cancel',{id:entry.job_id});
      else await call('conversation.stop',{conversation_id:cid,run_id:entry.run_id});
      await refresh();
    }catch(error){if(alive.current)setFailure((error as Error).message);}
    finally{if(alive.current)setBusy('');}
  }
  async function enable(){
    setBusy('enable');setFailure('');
    try{
      await call('skills.enable',{name:entry.saved_name,enabled:true});
      const items=await call<any[]>('skills.inventory');
      if(alive.current)setInventory(items.filter(item=>item.editable));
    }catch(error){if(alive.current)setFailure((error as Error).message);}
    finally{if(alive.current)setBusy('');}
  }
  async function rebase() {
    setBusy('rebase');setFailure('');
    try {
      const current=await persist();
      const result=await call('reviews.rebase',{conversation_id:cid,id,revision:current.revision});
      if(alive.current){setEntry(result);change({revision:result.revision,patch:{}});}
    }catch(error){if(alive.current)setFailure((error as Error).message);}finally{if(alive.current)setBusy('');}
  }
  const field=(label:string,key:string,multiline=false)=><label className="review-field"><span>{label}</span>{multiline?<textarea disabled={Boolean(busy)} value={data[key] || ''} onChange={event=>patch({[key]:event.target.value})} rows={3}/>:<input disabled={Boolean(busy)} maxLength={128} value={data[key] || ''} onChange={event=>patch({[key]:event.target.value})}/>}</label>;
  const sources=data && <details className="review-sources"><summary>来源 · {data.scope==='answer'?'本轮回答':data.scope==='task'?'本轮任务':'自选内容'}</summary><div>
    <label className="review-field"><span>使用范围</span><select value={data.scope} disabled={generating || entry.status==='saved'} onChange={event=>patch({scope:event.target.value})}><option value="answer">本轮回答</option><option value="task">本轮任务</option><option value="custom">自选内容</option></select></label>
    {data.source?.length ? data.source.map((source:any)=><details key={source.id}><summary>{data.scope==='custom'&&<input type="checkbox" aria-label={'选择来源 '+source.id} checked={data.source_ids.includes(source.id)} disabled={generating || entry.status==='saved'} onClick={event=>event.stopPropagation()} onChange={event=>patch({source_ids:event.target.checked?[...data.source_ids,source.id]:data.source_ids.filter((id:string)=>id!==source.id)})}/>}<span>{source.role==='user'?'需求':source.role==='tool'?'执行结果':'回答'} · {source.content.slice(0,80) || '工具调用'}</span></summary><pre>{source.content}{source.tool_calls?.length>0?'\n'+JSON.stringify(source.tool_calls,null,2):''}</pre></details>):<p className="muted">来自当前对话中的工具产物。</p>}
    {data.kind==='skill'&&data.scope==='answer'&&<p className="muted">仅用最终回答可能缺少执行依据；可加入本轮任务后重新提炼。</p>}
  </div></details>;

  if(!entry)return <div className="review-workspace"><p role="status">{failure || '正在读取草稿…'}</p>{failure&&<button className="secondary" onClick={()=>void refresh().catch(error=>setFailure(error.message))}>重试</button>}</div>;
  const office=data.kind==='office', task=data.kind==='task';
  const locked=Boolean(busy)||Boolean(conflict);
  const saved=entry.status==='saved';
  const skill=inventory.find(item=>item.name===entry.saved_name);
  const otherRun=active(props.conversation.run)&&props.conversation.run?.id!==entry.run_id;
  const savedTitle=office?'文件已保存':task?'任务已保存':'技能已保存';
  return <div className={'review-workspace '+(office&&!preparing?'review-office':'')}>
    {failure&&<div className="inline-error" role="alert"><p>{failure}</p>
      {entry.target_skill&&<button className="secondary" disabled={!!busy} onClick={()=>void rebase()}>核对目标最新版本</button>}
    </div>}
    {conflict&&<div className="inline-error"><p>草稿已有新版本，当前编辑仍保留。</p><button className="secondary" disabled={Boolean(busy)} onClick={()=>void loadLatest()}>载入最新草稿</button><button className="secondary" disabled={Boolean(busy)} onClick={()=>change({...edit!,revision:entry.revision})}>保留当前编辑并合并</button></div>}
    {saved?<div className="review-saved">
      <Check size={24}/><h2 className="review-heading">{savedTitle}</h2>
      <strong>{entry.saved_name || entry.saved_path?.split(/[\\/]/).pop()}</strong>
      {office?<><p className="review-path">{entry.saved_path}</p>
        <button className="primary" onClick={()=>void props.openFile(entry.saved_path)}>打开文件</button></>
      :task?<>{workbench&&<button className="secondary" onClick={()=>{
        workbench.host.set('management:favoriteSearch',entry.saved_name);
        workbench.host.set('management:tab:favorites','favorites');void workbench.goRoute('favorites');
      }}>查看常用任务</button>}<p className="review-path">{content.prompt}</p></>
      :<>
        {entry.catalog_pending?<div className="inline-error"><p>文件已保存，技能列表尚未刷新。</p><button className="secondary" disabled={!!busy} onClick={()=>void perform('save')}>重新载入技能</button></div>
        :skill&&<div className="review-file-tools">{skill.enabled?'已启用':<button className="primary" disabled={!!busy} onClick={()=>void enable()}>启用技能</button>}</div>}
        <div className="markdown review-paper"><Markdown text={content.instructions_md || ''}/></div>
      </>}
    </div>:generating?<div className="review-generating" role="status">
      <LoaderCircle size={22} className="spin"/><h3>{office?'正在生成文件':task?'正在整理常用任务':'正在整理技能'}</h3>
      <button className="secondary" disabled={!!busy||entry.run?.status==='stopping'} onClick={()=>void stop()}><Square size={14}/>{entry.run?.status==='stopping'?'正在停止':'停止'}</button>
    </div>:task?<>{entry.generation_error&&<div className="inline-error" role="alert">
      {entry.generation_error} <button className="text-link" disabled={locked||dirty} onClick={()=>void perform('generate')}>重试</button>
    </div>}
      <TaskReview cid={cid} modelId={data.model_id} project={data.project} value={content} disabled={locked}
        change={value=>patch({content:value})} save={previous=>perform('save',previous)}/>
    </>:preparing?<><div className="review-scroll">
      {entry.generation_error&&<p className="inline-error" role="alert">{entry.generation_error}</p>}
      {entry.status==='ready'&&<button className="text-link" onClick={()=>setSetup(false)}>返回草稿</button>}
      {office&&<div className="review-formats" role="group" aria-label="文件格式">
        {([['docx','Word',FileText],['xlsx','Excel',FileSpreadsheet],['pptx','PPT',Presentation]] as const).map(([value,label,Icon])=>
          <button className={data.format===value?'selected':''} aria-pressed={data.format===value} key={value} disabled={!!data.file_path||!!busy} onClick={()=>patch({format:value})}><Icon size={16}/>{label}</button>)}
      </div>}
      {field(office?'文件名称':'技能主题','title')}{field('补充要求','request',true)}
      {sources}
      {otherRun&&<p className="muted" role="status">当前回复还没结束。可以先补充要求，稍后点「生成草稿」。</p>}
    </div>
    <footer className="review-footer"><button className="primary" disabled={locked||otherRun} onClick={()=>void perform('generate')}>{busy==='generate'?'正在提交…':entry.generation_error?'重试':'生成草稿'}</button></footer>
    </>:<>
    <div className="review-scroll">
      <div className="review-toolbar">
        {office?<label className="draft-name"><input aria-label="文件名称" disabled={!!busy} maxLength={128} value={data.title} onChange={event=>patch({title:event.target.value})}/><Pencil size={15}/></label>
          :<h2>{data.title}</h2>}
        {office?<>{file?.payload.read_only&&<button className="icon-button" aria-label="在本机编辑" title="在本机编辑" onClick={async()=>{try{const error=await call('file.external',{conversation_id:cid,path:entry.file_path});if(error)throw new Error(error);}catch(error){setFailure((error as Error).message);}}}><ExternalLink size={16}/></button>}
          <button className="icon-button" aria-label="刷新预览" title="刷新预览" disabled={!!busy} onClick={()=>void readFile(true).catch(error=>setFailure(error.message))}><RefreshCw size={16}/></button></>
          :<button className="icon-button" aria-label={editing?'查看预览':'编辑内容'} title={editing?'查看预览':'编辑内容'} disabled={!!busy} onClick={()=>setEditing(!editing)}>{editing?<Eye size={16}/>:<Pencil size={16}/>}</button>}
        <button className="icon-button" aria-label="调整要求" title="调整要求" disabled={!!busy} onClick={()=>setSetup(true)}><SlidersHorizontal size={16}/></button>
      </div>
      {office?<>
        {file?.conflict&&<p className="inline-error">文件已变化，恢复的表格编辑仍保留。请复制所需内容，刷新后重新核对。</p>}
        {file?<div className="review-file">{file.payload.kind==='preview'?<FilePreview cid={cid} file={file} text="" change={()=>{}} register={()=>{}}/>:<OfficeEditor file={file} text={edit?.officeText || ''} onChange={officeText} error={setFailure} register={(path,callback)=>{flush.current=callback;props.register(path,callback);}}/>}</div>:<p className="muted" role="status">正在打开文件预览…</p>}
      </>:<>
        {editing?<div className="review-skill-editor">{[['skill_name','技能名称'],['description','何时使用'],['instructions_md','做法']].map(([key,label])=><label className="review-field" key={key}><span>{label}</span>{key==='skill_name'?<input disabled={!!busy} value={content[key] || ''} onChange={event=>patch({content:{...content,[key]:event.target.value}})}/>:<textarea disabled={!!busy} rows={key==='instructions_md'?12:2} value={content[key] || ''} onChange={event=>patch({content:{...content,[key]:event.target.value}})}/>}</label>)}</div>
          :<div className="markdown review-paper"><p className="skill-use">{content.description}</p><Markdown text={content.instructions_md || ''}/></div>}
        {content.validation?.issues?.filter((item:any)=>item.severity==='warning').map((item:any)=><p className="muted" key={item.code}>{item.message}</p>)}
        {content.resources?.length>0&&<details className="review-sources"><summary>附带资源 · {content.resources.length} 项</summary>{content.resources.map((resource:any,index:number)=><details key={resource.path}><summary><input type="checkbox" aria-label={'附带 '+resource.path} checked={resource.selected!==false} onClick={event=>event.stopPropagation()} onChange={event=>patch({content:{...content,resources:content.resources.map((item:any,i:number)=>i===index?{...item,selected:event.target.checked}:item)}})}/><span>{resource.path}</span></summary>{resource.kind==='asset'?<p>模板原件已保留 · {Math.ceil((resource.size || 0)/1024)} KB{resource.description?' · '+resource.description:''}</p>:<pre>{resource.content}</pre>}</details>)}</details>}
        {data.target_skill&&<div className="review-diff"><strong>追加到「{data.target_skill}」</strong><p>保留原有指导，追加本次方法和选中的资源。</p>{data.target_skill!==entry.target_skill?<button className="secondary" disabled={Boolean(busy)} onClick={()=>void perform('draft')}>查看目标与更新内容</button>:entry.target_snapshot&&<details><summary>查看已有指导</summary><div className="markdown"><Markdown text={entry.target_snapshot.body || ''}/>{entry.target_snapshot.recent_experience?.map((item:any,i:number)=><Markdown key={i} text={item.experience_text}/>)}</div></details>}<details><summary>查看新增指导</summary><div className="markdown"><Markdown text={content.instructions_md || ''}/></div></details></div>}
        {inventory.length>0&&<details className="review-sources" open={data.target_skill?true:undefined}><summary>更新已有技能</summary>
          <select aria-label="保存方式" value={data.target_skill || ''} disabled={!!busy} onChange={event=>patch({target_skill:event.target.value})}>
            <option value="">新建技能</option>{inventory.map(item=><option key={item.name} value={item.name}>{item.display_name || item.name}</option>)}
          </select></details>}
      </>}
    </div>
    <footer className="review-footer">
      {dirty&&<button className="text-link" title="不发布，保留这次编辑" disabled={locked} onClick={()=>void perform('draft')}>保留草稿</button>}
      <button className="primary" disabled={locked||!!file?.conflict||office&&!file||!!(data.target_skill&&data.target_skill!==entry.target_skill)} onClick={()=>void perform('save')}>{busy==='save'?'正在保存…':office?'保存文件':data.target_skill?'保存更新':'保存技能'}</button>
    </footer>
    </>}
  </div>;
}

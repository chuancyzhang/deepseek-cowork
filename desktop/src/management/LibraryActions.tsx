import {useEffect, useState, useRef, type ReactNode} from 'react';
import {ArrowLeft, BookOpen, Check, ChevronRight, CloudUpload, FileText, Folder, RefreshCw, Search, SlidersHorizontal, Sparkles, Square} from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import Dialog from '../Dialog';
import {operation, rpc} from '../managementApi';
import {FileMark, fileTitle} from './LibraryCovers';

export type LibraryPanel = {kind:'new'|'settings'|'uploads'|'wiki'|'move'|'scan'; items?:any[]; paths?:string[]; assistant?:boolean};
type Props = {
  panel:LibraryPanel; collection:any; parent:string; generation?:number; targets:any[];
  close:()=>void; complete:(result:any)=>void;
  confirm:(title:string,detail:string,choices:string[])=>Promise<number>;
};
type Model={id:string;name:string;type:string;default:boolean};
type Entry={path:string;name:string;folder:string;size:number;duplicate:boolean;digest:string};
const modes=[['rag','快速检索','仅 RAG',Search],['wiki','日常使用','RAG + Wiki',BookOpen],['research','深度研究','RAG + Wiki + 问题生成',Sparkles]] as const;
const statusLabels:Record<string,string>={pending:'等待解析',uploading:'上传中',processing:'解析中',running:'处理中',completed:'已完成',saved:'已上传',rejected:'未接收',unknown:'待核对',failed:'解析失败',paused:'已暂停',interrupted:'已中断'};

export default function LibraryActions({panel,collection,parent,generation,targets,close,complete,confirm}:Props) {
  const creating=panel.kind==='new', kb=creating?null:collection;
  const [name,setName]=useState(kb?.name||''), [details,setDetails]=useState(false), [models,setModels]=useState<Model[]>([]);
  const [config,setConfig]=useState({mode:'wiki',wiki:kb?.indexing_strategy?.wiki_enabled??true,auto:kb?.wiki_config?.auto_generate??true,
    level:kb?.wiki_config?.extraction_granularity||'standard',count:3,chunk:'parent',embedding_model_id:'',summary_model_id:''});
  const [files,setFiles]=useState<Entry[]>([]),[checked,setChecked]=useState<string[]>([]),[group,setGroup]=useState<string|null>(null);
  const [transfers,setTransfers]=useState<any[]>([]),[ready,setReady]=useState(false);
  const [pages,setPages]=useState<any[]>([]),[article,setArticle]=useState<any>(null),[hasMore,setMore]=useState(false);
  const [busy,setBusy]=useState(false),[failure,setFailure]=useState(''),[progress,setProgress]=useState<any>();
  const [target,setTarget]=useState(''),[skipped,setSkipped]=useState<string[]>([]);
  const [unsupported,setUnsupported]=useState<string[]>([]);
  const alive=useRef(true), active=useRef(false), dirty=useRef(false), committed=useRef<any[]>([]);
  const run=async (fn:()=>Promise<void>)=>{
    if(active.current)return;
    setFailure('');active.current=true;setBusy(true);
    try {await fn()}catch(error){if(alive.current)setFailure((error as Error).message)}
    finally {active.current=false;if(alive.current){setProgress(null);setBusy(false)}}
  };
  const call=(method:string,args:any={})=>operation('library.'+method,{source:'weknora',collection:collection?.id,generation,...args},value=>{if(alive.current)setProgress(value)});
  async function wikiPage(page:number){
    const result=await call('wiki_list',{page});
    setPages(prev=>page===1?result.pages:[...prev,...result.pages]);
    setMore(page*40<result.total);
  }
  async function refresh(){
    if(creating){
      const {models:available}=await call('kb_options');
      setModels(available);
      const preferred=(kind:string)=>available.find((m:Model)=>m.type===kind&&m.default)?.id||available.find((m:Model)=>m.type===kind)?.id||'';
      setConfig(current=>({...current,embedding_model_id:preferred('Embedding'),summary_model_id:preferred('KnowledgeQA')}));
    }else if(panel.kind==='uploads')setTransfers(await rpc('library.uploads',{source:'weknora'}));
    else if(panel.kind==='wiki')await wikiPage(1);
    else if(panel.kind==='scan'){
      const {files,skipped,unsupported=[]}=await call('scan_upload',{paths:panel.paths});
      setUnsupported(unsupported);
      setFiles(files);setSkipped(skipped);setChecked(files.filter((v:Entry)=>!v.duplicate).map((v:Entry)=>v.path));
    }
    setReady(true);
  }
  useEffect(()=>{alive.current=true;void run(refresh);return()=>{alive.current=false}},[]);
  const exit=async()=>{
    if(busy)return;
    if(dirty.current&&await confirm('放弃未保存的设置？','当前修改还没有保存。',['继续编辑','放弃修改'])!==1)return;
    if(committed.current.length)complete({submitted:committed.current});else close();
  };
  const label=creating?'新建知识库':panel.kind==='settings'?'知识库设置':panel.kind==='wiki'?'Wiki':panel.kind==='uploads'?'传输':panel.kind==='scan'?'上传到「'+fileTitle(collection)+'」':'移动到知识库';
  const shell=(body:ReactNode,actions?:ReactNode)=><Dialog title={label} className={'library-dialog panel-'+panel.kind} closeDisabled={busy} onClose={()=>void exit()}>
    {body}
    {busy&&<div role="status" className="lib-job"><span>{progress?.message||'正在处理…'}</span>
      {progress?.id&&['scan','wiki'].includes(panel.kind)&&<button className="icon-button" title="停止" aria-label="停止" onClick={()=>void rpc('jobs.cancel',{id:progress.id}).catch(e=>setFailure(e.message))}><Square size={15}/></button>}</div>}
    {failure&&<div role="alert" className="error-text">{failure} {!ready&&<button className="text-link" disabled={busy} onClick={()=>void run(refresh)}>重试</button>}</div>}
    {actions&&<div className="form-actions">{actions}</div>}
  </Dialog>;
  const cancel=<button className="secondary" disabled={busy} onClick={()=>void exit()}>取消</button>;
  if(creating||panel.kind==='settings'){
    function update(change:Partial<typeof config>){dirty.current=true;setConfig({...config,...change})}
    const modelSelect=(title:string,type:string,field:'embedding_model_id'|'summary_model_id')=><label>{title}
      <select value={config[field]} onChange={event=>update({[field]:event.target.value})}>
        {models.filter(m=>m.type===type).map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
      </select></label>;
    const missing=creating&&ready&&(!config.embedding_model_id||!config.summary_model_id);
    const save=()=>void run(async()=>{
      if(!name.trim())throw Error('请填写知识库名称。');
      const result=await call(creating?'kb_create':'kb_update',{...config,parent_child:config.chunk==='parent',name:name.trim(),original:kb?.name});
      if(alive.current){dirty.current=false;complete(result)}
    });
    return shell(<fieldset className="lib-config" disabled={busy}>
      {details?<><button className="lib-back" onClick={()=>setDetails(false)}><ArrowLeft size={16}/>更多设置</button>
        {creating&&<><label>文档分块<select value={config.chunk} onChange={e=>update({chunk:e.target.value})}>
          <option value="parent">自动 · 父子分块</option><option value="standard">自动 · 普通分块</option><option value="heading">按标题切分</option></select></label>
          {modelSelect('向量模型','Embedding','embedding_model_id')}{modelSelect('摘要模型','KnowledgeQA','summary_model_id')}</>}
        {(creating?config.mode!=='rag':config.wiki)&&<>
          <label>入库时生成 Wiki<input type="checkbox" checked={config.auto} onChange={e=>update({auto:e.target.checked})}/></label>
          <label>Wiki 详细程度<select value={config.level} onChange={e=>update({level:e.target.value})}><option value="focused">聚焦主题</option><option value="standard">标准</option><option value="exhaustive">详尽</option></select></label></>}
        {creating&&config.mode==='research'&&<label>每个分块生成<select value={config.count} onChange={e=>update({count:Number(e.target.value)})}>{[1,2,3,5].map(n=><option key={n} value={n}>{n} 个问题</option>)}</select></label>}
      </>:<>
        <input aria-label="知识库名称" autoFocus maxLength={100} placeholder="知识库名称" value={name} onChange={event=>{dirty.current=true;setName(event.target.value)}} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&ready&&!missing)save()}}/>
        {creating?modes.map(([id,t,desc,Icon])=><button className="lib-choice" key={id} aria-pressed={config.mode===id} onClick={()=>update({mode:id})}>
          <Icon size={18}/><strong>{t}</strong><small>{desc}</small>{config.mode===id?<Check size={16}/>:<span/>}</button>)
          :<label>启用 Wiki<input type="checkbox" checked={config.wiki} onChange={e=>update({wiki:e.target.checked})}/></label>}
        {missing&&<p role="alert" className="error-text">请先在 WeKnora 中配置向量和对话模型。</p>}
      </>}
    </fieldset>,details?<button className="primary" onClick={()=>setDetails(false)}>完成</button>:<>
      {(creating||config.wiki)&&<button className="lib-options" disabled={busy} onClick={()=>setDetails(true)}><SlidersHorizontal size={15}/>更多设置</button>}
      {cancel}<button className="primary" disabled={busy||!ready||missing} onClick={save}>{creating?'创建':'保存'}</button></>);
  }
  if(panel.kind==='uploads')return shell(<div className="lib-transfer">
    {ready&&!transfers.length&&<p className="muted">暂无传输任务</p>}
    {transfers.map(task=><div className="lib-transfer-entry" key={task.id}><FileText size={17}/><span title={task.path}>{task.path.split(/[\\/]/).at(-1)}</span>
      <small>{statusLabels[task.status]||task.status}</small>
      <button className="icon-button" aria-label="核对上传状态" title="核对上传状态" disabled={busy} onClick={()=>void run(async()=>{await call('check_upload',{id:task.id});await refresh()})}><RefreshCw size={15}/></button>
      {task.error&&<small className="error-text">{task.error}</small>}</div>)}</div>);
  if(panel.kind==='wiki')return shell(article?<article className="markdown lib-wiki"><button className="icon-button" aria-label="返回 Wiki 目录" onClick={()=>setArticle(null)}><ArrowLeft size={17}/></button>
    <h2>{article.title}</h2><Markdown remarkPlugins={[remarkGfm]} components={{img:()=>null,a:({children})=><span>{children}</span>}}>{article.content||''}</Markdown></article>
    :<div className="lib-transfer">{ready&&!pages.length&&<p className="muted">暂无 Wiki 页面</p>}
    {pages.map(row=><button key={row.slug} disabled={busy} onClick={()=>void run(async()=>setArticle(await call('wiki_read',{slug:row.slug})))}>
      <BookOpen size={16}/>{row.title}<ChevronRight size={16}/></button>)}
    {hasMore&&<button disabled={busy} onClick={()=>void run(()=>wikiPage(1+Math.ceil(pages.length/40)))}>加载更多</button>}</div>);
  if(panel.kind==='move')return shell(<div className="lib-transfer">
    {!targets.length&&<p className="muted">暂无其他可写知识库</p>}
    {targets.map(k=><button disabled={busy} key={k.id} onClick={()=>setTarget(k.id)} aria-pressed={target===k.id}>
      <BookOpen size={17}/>{fileTitle(k)}{target===k.id&&<Check size={15}/>}</button>)}</div>,
    <>{cancel}<button className="primary" disabled={busy||!target} onClick={()=>void run(async()=>{
      const result=await call('kb_move',{target,ids:panel.items});if(alive.current)complete(result)
    })}>移动并重新解析</button></>);
  const chosen=new Set(checked);
  const folders=[...new Set(files.map(f=>f.folder))].filter(Boolean);
  const visible=files.filter(f=>group===null||f.folder===group);
  const available=visible.filter(f=>!f.duplicate).map(f=>f.path);
  const markers=new Set(available);
  const all=available.every(path=>chosen.has(path));
  const upload=()=>void run(async()=>{
    const result=await call('upload_batch',{files:files.filter(f=>chosen.has(f.path)),parent});
    if(!alive.current)return;
    committed.current.push(...result.submitted);
    if(result.failed.length||result.submitted.length!==checked.length){
      const uploaded=new Set(result.submitted.map((row:any)=>row.path));
      setFiles(files.filter(f=>!uploaded.has(f.path)));setChecked(checked.filter(path=>!uploaded.has(path)));
      setGroup(null);setFailure('已提交 '+committed.current.length+' 份。'+(result.failed[0]?.reason||'上传已停止，未提交的文件仍保留。'));
    }else complete({submitted:committed.current});
  });
  return shell(<div className="lib-import">
    {folders.length>0&&<nav>{[null,...folders].map(folder=><button disabled={busy} key={folder||''} aria-pressed={group===folder} onClick={()=>setGroup(folder)}><Folder size={16}/>{folder||'全部文件'}</button>)}</nav>}
    <div className="lib-file-check">
      {unsupported.length>0&&<details className="lib-unsupported" open={unsupported.length<=3}>
        <summary>WeKnora 不支持这些格式，已跳过 {unsupported.length} 项</summary>
        {unsupported.map((name,i)=><div key={i}>{name}</div>)}
        {unsupported.some(name=>/\.ya?ml$/i.test(name))&&<small>可将 YAML 内容另存为 UTF-8 编码的 .txt 或 .md 文件再上传。</small>}
      </details>}
      {ready&&!files.length&&!unsupported.length&&<p className="muted">没有可上传的文件</p>}
      {files.length>0&&<button disabled={busy||!available.length} onClick={()=>setChecked(all?checked.filter(v=>!markers.has(v)):[...new Set([...checked,...available])])}>{all?'取消全选':'全选'}</button>}
      {visible.map(f=><label key={f.path} title={f.path}><input type="checkbox" disabled={busy||f.duplicate} checked={chosen.has(f.path)} onChange={e=>setChecked(e.target.checked?[...checked,f.path]:checked.filter(v=>v!==f.path))}/>
        <FileMark item={f}/><span>{f.name}</span><small>{f.duplicate?'重复，已跳过':f.size>=1048576?(f.size/1048576).toFixed(1)+' MB':Math.ceil(f.size/1024)+' KB'}</small></label>)}
      {skipped.length>0&&<p className="muted">跳过 {skipped.length} 个链接或不可用文件</p>}
    </div>
  </div>,ready&&!files.length?<button className="secondary" disabled={busy} onClick={()=>void exit()}>关闭</button>:
    <>{cancel}<button className="primary" disabled={busy||!checked.length} onClick={upload}><CloudUpload size={16}/>上传 {checked.length} 项</button></>);
}

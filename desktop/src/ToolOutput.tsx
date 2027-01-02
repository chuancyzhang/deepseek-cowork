import {useEffect, useRef, useState, type ReactNode} from 'react';
import {BookOpen, Check, ChevronRight, CircleAlert, Clock, ExternalLink, FileText, Folder, Globe, Image as ImageIcon, Layers, RefreshCw, Search, Square, Wrench} from 'lucide-react';
import {useDisclosure} from './host/context';
import {formatDuration} from './runtime';
import ImageAttachments from './ImageAttachment';
import DocumentRenderPreview, {documentRenderScope, documentRenderTitle} from './DocumentRenderPreview';
import {parallelOutputText,parallelToolRows,parallelToolTitle,type ParallelToolRow,type SubcallProgress} from './parallelTools';
import {objectValue} from './subagents';

type Output = {preview:string; path:string; bytes:number; status:string; incomplete:boolean; reason?:string; started_at:number; finished_at?:number; records?:{channel:string;text:string;sequence:number}[]; cursor:number; has_more:boolean};
const call = <T = any,>(params:any) => window.cowork.call<T>('task.output', params);
const statusNames:Record<string,string> = {running:'运行中', succeeded:'已完成', failed:'失败', cancelled:'已停止', unknown:'结果未确认'};
const preview = (text:string) => new TextDecoder().decode(new TextEncoder().encode(text).slice(-8192)).replace(/\r\n?/g,'\n').trimEnd().split('\n').slice(-8);

type SourceLink = (name:string,result:any)=>ReactNode;
function ParallelToolItem({row,scope,cid,onFile,sourceLink}:{sourceLink:SourceLink;row:ParallelToolRow;scope:string;cid:string;onFile:(path:string)=>void}) {
  const [expanded,setExpanded]=useDisclosure<boolean>(scope+':'+row.index,false);
  const icons:Record<string,typeof Wrench>={file:FileText,document:FileText,folder:Folder,search:Search,image:ImageIcon,history:BookOpen,browser:Globe};
  const Icon=icons[row.kind] || Wrench;
  const StateIcon=row.failed?CircleAlert:row.status==='ok'?Check:row.status==='cancelled'?Square:Clock;
  const documentRender=row.name==='document_render';
  const documentResult=documentRender && row.hasResult && !row.failed && row.result?.ok!==false;
  return <div className="parallel-item" data-index={row.index} data-reading-key={'item:'+row.index+':'+scope}>
    <div className="parallel-item-heading">
      <button className="parallel-item-toggle" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
        <ChevronRight size={12} className={expanded?'rotated':''}/><Icon size={13}/><span>{documentRender?documentRenderTitle(row.result,row.args):row.title}</span>
      </button>
      {row.paths.length ? row.paths.map(path=><button className="text-link process-path parallel-target" key={path} title={path} onClick={()=>onFile(path)}>{path.split(/[\\/]/).pop() || path}</button>)
        : row.target && <span className="parallel-target" title={row.target}>{row.target}</span>}
      {row.status==='ok' && sourceLink(row.name,row.result)}
      <small className="parallel-item-state" data-failed={row.failed || undefined}><StateIcon size={12}/>{row.state}</small>
      {row.duration!=null && <small className="process-duration">{formatDuration(row.duration)}</small>}
    </div>
    {row.failed && row.error && <p className="process-tool-error error-text">{row.error}</p>}
    {expanded && <div className="parallel-item-output">
      {documentResult ? <>{documentRenderScope(row.args) && <p className="muted">{documentRenderScope(row.args)}</p>}
        <DocumentRenderPreview cid={cid} callId={scope+':'+row.index} sourcePath={row.args.path || row.result.path || ''} result={row.result} onFile={onFile}/></>
        : row.preview ? <div className="tool-output-preview" aria-label={row.title+'输出'}>{row.preview.split('\n').map((line,index)=><div className="tool-output-line" key={index}>{line || '\u00a0'}</div>)}</div>
        : !row.images.length && <p className="muted">{row.status==='pending'?'等待结果':row.status==='unknown'?'尚未收到结果':row.status==='cancelled'?'执行前已停止':row.failed?'查看详情了解失败原因':'结果见详情'}</p>}
      {!documentResult && row.truncated && <small className="muted">摘要已截断，完整内容见详情</small>}
      {!!row.images.length && <><p className="muted">已查看 {row.images.length} 张图片</p><ImageAttachments cid={cid} files={row.images} onOpen={onFile}/></>}
    </div>}
  </div>;
}

export function ParallelToolProcess({cid,runId,callId,args,result,progress,running,details,onFile,sourceLink}: {
  sourceLink:SourceLink;
  cid:string;runId:string;callId:string;args:any;result:any;progress?:SubcallProgress;running:boolean;details:()=>void;onFile:(path:string)=>void;
}) {
  const scope='parallel-expanded:'+cid+':'+runId+':'+callId;
  const [expanded,setExpanded]=useDisclosure<boolean>(scope,true);
  const rows=parallelToolRows(args,result,progress,running),title=parallelToolTitle(rows);
  const aggregate=objectValue(result);
  const returned=rows.filter(row=>!['pending','unknown'].includes(row.status)).length,failed=rows.filter(row=>row.failed).length;
  return <div className="process-step parallel-step" data-reading-key={'tool:'+callId}>
    <Layers className="timeline-node" size={14} aria-hidden="true"/>
    <div className="process-tool-heading">
      <button className="process-tool parallel-heading" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}><ChevronRight className={expanded?'rotated':''} size={13}/><span>{title}</span>
        {!!rows.length && <small className="process-tool-state">已返回 {returned}/{rows.length}</small>}{aggregate.status==='cancelled' && <small className="process-tool-state">已停止</small>}{failed>0 && <small className="error-text">· {failed} 项失败</small>}
      </button>
      <button className="process-tool-detail" onClick={details} aria-label={'查看'+title+'详情'}>详情 <ExternalLink size={12}/></button>
    </div>
    {aggregate.error && <p className="process-tool-error error-text">{parallelOutputText(aggregate.error)}</p>}
    {expanded ? <div className="parallel-items">{rows.map(row=><ParallelToolItem sourceLink={sourceLink} key={row.index} row={row} scope={scope} cid={cid} onFile={onFile}/>)}{!rows.length && <p className="muted">{running?'正在准备查询':'没有可展示的子项，详情中可查看返回值'}</p>}</div>
      : <div className="parallel-summary">{rows.map(row=>row.target.split(/[\\/]/).pop() || row.title).join('、')}</div>}
  </div>;
}

export function ToolProcess({cid,runId,callId,title,name,state,running,result,failed,details,children,expandedContent,source,showName=true,readOnly=false}: {
  source?:ReactNode;
  cid:string;runId?:string;callId:string;title:string;name:string;state:string;running:boolean;result?:string;failed:boolean;details:()=>void;children?:ReactNode;expandedContent?:ReactNode;showName?:boolean;readOnly?:boolean;
}) {
  const [expanded,setExpanded] = useDisclosure<boolean>('tool-expanded:'+cid+':'+(runId || '')+':'+callId, false);
  const [output,setOutput] = useState<Output|null>(null), [failure,setFailure]=useState(''), [revision,setRevision]=useState(0);
  const root=useRef<HTMLDivElement>(null), [visible,setVisible]=useState(false);
  useEffect(()=>{
    const observer=new IntersectionObserver(entries=>setVisible(entries.some(entry=>entry.isIntersecting)));
    if(root.current)observer.observe(root.current);
    return()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    if(!visible || !expanded || readOnly || !callId || !runId)return;
    let stopped=false, timer:ReturnType<typeof setTimeout>;
    async function update() {
      try {
        const next=await call<Output|null>({conversation_id:cid,run_id:runId,call_id:callId});
        if(stopped)return;
        setOutput(next);setFailure('');
        if(running)timer=setTimeout(update,250);
      } catch(error) {if(!stopped)setFailure('输出暂时无法读取：'+(error as Error).message);}
    }
    void update();return()=>{stopped=true;clearTimeout(timer);};
  },[cid,runId,callId,visible,expanded,running,revision,readOnly]);
  const text=output?.preview || result || '';
  const hasOutput=!['request_user_input','request_user_approval'].includes(name) && Boolean(text || output || ['bash','run_python_code','run_node_code','run_skill_script','install_package'].includes(name));
  const duration=output && Math.max(0,(output.finished_at || Date.now()/1000)-output.started_at);
  const status = <><small className="process-tool-state" data-failed={failed || output?.status==='failed' || undefined}>{state==='正在停止' ? state : output ? statusNames[output.status] || state : state}</small>{duration != null && <small className="process-duration">{formatDuration(duration)}</small>}</>;
  return <div ref={root} className="process-step tool-step" data-reading-key={'tool:'+callId}>
    <Wrench className="timeline-node" size={14} aria-hidden="true"/>
    <div className="process-tool-heading">
      <button className="process-tool" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}><ChevronRight className={expanded?'rotated':''} size={13} aria-hidden="true"/><span>{title}</span>{!source && status}</button>
      {source && <>{source}{status}</>}
      <button className="process-tool-detail" aria-label={'查看'+title+'详情'} onClick={details}>详情 <ExternalLink size={12}/></button>
    </div>
    {showName && title!==name && <code className="process-tool-name">{name}</code>}
    {expandedContent && children}
    {expanded && <>
      {expandedContent ?? (hasOutput && <div className="tool-output-preview" aria-label={name+' 输出'}>{preview(text).map((line,index)=><div className="tool-output-line" key={index}>{line || '\u00a0'}</div>)}</div>)}
      {output?.reason && <p className={output.incomplete?'muted':'error-text'}>{output.reason}</p>}
      {failure && <p className="error-text" role="alert">{failure}<button className="text-link" onClick={()=>setRevision(value=>value+1)}>重试</button></p>}
    </>}
    {!expandedContent && children}
  </div>;
}

export function ToolOutputDetail({cid,runId,callId,running}:{cid:string;runId?:string;callId:string;running:boolean}) {
  const [page,setPage]=useState<Output|null>(null),[failure,setFailure]=useState(''),[cursor,setCursor]=useState(0),[revision,setRevision]=useState(0),[follow,setFollow]=useState(true);
  const cursors=useRef<number[]>([]);
  useEffect(()=>{setPage(null);setCursor(0);cursors.current=[];setFollow(true);},[cid,runId,callId]);
  useEffect(()=>{
    if(!runId)return;
    let stopped=false,timer:ReturnType<typeof setTimeout>;
    async function update(){
      try {
        const next=await call<Output|null>({conversation_id:cid,run_id:runId,call_id:callId,cursor});
        if(stopped)return;
        setPage(next);setFailure('');
        if(running)timer=setTimeout(update,500);
      }catch(error){if(!stopped)setFailure((error as Error).message);}
    }
    void update();return()=>{stopped=true;clearTimeout(timer);};
  },[cid,runId,callId,cursor,running,revision]);
  useEffect(()=>{
    if(follow && page?.has_more && page.cursor>cursor){cursors.current.push(cursor);setCursor(page.cursor);}
  },[page,follow,cursor]);
  if(!page && !failure)return null;
  return <section className="tool-output-detail" aria-label="已保存输出">
    <div className="context-heading"><strong>输出</strong><button className="text-link" aria-pressed={follow} onClick={()=>{setFollow(!follow);}}>{follow?'停止跟随':'跟随输出'}</button>{page && <button className="text-link" onClick={()=>void window.cowork.call('file.reveal',{conversation_id:cid,path:page.path}).catch(error=>setFailure(error.message))}>打开日志位置</button>}</div>
    {page?.reason && <p className={page.incomplete?'muted':'error-text'}>{page.reason}</p>}
    {failure && <p className="error-text" role="alert">{failure}<button className="text-link" onClick={()=>setRevision(value=>value+1)}><RefreshCw size={12}/>重试</button></p>}
    <div className="tool-log-pages"><button className="text-link" disabled={!cursors.current.length} onClick={()=>{setFollow(false);setCursor(cursors.current.pop() || 0);}}>上一段</button><span>{cursor.toLocaleString()}–{(page?.cursor || cursor).toLocaleString()} / {(page?.bytes || 0).toLocaleString()} 字节</span><button className="text-link" disabled={!page?.has_more} onClick={()=>{setFollow(false);cursors.current.push(cursor);setCursor(page!.cursor);}}>下一段</button></div>
    <pre className="tool-log-content" onWheel={()=>setFollow(false)} onPointerDown={()=>setFollow(false)}>{page?.records?.map(record=><span key={record.sequence} className={record.channel==='stderr'?'tool-log-stderr':undefined}>{record.text}</span>)}</pre>
  </section>;
}

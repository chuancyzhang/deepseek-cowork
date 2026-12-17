import {useEffect, useRef, useState, type ReactNode} from 'react';
import {Bold, MessageSquarePlus, ChevronLeft, ChevronRight, Eye, Heading2, Italic, List, PanelLeft, Pencil, Quote, Sparkles, Square, Undo2, Upload, X} from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {operation, rpc} from '../managementApi';
import type {LibrarySelection} from './libraryCatalog';
import {FileMark} from './LibraryCovers';

export type WritingMode='write'|'compare'|'ai';
export type WritingState={mode:WritingMode; refs:LibrarySelection[]; instruction:string; preview?:boolean; previous?:string};
type Props={
  answer?:string;source:string; generation?:number; value:string; options:LibrarySelection[]; draft:WritingState;
  change:(patch:Partial<WritingState>&{text?:string})=>void; render:(value:any,item:LibrarySelection)=>ReactNode;
  upload?:(()=>void); working:(value:boolean)=>void; disabled:boolean;
};
const token=(v:LibrarySelection)=>JSON.stringify([v.collection,v.item]);
export default function LibraryWriting({answer,source,generation,value,options,draft,change,render,upload,working,disabled}:Props){
  const {mode,refs,instruction,preview}=draft;
  const original=useRef<HTMLDivElement>(null),field=useRef<HTMLTextAreaElement>(null);
  const [position,setPosition]=useState(0),[data,setData]=useState<any>(),[failure,setFailure]=useState(''),[job,setJob]=useState<any>();
  const [retry,setRetry]=useState(0);
  const controller=useRef<AbortController|null>(null);
  const documents=[...new Map([...refs,...options].map(entry=>[token(entry),entry])).values()];
  const active=documents[Math.min(position,documents.length-1)];
  const identity=active?token(active):'';
  useEffect(()=>{
    setFailure('');setData(null);
    if(mode!=='compare'||!active)return;
    const request=new AbortController();
    void operation('library.read',{source,...active,generation},undefined,request.signal).then(next=>{
      if(!request.signal.aborted)setData({identity,next});
      else if(next?.payload?.url)void rpc('file.release_preview',{url:next.payload.url}).catch(console.warn);
    }).catch(error=>{if(!request.signal.aborted)setFailure(error.message)});
    return ()=>request.abort();
  },[mode,identity,source,generation,retry]);
  useEffect(()=>()=>{controller.current?.abort()},[]);
  function format(before:string,after=''){
    const el=field.current;if(!el)return;
    const start=el.selectionStart,end=el.selectionEnd;
    change({text:value.slice(0,start)+before+value.slice(start,end)+after+value.slice(end)});
    requestAnimationFrame(()=>{el.focus();el.setSelectionRange(start+before.length,end+before.length)});
  }
  async function generate(){
    if(controller.current)return;
    const abort=new AbortController();
    controller.current=abort;working(true);setFailure('');setJob({message:'正在整理…'});
    try{
      const result=await operation('library.compose',{source,generation,items:refs,instruction,draft:value},setJob,abort.signal);
      if(!abort.signal.aborted)change({text:result.text,previous:value,preview:true});
    }catch(error){if(!abort.signal.aborted)setFailure((error as Error).message)}
    finally{controller.current=null;if(!abort.signal.aborted){working(false);setJob(null)}}
  }
  const current=data?.identity===identity?data.next:null;
  const chosen=refs.map(token);
  const switchMode=(mode:WritingMode)=>change({mode});
  return <div className={'lib-writing mode-'+mode}>
    {mode==='compare'&&<aside className="lib-original">
      {active?<><div className="lib-writing-top"><FileMark item={active}/>
        <select aria-label="选择原文" value={identity} onChange={e=>setPosition(documents.findIndex(v=>token(v)===e.target.value))}>
          {documents.map(item=><option key={token(item)} value={token(item)}>{item.title}</option>)}</select>
        <button className="icon-button" aria-label="上一篇" disabled={position<=0} onClick={()=>setPosition(position-1)}><ChevronLeft size={16}/></button>
        <button className="icon-button" aria-label="下一篇" disabled={position>=documents.length-1} onClick={()=>setPosition(position+1)}><ChevronRight size={16}/></button>
      </div>
      <div ref={original} className="library-document-content">{current?render(current,active):failure?<button className="secondary" onClick={()=>setRetry(retry+1)}>重试</button>:<p className="muted">正在读取资料…</p>}</div>
      <button className="text-link lib-excerpt" onMouseDown={e=>e.preventDefault()} onClick={()=>{
        const selected=window.getSelection();
        const quote=selected?.anchorNode&&selected.focusNode&&original.current?.contains(selected.anchorNode)&&original.current.contains(selected.focusNode)?selected.toString().trim():'';
        if(!quote){setFailure('请在原文中选中要摘录的文字。');return}
        setFailure('');change({text:value+(value?'\n\n':'')+'> '+quote.split('\n').join('\n> ')+'\n\n——《'+active.title+'》',previous:value,preview:false});
        requestAnimationFrame(()=>{const el=field.current;if(el)el.scrollTop=el.scrollHeight});
      }}><Quote size={15}/>摘录到笔记</button></>:<p className="muted">当前目录没有可对照的原文</p>}
    </aside>}
    <div className="lib-paper">
      <div className="lib-writing-top">
        {([['write','专注写作',Pencil],['compare','对照原文',PanelLeft],['ai','AI 整理',Sparkles]] as const).map(([id,label,Icon])=>
          <button key={id} className="icon-button" title={label} aria-label={label} aria-pressed={id===mode} disabled={disabled} onClick={()=>switchMode(id)}><Icon size={16}/></button>)}
        <span className="lib-spacer"/>
        {draft.previous!==undefined&&<button className="icon-button" title="撤销整理" aria-label="撤销整理" disabled={disabled} onClick={()=>change({text:draft.previous,previous:undefined,preview:false})}><Undo2 size={16}/></button>}
        <button className="icon-button" title={preview?'继续编辑':'预览'} aria-label={preview?'继续编辑':'预览'} disabled={disabled} onClick={()=>change({preview:!preview})}>{preview?<Pencil size={16}/>:<Eye size={16}/>}</button>
      </div>
      {!preview&&<div className="lib-format">
        {([['小标题',Heading2,'## ',''],['加粗',Bold,'**','**'],['斜体',Italic,'*','*'],['列表',List,'- ',''],['引用',Quote,'> ','']] as const).map(([label,Icon,b,a])=>
          <button key={label} className="icon-button" title={label} aria-label={label} disabled={disabled} onClick={()=>format(b,a)}><Icon size={15}/></button>)}
      </div>}
      {failure&&<p role="alert" className="error-text">{failure}</p>}
      {preview?<article className="markdown"><Markdown remarkPlugins={[remarkGfm]} components={{img:()=>null,a:({children})=><span>{children}</span>}}>{value}</Markdown></article>:
        <textarea ref={field} aria-label="正文" placeholder="开始写作…" readOnly={disabled} value={value} onChange={event=>change({text:event.target.value})}/>}
    </div>
    {mode==='ai'&&<aside className="lib-assist">
      <div className="lib-writing-top"><Sparkles size={17}/><strong>AI 整理</strong><span className="lib-spacer"/>
        {answer&&<button className="icon-button" aria-label="插入上条回答" title="插入上条回答" disabled={disabled} onClick={()=>change({text:[value,answer].filter(Boolean).join('\n\n'),preview:true,previous:value})}><MessageSquarePlus size={16}/></button>}
        {upload&&<button className="icon-button" aria-label="上传参考文件" title="上传参考文件" disabled={disabled} onClick={upload}><Upload size={16}/></button>}
        <button className="icon-button" aria-label="收起助手" disabled={disabled} onClick={()=>switchMode('write')}><X size={16}/></button></div>
      <div className="lib-refs">{documents.map(v=><label key={token(v)}>
        <input type="checkbox" checked={chosen.includes(token(v))} disabled={disabled} onChange={e=>change({refs:e.target.checked?[...refs,v]:refs.filter(i=>token(i)!==token(v))})}/>
        <FileMark item={v}/><span>{v.title}</span></label>)}</div>
      <div className="lib-instruction">
        <textarea aria-label="整理要求" placeholder="写下整理要求…" rows={2} readOnly={disabled} value={instruction} onChange={e=>change({instruction:e.target.value})}/>
        {job?<div className="lib-job"><span role="status">{job.message}</span><button className="icon-button" aria-label="停止整理" title="停止整理" onClick={()=>void rpc('jobs.cancel',{id:job.id}).catch(error=>setFailure(error.message))} disabled={!job.id}><Square size={15}/></button></div>:
        <button className="secondary" disabled={disabled||!instruction.trim()||!refs.length&&!value.trim()} onClick={()=>void generate()}><Sparkles size={15}/>生成草稿</button>}
      </div>
    </aside>}
  </div>;
}

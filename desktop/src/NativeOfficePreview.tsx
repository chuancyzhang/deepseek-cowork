import {useEffect, useMemo, useRef, useState} from 'react';
import {ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Minus, PanelLeft, Plus, Printer, Search, Sun, X} from 'lucide-react';
import type {FileSession} from './types';
import {useHostField} from './host/context';
import {useFileToolbarContribution} from './FileToolbar';
import {rpc} from './managementApi';
import './native-office-preview.css';

type View = {page:number;pages:number;zoom:string|number;outline:boolean;canOutline:boolean;matches:number;hit:number;scrollY?:number};
const initialView:View={page:1,pages:0,zoom:'fit',outline:false,canOutline:false,matches:0,hit:0};
const release=(url:string)=>url&&void rpc('file.release_preview',{url}).catch(error=>console.warn('native_preview_release_failed',error.message));

function ReaderFrame({file,frameKey,shown,view,onLoad,onState,onError,onFind,onWarning,commands}: {
  file:FileSession;shown:boolean;view:any;onLoad:()=>void;onState:(state:Partial<View>)=>void;onError:(message:string)=>void;
  frameKey:string;onFind:()=>void;onWarning:(message:string)=>void;commands:Map<string,(value:any)=>void>;
}) {
  const frame=useRef<HTMLIFrameElement>(null);
  const callbacks=useRef({onLoad,onState,onError,onFind,onWarning,view});callbacks.current={onLoad,onState,onError,onFind,onWarning,view};
  const sheet=['xlsx','xls'].includes(file.payload.native_format);
  useEffect(()=>{
    let alive=true,loaded=false,lastMessage='none';const started=performance.now();
    const diagnostic={format:file.payload.native_format,version:file.fingerprint.slice(0,12)};
    console.info('native_preview_started',JSON.stringify(diagnostic));
    const send=(method:string,...args:any[])=>frame.current?.contentWindow?.postMessage({channel:'cowork-editor-host-v1',method,args},'*');
    commands.set(frameKey,value=>send('command',value));
    const theme=()=>{
      if(!frame.current)return;
      const css=getComputedStyle(frame.current);
      const value=Object.fromEntries(Object.entries({bg:'--soft',panel:'--bg',text:'--text',muted:'--muted',line:'--line',selection:'--hover'}).map(([key,token])=>[key,css.getPropertyValue(token).trim()]));
      send('setTheme',value);
    };
    const listener=(event:MessageEvent)=>{
      if(event.source!==frame.current?.contentWindow||event.data?.channel!=='cowork-editor-v1'||!alive)return;
      const {method,args=[]}=event.data;
      lastMessage=method;
      if(method==='ready'){
        theme();
        if(sheet){send('setReadOnly',true);send('load',file.id,file.payload.snapshot);}
        else send('load',file.id,{native_format:file.payload.native_format,url:file.payload.url},callbacks.current.view);
      }
      if((method==='previewLoaded'||method==='editorLoaded')&&args[0]===file.id){
        loaded=true;clearTimeout(timeout);callbacks.current.onLoad();
        console.info('native_preview_ready',JSON.stringify({format:file.payload.native_format,version:file.fingerprint.slice(0,12),...args[1],total_ms:performance.now()-started}));
      }
      if(method==='previewState'&&args[0]===file.id)callbacks.current.onState(args[1]);
      if(method==='previewFind')callbacks.current.onFind();
      if(method==='previewWarning'&&args[0]===file.id)callbacks.current.onWarning(args[1]);
      if(method==='reportError'){clearTimeout(timeout);console.warn('native_preview_failed',file.payload.native_format,String(args[0]));callbacks.current.onError(String(args[0]));}
    };
    const timeout=setTimeout(()=>{if(!loaded){console.warn('native_preview_failed',JSON.stringify({...diagnostic,reason:'timeout',last_message:lastMessage,elapsed_ms:performance.now()-started}));callbacks.current.onError('预览耗时过长，可以重试或在本机应用中打开。');}},30000);
    window.addEventListener('message',listener);
    const observer=new MutationObserver(theme);
    for(let element:HTMLElement|null=frame.current;element;element=element.parentElement)observer.observe(element,{attributes:true,attributeFilter:['style','class','data-theme']});
    window.addEventListener('cowork:themechange',theme);
    return()=>{alive=false;clearTimeout(timeout);observer.disconnect();window.removeEventListener('cowork:themechange',theme);window.removeEventListener('message',listener);send('dispose');commands.delete(frameKey);};
  },[file.id]);
  return <iframe ref={frame} className="native-office-frame" data-pending={!shown} aria-hidden={!shown} title={'预览 '+file.name}
    sandbox="allow-scripts allow-same-origin" src={`cowork-editor://builtin/${sheet?'sheet':'office-preview'}.html`}/>;
}

export default function NativeOfficePreview({file,scope,onPrint,active=true,releaseOnUnmount=false}: {
  file:FileSession;scope:string;onPrint?:()=>void;active?:boolean;releaseOnUnmount?:boolean;
}) {
  const [saved,setSaved]=useHostField('native-reader:'+scope+':'+file.path,{page:1,zoom:'fit' as string|number,brightness:100,scrollY:0});
  const [display,setDisplay]=useState<{file:FileSession;key:string}|null>(null),[failed,setFailed]=useState(''),[retry,setRetry]=useState(0),[cancelled,setCancelled]=useState(false);
  const [view,setView]=useState<View>(initialView),[finding,setFinding]=useState(false),[query,setQuery]=useState('');
  const [warnings,setWarnings]=useState<Record<string,string[]>>({}),[brightnessOpen,setBrightnessOpen]=useState(false);
  const search=useRef<HTMLInputElement>(null),commands=useRef(new Map<string,(value:any)=>void>()),frameViews=useRef(new Map<string,Partial<View>>());
  const latest=useRef(file);latest.current=file;
  const owned=useRef(new Set<string>());owned.current.add(file.payload.url);
  const candidateKey=file.id+':'+retry;
  const pending=display?.key!==candidateKey;
  const sheet=['xlsx','xls'].includes(file.payload.native_format);
  const send=(value:any)=>commands.current.get(display?.key||candidateKey)?.(value);
  useEffect(()=>{setFailed('');setCancelled(false);},[file.id]);
  useEffect(()=>()=>{owned.current.forEach(url=>{if(releaseOnUnmount||url!==latest.current.payload.url)release(url);});},[releaseOnUnmount]);
  useEffect(()=>{if(finding)search.current?.focus();},[finding]);
  useEffect(()=>{const timer=setTimeout(()=>send({type:'find',query}),150);return()=>clearTimeout(timer);},[query]);
  const controls=useMemo(()=><>
    {!sheet&&<button className="icon-button" aria-label={file.payload.native_format==='pptx'?'缩略图':'文档目录'} title={file.payload.native_format==='pptx'?'缩略图':'文档目录'} aria-pressed={view.outline} disabled={!view.canOutline} onClick={()=>send({type:'outline'})}><PanelLeft size={16}/></button>}
    <button className="icon-button" title="查找 · Ctrl+F" aria-label="查找文档" onClick={()=>setFinding(value=>!value)}><Search size={16}/></button>
    <span className="native-toolbar-space"/>
    {onPrint&&<button className="native-print-button" onClick={onPrint}><Printer size={15}/>打印版式</button>}
  </>,[sheet,view.outline,view.canOutline,onPrint,pending,display]);
  const contribution=useMemo(()=>active?{controls}:null,[active,controls]);
  const integrated=useFileToolbarContribution(contribution);
  function state(value:Partial<View>){setView(previous=>({...previous,...value}));setSaved(previous=>({...previous,...(value.page?{page:value.page}:{}),...(value.zoom?{zoom:value.zoom}:{}),...(value.scrollY!==undefined?{scrollY:value.scrollY}:{})}));}
  function loaded(candidate:FileSession,key:string){
    if(latest.current.id!==candidate.id)return;
    if(display&&display.file.payload.url!==candidate.payload.url){release(display.file.payload.url);owned.current.delete(display.file.payload.url);}
    setDisplay({file:candidate,key});setFailed('');state(frameViews.current.get(key)||{});
  }
  const diagnostics=[...new Set([...((display?.file||file).payload.warnings || []),...(warnings[display?.key||candidateKey]||[])])];
  return <div className="native-office-reader" onKeyDown={event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){event.preventDefault();setFinding(true);}}}>
    {!integrated&&<div className="file-toolbar native-office-tools">{controls}</div>}
    {finding&&<div className="native-office-find"><Search size={15}/><input ref={search} type="search" aria-label="在文档中查找" placeholder="查找" value={query} onChange={event=>setQuery(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();send({type:'find',query,step:event.shiftKey?-1:1});}if(event.key==='Escape')setFinding(false);}}/>
      <span role="status">{query?(view.matches?`${view.hit} / ${view.matches}`:'无结果'):''}</span>
      <button className="icon-button" aria-label="上一个结果" onClick={()=>send({type:'find',query,step:-1})}><ChevronUp size={15}/></button><button className="icon-button" aria-label="下一个结果" onClick={()=>send({type:'find',query,step:1})}><ChevronDown size={15}/></button>
      <button className="icon-button" aria-label="关闭查找" onClick={()=>{setFinding(false);setQuery('');send({type:'find',query:''});}}><X size={15}/></button></div>}
    {diagnostics.length>0&&<details className="office-preview-diagnostics"><summary>部分内容可能显示不完整</summary>{diagnostics.map(message=><p key={message}>{message}</p>)}</details>}
    {(failed||cancelled)&&<div className="file-update-notice" role="alert"><span>{display?'刷新未完成，当前内容已保留。':''}{failed||'已停止载入。'}</span><button className="text-link" onClick={()=>{setFailed('');setCancelled(false);setRetry(value=>value+1);}}>重试</button></div>}
    <div className="native-office-pages">
      {[...(display?[display]:[]),...(pending&&!cancelled&&!failed?[{file,key:candidateKey}]:[])].map(entry=><ReaderFrame key={entry.key} frameKey={entry.key} file={entry.file} shown={display?.key===entry.key} view={saved} commands={commands.current}
        onLoad={()=>loaded(entry.file,entry.key)} onState={value=>{frameViews.current.set(entry.key,{...frameViews.current.get(entry.key),...value});if(display?.key===entry.key)state(value);}} onError={setFailed} onFind={()=>setFinding(true)} onWarning={message=>setWarnings(value=>({...value,[entry.key]:[...(value[entry.key]||[]),message]}))}/>)}
      {pending&&!failed&&!cancelled&&<div className={'native-office-loading'+(display?' native-office-refreshing':'')} role="status"><span>{display?'正在刷新…':'正在打开文档…'}</span><button className="text-link" onClick={()=>setCancelled(true)}>取消</button></div>}
    </div>
    {!sheet&&<footer className="native-office-footer">
      {view.pages>0&&<div className="native-page-navigation"><button className="icon-button" aria-label="上一页" disabled={view.page<=1} onClick={()=>send({type:'page',value:view.page-1})}><ChevronLeft size={15}/></button><span>{view.page} / {view.pages}</span><button className="icon-button" aria-label="下一页" disabled={view.page>=view.pages} onClick={()=>send({type:'page',value:view.page+1})}><ChevronRight size={15}/></button></div>}
      <div className="native-reading-controls"><button className="icon-button" aria-label="阅读亮度" title="阅读亮度" aria-expanded={brightnessOpen} onClick={()=>setBrightnessOpen(value=>!value)}><Sun size={15}/></button>
        {brightnessOpen&&<label>亮度<input type="range" min={85} max={100} value={saved.brightness} onChange={event=>{const value=Number(event.target.value);setSaved(previous=>({...previous,brightness:value}));send({type:'brightness',value});}}/></label>}
        <button className="icon-button" aria-label="缩小" onClick={()=>send({type:'zoom',step:-10})}><Minus size={15}/></button>
        <select aria-label="缩放比例" value={view.zoom} onChange={event=>send({type:'zoom',value:event.target.value==='fit'?'fit':Number(event.target.value)})}><option value="fit">适应页面</option>{[...new Set([50,75,100,125,150,200,300,...(typeof view.zoom==='number'?[view.zoom]:[])])].sort((a,b)=>a-b).map(value=><option key={value} value={value}>{value}%</option>)}</select>
        <button className="icon-button" aria-label="放大" onClick={()=>send({type:'zoom',step:10})}><Plus size={15}/></button></div>
    </footer>}
  </div>;
}

import {useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type RefObject} from 'react';
import {ChevronDown, ChevronRight, Copy, FileText, Folder, Link} from 'lucide-react';
import './chatLinks.css';

export type ChatTarget = {id:string; title:string; owner?:string; archived:boolean; project?:string};
const pattern = /cowork:\/\/chats\/([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}|[a-f\d]{32}|[a-zA-Z0-9_.%~-]+)/g;
export const chatLink = (id:string) => 'cowork://chats/' + encodeURIComponent(id);
function matches(text:string) {
  return Array.from(text.matchAll(pattern), m => {
    let id=m[1];
    try { id=decodeURIComponent(id); } catch { /* The host will reject a malformed link at submission. */ }
    return {id, value:m[0], start:m.index, end:m.index+m[0].length};
  });
}

export function chatTitle(text:string) {
  return text.replace(pattern,'对话').trim().slice(0,24);
}

export function CopyChat({id, close, notify}: {id:string;close:()=>void;notify:(text:string)=>void}) {
  const [open,setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  async function copy(kind:string) {
    close();
    try {
      const text = kind==='link' ? chatLink(id) : await window.cowork.call<string>('conversation.copy',{conversation_id:id,kind});
      await window.cowork.call('clipboard.write',{text});
      notify(kind==='link'?'已复制对话链接':kind==='markdown'?'已复制对话内容（Markdown）':'已复制工作目录');
    } catch (error) {notify('复制未完成。'+(error as Error).message);}
  }
  return <div className="chat-copy" onKeyDown={event=>{
    if(open && ['ArrowLeft','Escape'].includes(event.key)){
      event.preventDefault();event.stopPropagation();setOpen(false);trigger.current?.focus();
    }
    if(event.key==='ArrowRight' && event.target===trigger.current){
      event.preventDefault();setOpen(true);requestAnimationFrame(()=>trigger.current?.nextElementSibling?.querySelector('button')?.focus());
    }
  }}>
    <button ref={trigger} role="menuitem" aria-expanded={open} aria-haspopup="menu" onClick={()=>setOpen(!open)}>
      <Copy size={15}/>复制{open?<ChevronDown size={14}/>:<ChevronRight size={14}/>}
    </button>
    {open && <div role="menu" aria-label="复制聊天内容">
      <button role="menuitem" onClick={()=>void copy('link')}><Link size={14}/>复制对话链接</button>
      <button role="menuitem" onClick={()=>void copy('markdown')}><FileText size={14}/>复制为 Markdown</button>
      <button role="menuitem" onClick={()=>void copy('workspace')}><Folder size={14}/>复制工作目录</button>
    </div>}
  </div>;
}

export function useChatTargets(enabled:boolean, cid?:string, ids?:string[]) {
  const [state,set] = useState<{cid?:string; key?:string; items:ChatTarget[]; error?:string; loading?:boolean}>({items:[]});
  const key=JSON.stringify(ids);
  useEffect(()=>{
    if(!enabled)return;
    let alive=true;
    set(old=>({cid,key,items:old.cid===cid && ids?old.items:[],loading:true}));
    window.cowork.call<ChatTarget[]>('conversation.links',{conversation_id:cid,ids})
      .then(items=>{if(alive)set({cid,key,items});},reason=>{if(alive)set({cid,key,items:[],error:reason.message});});
    return ()=>{alive=false;};
  },[enabled,cid,key]);
  if(state.cid!==cid || key!==state.key)return {...state,items:state.cid===cid?state.items:[],loading:true,error:undefined};
  return state;
}

/** Resolve titles in a batch, scoped to this chat. A streaming ID may still be incomplete. */
export function useMarkdownChats(text:string, cid?:string, open?:(id:string)=>void, streaming=false) {
  const links=useMemo(()=>cid && open && text.includes('cowork://chats/') ? matches(text) : [],[text,cid,open]);
  const ids=[...new Set(links.filter(link=>!streaming || link.end<text.length).map(link=>link.id))];
  const {items,loading,error}=useChatTargets(ids.length>0,cid,ids);
  if(!links.length || !open)return;
  const targets=new Map(items.map(item=>[item.id,item]));
  return {open,loading,error,byUrl:new Map(links.map(link=>[link.value,targets.get(link.id)]))};
}

export function LinkedText({text, titles, open}: {text:string; titles:Record<string,string>; open:(id:string)=>void}) {
  const parts=[];let start=0;
  for(const m of matches(text)){
    if(!titles[m.id])continue;
    parts.push(text.slice(start,m.start),<button key={m.start} className="text-link chat-inline-link"
      title={'打开'+titles[m.id]} onClick={()=>open(m.id)}>@{titles[m.id]}</button>);
    start=m.end;
  }
  return <>{parts}{text.slice(start)}</>;
}

// The draft and receipt always use the same stable URLs. Only the native
// textarea's display and caret positions are projected onto readable labels.
export function useChatInput(text:string, setText:(s:string)=>void, input:RefObject<HTMLTextAreaElement|null>,
                             open:(id:string)=>void, cid?:string) {
  const links=useMemo(()=>text.includes('cowork://chats/')?matches(text):[],[text]);
  const resolved=useChatTargets(links.length>0,cid,[...new Set(links.map(l=>l.id))]);
  const view=useMemo(()=>{
    let display='',cursor=0;
    const parts=links.map(link=>{
      const key=resolved.items.find(item=>item.id===link.id);
      const label=key?'@「'+key.title.replace(/\s+/g,' ').slice(0,48)+'」':link.value;
      display+=text.slice(cursor,link.start);
      const left=display.length;
      display+=label;
      cursor=link.end;
      return {...link,left,right:display.length,label,title:key?.title};
    });
    display+=text.slice(cursor);
    return {display,parts};
  },[text,links,resolved.items]);
  function rawAt(pos:number,end=false) {
    let shift=0;
    for(const p of view.parts){
      if(pos<=p.left)break;
      if(pos<p.right)return end?p.end:p.start;
      shift+=p.value.length-p.label.length;
    }
    return pos+shift;
  }
  function shownAt(pos:number) {
    let shift=0;
    for(const p of view.parts){
      if(pos<=p.start)break;
      if(pos<p.end)return p.right;
      shift+=p.label.length-p.value.length;
    }
    return pos+shift;
  }
  const selection=useRef<{text:string;start:number;end:number}|null>(null);
  function remember(){
    const field=input.current;
    if(field)selection.current={text,start:rawAt(field.selectionStart),end:rawAt(field.selectionEnd,true)};
  }
  const caret=useRef<number|null>(null), mirror=useRef<HTMLSpanElement>(null);
  function sync(){
    const element=input.current, layer=mirror.current;
    if(!element||!layer)return;
    layer.scrollTop=element.scrollTop;
  }
  useLayoutEffect(()=>{
    const field=input.current;
    if(!field)return;
    if(document.activeElement===field){
      if(caret.current!==null){
        const pos=shownAt(caret.current);field.setSelectionRange(pos,pos);
      } else if(selection.current?.text===text && links.length){
        field.setSelectionRange(shownAt(selection.current.start),shownAt(selection.current.end));
      }
      remember();
    }
    caret.current=null;
    if(!links.length||!mirror.current)return;
    const layer=mirror.current;
    function layout(){
      if(!field)return;
      const style=getComputedStyle(field);
      Object.assign(layer.style,{font:style.font,lineHeight:style.lineHeight,letterSpacing:style.letterSpacing,
        padding:style.padding,width:field.clientWidth+'px',height:field.clientHeight+'px'});
      sync();
    }
    const observer=new ResizeObserver(layout);observer.observe(field);layout();
    return ()=>observer.disconnect();
  },[view]);
  function replace(start:number,end:number,value:string) {
    caret.current=start+value.length;
    setText(text.slice(0,start)+value+text.slice(end));
  }
  function change(event:ChangeEvent<HTMLTextAreaElement>) {
    const field=event.currentTarget, next=field.value, end=field.selectionStart;
    if(!links.length){
      if(next.includes('cowork://chats/'))caret.current=end;
      setText(next);return end;
    }
    let start=0;
    while(start<end && view.display[start]===next[start])start++;
    let suffix=0;
    while(suffix<next.length-end && suffix<view.display.length-start &&
      view.display[view.display.length-1-suffix]===next[next.length-1-suffix])suffix++;
    const a=rawAt(start),b=rawAt(view.display.length-suffix,true);
    const inserted=next.slice(start,next.length-suffix);
    replace(a,b,inserted);
    return a+end-start;
  }
  function clipboard(event:ClipboardEvent<HTMLTextAreaElement>){
    if(!links.length)return;
    const field=event.currentTarget;
    if(field.selectionStart===field.selectionEnd)return;
    const start=rawAt(field.selectionStart),end=rawAt(field.selectionEnd,true);
    event.preventDefault();event.clipboardData.setData('text/plain',text.slice(start,end));
    if(event.type==='cut')replace(start,end,'');
  }
  let pos=0;
  const overlay=links.length>0 && <span ref={mirror} className="chat-link-overlay">
    {view.parts.map(p=>{
      const before=text.slice(pos,p.start);pos=p.end;
      return <span key={p.start}>{before}<span role="link" tabIndex={0} title={p.title?'打开'+p.title:'查看聊天链接'}
        onClick={()=>open(p.id)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();open(p.id);}}}>{p.label}</span></span>;
    })}{text.slice(pos)}{'\u200b'}
  </span>;
  const error=links.length>0 && (resolved.error || !resolved.loading && view.parts.some(p=>!p.title) && '聊天链接不可用，请检查或移除链接。');
  return {replace,change,rawAt,overlay,error,field:{value:view.display,onSelect:remember,onScroll:sync,onCopy:clipboard,onCut:clipboard}};
}

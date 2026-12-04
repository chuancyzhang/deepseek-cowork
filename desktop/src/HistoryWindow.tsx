import {useLayoutEffect, useMemo, useRef, useState, type ReactNode} from 'react';

type ObserverPair = {enter:IntersectionObserver; leave:IntersectionObserver; count:number};
const observers = new WeakMap<Element,ObserverPair>();
const pinnedRows=new Set<()=>void>();
function releasePinnedRows(){for(const check of pinnedRows)check();}
const listeners = new WeakMap<Element,(visible:boolean)=>void>();

/** Mount nearby content, then keep it for one extra screen on the way out. */
export function WindowRow({id,run,source,position,block,children,virtual=true,eager=false,estimate=150}: {
  id?:string;run?:string;source?:string;position?:number;block?:number;virtual?:boolean;children:ReactNode;eager?:boolean;estimate?:number;
}) {
  const row=useRef<HTMLDivElement>(null);
  const height=useRef(estimate);
  const [visible,setVisible]=useState(eager);
  useLayoutEffect(()=>{
    const el=row.current!, root=el.closest('.snippet-source, .message-scroll');
    if (!virtual || !root) {setVisible(true);return;}
    function retained() {
      const selection=window.getSelection();
      return el.contains(document.activeElement) || Boolean(selection && !selection.isCollapsed &&
        selection.rangeCount && selection.getRangeAt(0).intersectsNode(el)) ||
        Boolean(el.querySelector('.inline-history-editor,.interaction[data-notice-request],iframe')) ||
        Array.from(el.querySelectorAll<HTMLMediaElement>('video,audio')).some(player=>!player.paused);
    }
    function update(show:boolean) {
      if(!show && retained()) {
        if(!pinnedRows.size)document.addEventListener('selectionchange',releasePinnedRows);
        pinnedRows.add(release);
        return;
      }
      unpin();
      setVisible(show);
    }
    function unpin() {
      if(pinnedRows.delete(release) && !pinnedRows.size)document.removeEventListener('selectionchange',releasePinnedRows);
    }
    function release() {
      if(pinnedRows.has(release) && !retained()){unpin();setVisible(false);}
    }
    listeners.set(el,update);
    let pair=observers.get(root);
    if (!pair) {
      const observe=(enter:boolean,margin:string)=>new IntersectionObserver(entries=>{
        for(const entry of entries) if(entry.isIntersecting===enter) listeners.get(entry.target)?.(enter);
      },{root,rootMargin:margin});
      pair={enter:observe(true,'1200px 0px'),leave:observe(false,'2000px 0px'),count:0};
      observers.set(root,pair);
    }
    pair.count++;pair.enter.observe(el);pair.leave.observe(el);
    el.addEventListener('focusout',release);
    el.addEventListener('pause',release,true);
    return ()=>{el.removeEventListener('focusout',release);el.removeEventListener('pause',release,true);unpin();
      listeners.delete(el);pair.enter.unobserve(el);pair.leave.unobserve(el);
      if(!--pair.count){pair.enter.disconnect();pair.leave.disconnect();observers.delete(root);}};
  },[virtual]);
  useLayoutEffect(()=>{
    if(!virtual || !visible || !row.current)return;
    const el=row.current;
    const measure=()=>{const h=el.getBoundingClientRect().height;if(h)height.current=h;};
    measure();const observer=new ResizeObserver(measure);observer.observe(el);
    return ()=>observer.disconnect();
  },[visible,virtual]);
  return <div ref={row} className="window-row" data-window-id={id} data-window-run={run} data-ledger-id={source} data-position={position} data-text-block={block}
    style={virtual && !visible?{height:height.current}:undefined}>{visible || !virtual?children:null}</div>;
}

/** Keep native text selection and code whitespace. Split long sources on actual line boundaries. */
export function LongText({text}:{text:string}) {
  const chunks=useMemo(()=>{
    if(text.length<8192)return [];
    const pieces:{text:string;lines:number;offset:number}[]=[];
    let start=0,lines=0;
    for(let i=0;i<text.length;i++) if(text[i]==='\n') {
      lines++;
      if(lines>=64 || i-start>=4096) {
        pieces.push({offset:start,text:text.slice(start,i+1),lines});start=i+1;lines=0;
      }
    }
    if(start<text.length)pieces.push({offset:start,text:text.slice(start),lines:lines+1});
    return pieces;
  },[text]);
  return chunks.length<2 ? <>{text}</> : <>{chunks.map((part,index)=>
    <WindowRow key={part.offset} block={part.offset} estimate={part.lines*20} eager={index===0}>
      {part.text}
    </WindowRow>)}</>;
}

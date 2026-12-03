import { useEffect, useId, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { searchSettings, type SettingTarget } from './settingsCatalog';

export default function SettingsSearch({navigate}:{navigate:(target:SettingTarget)=>Promise<boolean>}) {
  const [query,setQuery]=useState(''), [open,setOpen]=useState(false), [active,setActive]=useState(0);
  const input=useRef<HTMLInputElement>(null), origin=useRef<HTMLElement|null>(null);
  const results=searchSettings(query), id=useId(), expanded=open && Boolean(query.trim());
  useEffect(()=>{
    function shortcut(event:KeyboardEvent) {
      const el=document.activeElement;
      if(event.key!=='/' || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
          el?.closest('input,textarea,select,[contenteditable=true],[role=dialog],dialog') || document.querySelector('dialog[open],[aria-modal=true]')) return;
      event.preventDefault();input.current?.focus();
    }
    document.addEventListener('keydown',shortcut);
    return ()=>document.removeEventListener('keydown',shortcut);
  },[]);
  useEffect(()=>{
    if(expanded) document.getElementById(id+'-'+active)?.scrollIntoView({block:'nearest'});
  },[id,active,expanded]);
  async function choose(index:number) {
    const item=results[index];
    if(!item) return;
    const restore = origin.current;
    setOpen(false);
    if(await navigate(item)) setQuery('');
    else requestAnimationFrame(() => {
      if (restore?.isConnected && input.current?.value===query) restore.focus({preventScroll:true});
    });
  }
  return <div className="settings-toolstrip"><div className="settings-search" onBlur={e=>{
    if(!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
  }}>
    <Search size={16}/><input ref={input} role="combobox" aria-label="搜索设置项" aria-controls={id} aria-expanded={expanded}
      aria-autocomplete="list" aria-activedescendant={expanded && results.length?id+'-'+active:undefined}
      placeholder="搜索设置项" value={query} onFocus={e=>{if(e.relatedTarget instanceof HTMLElement) origin.current=e.relatedTarget;setOpen(true);}}
      onClick={()=>setOpen(true)} onChange={e=>{setQuery(e.target.value);setActive(0);setOpen(true);}} onKeyDown={e=>{
        if(e.nativeEvent.isComposing) return;
        if(e.key==='Escape'){e.preventDefault();setOpen(false);origin.current?.focus();return;}
        if(!expanded)return;
        if(e.key==='Enter'){e.preventDefault();void choose(active);}
        if(results.length && (e.key==='ArrowDown'||e.key==='ArrowUp')){
          e.preventDefault();setActive(i=>(i+(e.key==='ArrowDown'?1:-1)+results.length)%results.length);
        }
      }}/>
    {query?<button aria-label="清除搜索" onClick={()=>{setQuery('');input.current?.focus();}}><X size={14}/></button>:<kbd>/</kbd>}
    {expanded && <div className="settings-results" id={id} role="listbox" aria-label="匹配的设置">
      {results.map((r,i)=><button key={i} id={id+'-'+i} role="option" aria-selected={active===i} tabIndex={-1}
        onMouseDown={e=>e.preventDefault()} onClick={()=>void choose(i)}><span>{r.label}</span><small>{r.path}</small></button>)}
      {!results.length && <p role="status">没有匹配的设置</p>}
    </div>}
  </div></div>;
}

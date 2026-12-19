import {useEffect, useRef, useState, type ReactNode} from 'react';
import {BookOpen, ChevronDown, ChevronRight, RefreshCw} from 'lucide-react';
import {operation} from '../managementApi';
import {appendLibraryRows, libraryItemId} from './libraryCatalog';
import {fileTitle, FolderMark} from './LibraryCovers';

type Props = {
  source:string; collection:any; parents:any[]; folders:any[]; roots:any[];
  disabled:boolean; renderFolder:(row:any)=>ReactNode; navigate:(trail:any[])=>void;
};

export function folderId(source:string, item:any) {
  return source==='weknora' ? String(item.folder_path ?? item.path ?? libraryItemId(item)) : libraryItemId(item);
}

// WeKnora already returns the whole tree. Local branches read only their immediate
// folders, and only when expanded outside the directory open on the shelf.
function Branch({tree,trail,direct=false}: {tree:Props;trail:any[];direct?:boolean}) {
  const {source,collection,parents,folders,roots,disabled,renderFolder,navigate}=tree;
  const root=!trail.length, item=trail.at(-1) || collection;
  const id=root?'':folderId(source,item);
  const onPath=root||parents.some(parent=>folderId(source,parent)===id);
  const current=onPath&&trail.length===parents.length;
  const [open,setOpen]=useState(onPath);
  const [page,setPage]=useState(1);
  const [local,setLocal]=useState<{rows:any[];more:boolean}>();
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const [retry,setRetry]=useState(0);
  const row=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(onPath)setOpen(true);
    if(current)setPage(1);
  },[onPath,current]);
  useEffect(()=>{
    if(current)row.current?.scrollIntoView({block:'nearest',inline:'nearest'});
  },[current]);
  useEffect(()=>{
    if(source!=='local'||!open||current)return;
    const request=new AbortController();
    setError('');setLoading(true);
    void operation('library.children',{source,collection:collection.id,parent:id,page,folders_only:true},undefined,request.signal)
      .then(result=>{
        if(request.signal.aborted)return;
        if(result.unavailable?.length)throw Error('目录不可用，请检查访问权限。');
        setLocal(previous=>({rows:appendLibraryRows(page>1?previous?.rows||[]:[],result.items),more:result.has_more}));
      })
      .catch(e=>{if(!request.signal.aborted)setError(e.message)})
      .finally(()=>{if(!request.signal.aborted)setLoading(false)});
    return ()=>request.abort();
  },[source,collection.id,id,open,current,page,retry]);

  const children:any[] = current ? folders : source==='local' ? local?.rows||[] : root ? roots : item.children||[];
  const next=onPath?parents[trail.length]:undefined;
  // Keep the active path traversable even when restored via Recent or a later page.
  const rows=next&&!children.some(child=>folderId(source,child)===folderId(source,next))?[next,...children]:children;
  const expandable=rows.length>0||(!current&&source==='local'&&(!local||local.more||!!error));
  const name=fileTitle(item);
  return <div className="lib-branch">
    <div ref={row} className="lib-branch-row" data-current={current||undefined} style={{paddingInlineStart:Math.min(trail.length,6)*12}}>
      {expandable?<button type="button" className="icon-button lib-branch-toggle" aria-expanded={open} disabled={disabled}
        title={(open?'收起':'展开')+name} aria-label={(open?'收起':'展开')+name}
        onClick={()=>setOpen(value=>!value)}>{open?<ChevronDown size={14}/>:<ChevronRight size={14}/>}</button>
        :<span className="lib-branch-gap"/>}
      {direct?renderFolder(item):<button className="lib-branch-link" type="button" disabled={disabled}
        aria-current={current?'location':undefined} onClick={()=>navigate(trail)} title={name}>
        {root&&source==='weknora'?<BookOpen size={16}/>:<FolderMark name={name}/>}<span>{name}</span></button>}
    </div>
    {open&&<>
      {rows.map(child=>{
        const path=folderId(source,child);
        if(!path||trail.some(entry=>folderId(source,entry)===path))return null;
        const folder=source==='weknora'&&!current?{...child,is_folder:true,folder_path:path,item_id:path}:child;
        return <Branch key={path} tree={tree} trail={[...trail,folder]} direct={current}/>;
      })}
      {!current&&source==='local'&&(error?<button className="lib-branch-status" onClick={()=>setRetry(v=>v+1)}>
        <RefreshCw size={13}/>{error} 重试</button>:loading?<span role="status" className="lib-branch-status">正在读取…</span>
        :local?.more&&<button className="lib-branch-status" onClick={()=>setPage(v=>v+1)}>加载更多文件夹</button>)}
    </>}
  </div>;
}

export default function LibraryFolders(props:Props) {
  return <nav className="lib-folder-tree" aria-label="文件夹目录">
    <Branch tree={props} trail={[]}/>
  </nav>;
}

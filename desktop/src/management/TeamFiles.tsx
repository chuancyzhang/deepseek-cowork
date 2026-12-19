import {useEffect,useRef,useState} from 'react';
import {ArchiveRestore,ArrowLeft,Check,ChevronRight,Download,Ellipsis,Folder,FolderInput,FolderPlus,MessageSquare,Pencil,Search,Trash2,Upload,X} from 'lucide-react';
import {createPortal} from 'react-dom';
import {useWorkbench} from '../host/Host';
import {operation,rpc} from '../managementApi';
import {ErrorState,JobProgress} from '../Management';
import Dialog from '../Dialog';
import {editable,manager,SharedIcon,teamParams,useTeamActions,type Team} from '../teamProjects';
import type {TeamFile} from '../types';
import {FileMark} from './LibraryCovers';
import {TeamPager,useTeamPage} from './TeamPage';
import TeamPreview,{downloadTeamFile} from './TeamPreview';
import TeamEditor,{type Detail} from './TeamEditor';

export function fileRef(team:Team,item:any,rev=item.revisions[0]):TeamFile{
  return {...teamParams(team),asset_id:item.id,revision_id:rev.id,version:rev.number,name:item.name};
}

export function FilePicker({team,close,pick}:{team:Team;close:()=>void;pick:(file:TeamFile)=>void}){
  const [query,search]=useState(''),[busy,wait]=useState(false),[error,fail]=useState('');
  const page=useTeamPage<any>(team.id,'assets',team.event_version,{search:query});
  return <Dialog className="team-dialog" title="选择项目资料" onClose={close}>
    <input autoFocus placeholder="搜索资料" value={query} onChange={e=>search(e.target.value)}/>
    {(error||page.failure)&&<ErrorState message={error||page.failure||''}/>}
    {page.items.map(item=><button className="team-item" key={item.id} disabled={busy} onClick={()=>{
      wait(true);fail('');
      void operation('team.object',{...teamParams(team),kind:'asset',id:item.id}).then(v=>{
        if(v.state!=='active')throw Error('资料已删除，请重新选择。');
        pick(fileRef(team,v));
      }).catch(e=>fail(e.message)).finally(()=>wait(false));
    }}><FileMark item={item}/><span className="grow">{item.name}</span></button>)}
    {page.loading?<p role="status">正在读取…</p>:!page.items.length&&!page.failure&&<p>没有找到资料</p>}
    <TeamPager page={page} disabled={busy} onChange={()=>{}}/>
  </Dialog>;
}

function ShareToThread({team,file,close}:{team:Team;file:TeamFile;close:()=>void}){
  const {host}=useWorkbench(),{select}=useTeamActions();
  const page=useTeamPage<any>(team.id,'threads',team.event_version);
  const [create,creating]=useState(false);
  function target(thread:any){
    const scope='team:thread:'+team.key+':'+thread.id+':draft';
    host.set<any>(scope,(old:any)=>({...old,body:old?.body||'',operation:crypto.randomUUID(),
      files:[...(old?.files||[]).filter((f:TeamFile)=>f.revision_id!==file.revision_id),file]}));
    close();select({id:team.id,section:'threads',thread});
  }
  if(create)return <TeamEditor item={{kind:'thread'}} team={team} close={()=>creating(false)} saved={target}/>;
  return <Dialog className="team-dialog" title="选择共享对话" onClose={close}>
    <p className="muted">加入草稿，确认后再发送。</p>
    {page.failure&&<ErrorState message={page.failure} retry={page.refresh}/>}
    {page.items.map(t=><button key={t.id} className="team-item" onClick={()=>target(t)}><SharedIcon/>{t.title}</button>)}
    <TeamPager page={page} disabled={false} onChange={()=>{}}/>
    <button className="secondary" onClick={()=>creating(true)}>新建共享对话</button>
  </Dialog>;
}

type FileRow={id:string;name:string;revision:number;latest:number;folder_id:string;author_name:string;updated_at:number;state:string};
type FolderRow={id:string;name:string;parent_id:string};
type Operation='move'|'restore'|'purge'|'withdraw';
const labels={move:'移动',restore:'恢复',purge:'彻底删除',withdraw:'删除'};

export default function TeamFiles({team}:{team:Detail}){
  const c=useWorkbench(),{refresh,version,destination,select,start}=useTeamActions();
  const [query,search]=useState(''),[trash,recycle]=useState(false),[folder,navigate]=useState('');
  const [folders,fill]=useState<FolderRow[]>([]),[folderError,folderFail]=useState('');
  const [creating,create]=useState(false),[folderName,name]=useState('');
  const [move,moving]=useState<FileRow[]>(),[target,to]=useState('');
  const [editor,edit]=useState<FileRow>(),[sharing,share]=useState<TeamFile>();
  const [detail,inspect]=useState<any>(),[file,setFile]=useState<TeamFile|undefined>(destination.file);
  const [menu,popup]=useState<{item:FileRow;x:number;y:number}>();
  const [selection,check]=useState<FileRow[]>([]),[job,progress]=useState<any>();
  const [error,fail]=useState(''),[busy,wait]=useState(false),[notice,say]=useState('');
  const lock=useRef(false),operations=useRef(new Map<string,string>()),panel=useRef<HTMLDivElement>(null);
  const canWrite=editable(team),admin=manager(team),params=teamParams(team);
  const page=useTeamPage<FileRow>(team.id,'assets',team.event_version+version,{state:trash?'withdrawn':'active',
    ...(trash||query?{}:{folder_id:folder}),search:query});
  useEffect(()=>{
    const ctrl=new AbortController();folderFail('');
    void (async()=>{
      const items:FolderRow[]=[];
      let result;
      do{
        result=await operation('team.collection',{...params,collection:'folders',filters:{limit:100,offset:items.length}},undefined,ctrl.signal);
        items.push(...result.items);
      }while(result.has_more&&result.items.length);
      if(!ctrl.signal.aborted)fill(items);
    })().catch(e=>{if(!ctrl.signal.aborted)folderFail(e.message);});
    return ()=>ctrl.abort();
  },[team.key,version,team.event_version]);
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>say(''),6000);return ()=>clearTimeout(timer);
  },[notice]);
  useEffect(()=>{
    if(!menu)return;
    const dismiss=(e:Event)=>{if(!panel.current?.contains(e.target as Node))popup(undefined);};
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape')popup(undefined);};
    document.addEventListener('pointerdown',dismiss,true);document.addEventListener('keydown',key);
    panel.current?.querySelector('button')?.focus();
    return ()=>{document.removeEventListener('pointerdown',dismiss,true);document.removeEventListener('keydown',key);};
  },[menu]);
  const heading=(id:string)=>{
    const list:string[]=[],seen=new Set<string>();
    while(id&&!seen.has(id)){seen.add(id);const row=folders.find(f=>f.id===id);if(!row)break;list.unshift(row.name);id=row.parent_id;}
    return ['全部资料',...list].join(' / ');
  };
  const message=(err:unknown)=>(err as Error).message;
  async function act(fn:()=>Promise<void>){
    if(lock.current)return;
    lock.current=true;wait(true);fail('');say('');popup(undefined);
    try{await fn();}catch(e){fail(message(e));}finally{lock.current=false;wait(false);progress(null);}
  }
  async function write(action:string,payload:object){
    const key=JSON.stringify([action,payload]);
    if(!operations.current.has(key))operations.current.set(key,crypto.randomUUID());
    const result=await operation('team.execute',{...params,action,payload,operation_id:operations.current.get(key)},progress);
    operations.current.delete(key);
    return result;
  }
  function close(){
    inspect(undefined);setFile(undefined);
    if(destination.file)select({...destination,file:undefined});
  }
  function changed(text:string){
    close();check([]);moving(undefined);edit(undefined);say(text);refresh();page.refresh();
  }
  function browse(id:string){
    close();check([]);navigate(id);search('');fail('');create(false);page.refresh();
  }
  async function open(row:FileRow,action='open'){
    const obj=await operation('team.object',{...params,kind:'asset',id:row.id},progress);
    if(obj.state!=='active')throw Error('资料已删除，请刷新列表。');
    const ref=file?.asset_id===row.id?file:fileRef(team,obj);
    if(action==='chat')return start(team,'',ref);
    if(action==='download')return downloadTeamFile(ref);
    if(action==='share'){share(ref);return;}
    if(action==='edit'){edit(obj);return;}
    create(false);check([]);inspect(obj);setFile(ref);
  }
  useEffect(()=>{
    if(!file||detail?.id===file.asset_id)return;
    const controller=new AbortController();
    void operation('team.object',{...params,kind:'asset',id:file.asset_id},undefined,controller.signal)
      .then(obj=>{if(!controller.signal.aborted&&obj.state==='active')inspect(obj);})
      .catch(e=>{if(!controller.signal.aborted)fail(e.message);});
    return ()=>controller.abort();
  },[file?.asset_id,detail?.id]);
  async function upload(row?:FileRow){
    const path=await rpc('dialog.choose',{kind:'file'});
    if(!path)return;
    if(row&&row.name.split('.').pop()?.toLowerCase()!==path.split('.').pop()?.toLowerCase())throw Error('新版文件请保持原格式，其他格式可作为新资料上传。');
    const upload_id=await operation('team.upload',{...params,path,operation_id:crypto.randomUUID()},progress);
    await write('asset.publish',{upload_id,...(row?{asset_id:row.id,revision:row.revision}:{folder_id:folder})});
    changed(row?'已上传新版本':'资料已上传');
  }
  async function batch(rows:FileRow[],op:Operation){
    if(op==='withdraw'||op==='purge'){
      const refs=new Set<string>();
      for(const row of rows){
        const obj=await operation('team.object',{...params,kind:'asset',id:row.id});
        for(const ref of obj.references||[])refs.add(ref.title);
      }
      const title=rows.length===1?'「'+rows[0].name+'」':rows.length+' 份资料';
      const note=op==='purge'?'所有版本将永久删除，无法恢复。':'所有版本将移至团队回收站，成员和 AI 将无法再读取原件。历史消息保留。';
      if(await c.confirm(labels[op]+title+'？',note+(refs.size?'\n被以下计划或成果引用：'+[...refs].join('、'):''),['取消',labels[op]])!==1)return;
    }
    await write('asset.batch',{operation:op,items:rows.map(({id,revision})=>({id,revision})),...(op==='move'?{folder_id:target}:{})});
    changed('已'+labels[op]+' '+rows.length+' 份资料');
  }
  const chooseMove=(rows:FileRow[])=>{popup(undefined);moving(rows);to(rows[0].folder_id);fail('');};
  const buttons=(rows:FileRow[])=>trash?<><button className="secondary" onClick={()=>void act(()=>batch(rows,'restore'))}><ArchiveRestore size={15}/>恢复</button>
    {admin&&<button className="error-text" onClick={()=>void act(()=>batch(rows,'purge'))}>彻底删除</button>}</>:
    <><button className="secondary" onClick={()=>chooseMove(rows)}><FolderInput size={15}/>移动</button>
      <button className="error-text" onClick={()=>void act(()=>batch(rows,'withdraw'))}><Trash2 size={15}/>删除</button></>;
  const toggle=(item:FileRow)=>{close();check(old=>old.some(r=>r.id===item.id)?old.filter(r=>r.id!==item.id):[...old,item]);};
  const children=trash||query?[]:folders.filter(v=>v.parent_id===folder);
  const tools=(row:FileRow)=><>
    <button onClick={()=>void act(()=>open(row,'chat'))}><MessageSquare size={15}/>在个人对话中使用</button>
    {canWrite&&<button onClick={()=>void act(()=>open(row,'share'))}><SharedIcon size={15}/>分享到共享对话</button>}
    <button onClick={()=>void act(()=>open(row,'download'))}><Download size={15}/>下载</button>
    <button onClick={()=>void act(()=>open(row))}><ArchiveRestore size={15}/>预览与版本历史</button>
    {canWrite&&<><button onClick={()=>void act(()=>open(row,'edit'))}><Pencil size={15}/>重命名与说明</button>
      <button onClick={()=>void act(()=>upload(row))}><Upload size={15}/>上传新版本</button>{buttons([row])}</>}
  </>;
  const more=(item:FileRow,x:number,y:number)=>popup({item,x:Math.max(8,Math.min(x,window.innerWidth-220)),y:Math.max(8,Math.min(y,window.innerHeight-340))});
  const moreButton=(item:FileRow)=><button className="icon-button" title="更多操作" aria-label={item.name+' 操作'} disabled={busy}
    onClick={e=>{const r=e.currentTarget.getBoundingClientRect();more(item,r.right-206,r.bottom);}}><Ellipsis size={17}/></button>;
  return <div className="team-files">
    {file&&<div className="team-reading-nav">
      <button className="text-link" onClick={close}><ArrowLeft size={15}/>返回资料</button>
      <strong className="grow">{team.name}</strong>
      <select aria-label="切换资料" disabled={busy} value={file.asset_id} onChange={e=>{
        const next=page.items.find(row=>row.id===e.target.value);if(next)void act(()=>open(next));
      }}>
        {!page.items.some(r=>r.id===file.asset_id)&&<option value={file.asset_id}>{file.name}</option>}
        {page.items.map(row=><option value={row.id} key={row.id}>{row.name}</option>)}
      </select>
    </div>}
    <div className="team-tools">
      {selection.length?<><label><input type="checkbox" checked={selection.length===page.items.length} onChange={e=>check(e.target.checked?page.items:[])}/> 已选 {selection.length} 项</label>
        <div className="button-row">{buttons(selection)}<button className="secondary" onClick={()=>check([])}>取消</button></div></>:
        <><label className="team-find"><Search size={15}/><input type="search" placeholder={trash?'搜索回收站':'搜索项目资料'} value={query} onChange={e=>{search(e.target.value);close();}}/></label>
        {canWrite&&<div className="button-row">
          {trash?<button className="secondary" onClick={()=>{recycle(false);browse('');}}><ArrowLeft size={15}/>返回资料</button>:<>
            <button className="icon-button" title="回收站" onClick={()=>{recycle(true);browse('');}}><Trash2 size={16}/></button>
            <button className="icon-button" title="新建文件夹" onClick={()=>{create(true);name('');}}><FolderPlus size={16}/></button>
            <button className="primary" disabled={busy} onClick={()=>void act(()=>upload())}><Upload size={15}/>上传资料</button></>}
        </div>}</>}
    </div>
    {creating&&<form className="button-row" onSubmit={e=>{e.preventDefault();void act(async()=>{
      await write('folder.create',{parent_id:folder,name:folderName});create(false);search('');changed('已创建文件夹');
    });}}><input required maxLength={200} autoFocus placeholder="文件夹名称" value={folderName} onChange={e=>name(e.target.value)}/>
      <button className="secondary" disabled={busy}>创建</button><button type="button" onClick={()=>create(false)}>取消</button></form>}
    {folderError&&<ErrorState message={folderError} retry={refresh}/>}
    {error&&!move&&<ErrorState message={error}/>}<JobProgress job={job}/>
    {notice&&<p role="status">{notice}</p>}
    <div className={'team-file-layout'+(file?' reading':'')}>
      <div className="team-file-list">
        {trash?<h3>回收站</h3>:folder&&!query&&<button className="text-link" onClick={()=>browse(folders.find(f=>f.id===folder)?.parent_id||'')}><ArrowLeft size={15}/>{heading(folder)}</button>}
        {children.map(child=><button className="team-item" key={child.id} onClick={()=>browse(child.id)}><Folder size={17}/><span className="grow">{child.name}</span><ChevronRight size={15}/></button>)}
        {page.failure?<ErrorState message={page.failure} retry={page.refresh}/>:page.loading?<p role="status">正在读取…</p>:!children.length&&!page.items.length?<p className="muted">{query?'没有匹配的资料':trash?'回收站为空':'暂无资料'}</p>:null}
        {page.items.map(row=><div key={row.id} className="team-file-row" aria-current={row.id===file?.asset_id?'page':undefined}
          onContextMenu={e=>{if(!trash){e.preventDefault();more(row,e.clientX,e.clientY);}}}>
          {canWrite&&<input type="checkbox" aria-label={'选择 '+row.name} checked={selection.some(v=>v.id===row.id)} onChange={()=>toggle(row)}/>}
          <button className="team-item" disabled={busy} onClick={()=>trash||selection.length?toggle(row):void act(()=>open(row))}>
            <FileMark item={row}/><span className="grow" title={row.name}>{row.name}<small>{row.author_name} · 第 {row.latest} 版{query?' · '+heading(row.folder_id):''}</small></span>
            {!file&&<small>{new Date(row.updated_at*1000).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})}</small>}
          </button>
          {trash?buttons([row]):moreButton(row)}
        </div>)}
        <TeamPager page={page} disabled={busy} onChange={()=>check([])}/>
      </div>
      {file&&<div className="team-reader">
        <div className="team-reader-head"><FileMark item={file}/><strong className="grow" title={file.name}>{file.name}</strong>
          {detail&&<><select title="版本历史" aria-label="版本历史" value={file.revision_id} onChange={e=>setFile(fileRef(team,detail,detail.revisions.find((r:any)=>r.id===e.target.value)))}>
            {detail.revisions.map((v:any)=><option key={v.id} value={v.id}>第 {v.number} 版 · {v.author_name}</option>)}</select>
          <button className="icon-button" title="下载当前版本" onClick={()=>void act(()=>downloadTeamFile(file))}><Download size={15}/></button>{moreButton(detail)}</>}
          <button className="icon-button" title="关闭预览" onClick={close}><X size={16}/></button>
        </div>
        {detail?.description&&<details><summary>资料说明</summary><p>{detail.description}</p></details>}
        <TeamPreview key={file.revision_id} file={file}/>
        <div className="button-row"><button className="primary" disabled={busy} onClick={()=>void act(()=>start(team,'',file))}><MessageSquare size={15}/>在个人对话中使用</button>
          {canWrite&&<button className="secondary" onClick={()=>share(file)}><SharedIcon size={15}/>分享到共享对话</button>}</div>
      </div>}
    </div>
    {menu&&createPortal(<div ref={panel} className="team-file-menu" style={{left:menu.x,top:menu.y}}
      onBlur={e=>{if(e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget as Node))popup(undefined);}}>{tools(menu.item)}</div>,document.body)}
    {editor&&<TeamEditor item={{kind:'asset',value:editor}} team={team} saved={()=>changed('资料已更新')} close={()=>edit(undefined)}/>}
    {sharing&&<ShareToThread team={team} file={sharing} close={()=>share(undefined)}/>}
    {move&&<Dialog title={'移动 '+move.length+' 份资料'} className="team-dialog" onClose={()=>moving(undefined)}>
      <select aria-label="目标文件夹" value={target} onChange={e=>to(e.target.value)}><option value="">全部资料</option>
        {folders.map(v=><option key={v.id} value={v.id}>{heading(v.id)}</option>)}</select>
      {error&&<ErrorState message={error}/>}
      <div className="button-row"><button className="secondary" onClick={()=>moving(undefined)}>取消</button>
        <button disabled={busy} className="primary" onClick={()=>void act(()=>batch(move,'move'))}><Check size={14}/>移动到这里</button></div></Dialog>}
  </div>;
}

import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowUpRight,Blocks,BookOpen,Check,ChevronRight,ClipboardList,Download,FileText,Folder,MessageSquare,Pencil,Plus,Plug,RefreshCw,Settings2,Upload,UserPlus,Users,X} from 'lucide-react';
import {ErrorState,JobProgress,PageHead} from '../Management';
import {operation,rpc} from '../managementApi';
import {useWorkbench} from '../host/Host';
import {useEnterpriseAccount} from '../host/EnterpriseAccount';
import {editable,manager,roleName,SharedIcon,teamParams,useTeamActions} from '../teamProjects';
import TeamEditor,{sourceKey,sources,titles,type Detail,type EditorItem} from './TeamEditor';
import TeamThread from './TeamThread';
import TeamMethods from './TeamMethods';
import {TeamPager,useTeamPage} from './TeamPage';
import Dialog from '../Dialog';

const tabs=[['overview','概览'],['threads','共享对话'],['assets','资料与成果'],['skill','共享能力']];
const projectTabs={assets:'资料',shares:'成果',skill:'Skill',mcp:'MCP',methods:'做法',plans:'计划',threads:'共享对话',activity:'动态'};
type Section=keyof typeof projectTabs;
const itemKind={plans:'plan',assets:'asset',shares:'result',skill:'skill',mcp:'mcp',threads:'thread'} as const;
const icons={plans:ClipboardList,assets:Folder,shares:FileText,skill:Blocks,mcp:Plug,threads:SharedIcon,activity:RefreshCw};
const shortDate=(seconds:number)=>seconds?new Date(seconds*1000).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'}):'';
const message=(e:unknown)=>(e as Error).message;
const planState=(state:string)=>state==='completed'?'已完成':state==='in_progress'?'进行中':'待办';

function useActions(){
  const [failure,fail]=useState(''),[busy,wait]=useState(false),[job,progress]=useState<any>();
  const operations=useRef(new Map<string,string>()),lock=useRef(false),live=useRef(true);
  useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
  async function act(fn:()=>Promise<void>){
    if(lock.current)return;
    lock.current=true;wait(true);fail('');
    try{await fn();}catch(e){if(live.current)fail(message(e));}
    finally{lock.current=false;if(live.current){wait(false);progress(null);}}
  }
  async function write(target:{space_id:string;project_key?:string},action:string,payload:any){
    const key=JSON.stringify([target,action,payload]);
    if(!operations.current.has(key))operations.current.set(key,crypto.randomUUID());
    const result=await operation('team.execute',{...target,action,payload,operation_id:operations.current.get(key)},progress);
    operations.current.delete(key);
    return result;
  }
  return {act,write,busy,live,progress,failure,feedback:<><JobProgress job={job}/>{failure&&<ErrorState message={failure}/>}</>};
}

export default function TeamProjects(){
  const {destination,account}=useTeamActions();
  return <div className="team-page" key={account+':'+destination.id}>
    {destination.id?<Project id={destination.id}/>:<Directory/>}
  </div>;
}

function Directory(){
  const {directory,refresh,destination,select,version}=useTeamActions();
  useEffect(()=>{refresh();},[]);
  const [invitations,invite]=useState<any[]>([]),[error,fail]=useState('');
  const {act,write,live,busy,feedback}=useActions();
  useEffect(()=>{
    let active=true;
    void operation('team.list',{inbox:true}).then(page=>{
      if(active){invite(page.items.filter((row:any)=>row.state==='pending'));fail('');}
    }).catch(e=>{if(active)fail(e.message);});
    return ()=>{active=false;};
  },[version]);
  const join=destination.mode==='join';
  return <>
    <PageHead title={join?'加入团队项目':'团队项目'} back={join?()=>select({}):undefined}>
      <button title="刷新项目" className="icon-button" onClick={refresh}><RefreshCw size={15}/></button>
      {!join&&<button className="primary" onClick={()=>select({mode:'create'})}><Plus size={16}/>新建团队项目</button>}
    </PageHead>
    {(directory.failure||error)&&<ErrorState message={directory.failure||error} retry={refresh}/>}
    {feedback}
    {(!!invitations.length||join)&&<article className="team-card"><h3>待处理邀请</h3>
      {!invitations.length&&<p className="muted">暂无邀请。项目管理者邀请你后，会显示在这里。</p>}
      {invitations.map(item=><div key={item.id} className="team-item"><Users className="team-symbol" size={18}/>
        <span className="grow">{item.space_name}<small>{item.sender_name} 邀请你加入 · {roleName(item.role)}</small></span>
        {['decline','accept'].map(response=><button className={response==='accept'?'primary':'secondary'} key={response} disabled={busy}
          onClick={()=>void act(async()=>{
            await write({space_id:item.space_id},'invite.respond',{id:item.id,revision:item.revision,response});
            refresh();if(live.current&&response==='accept')select({id:item.space_id});
          })}>{response==='accept'?'加入':'拒绝'}</button>)}
      </div>)}</article>}
    {!join&&<div className="team-grid">{directory.items.map(team=>
      <button className="library-collection" key={team.id} onClick={()=>select({id:team.id})}><Users size={23} className="team-symbol"/>
        <span><strong>{team.name}</strong><small>{team.description||roleName(team.role)}</small></span><ChevronRight size={16}/></button>)}
      {!directory.items.length&&!directory.failure&&<p className="muted">从新建团队项目开始，或接受同事的邀请。</p>}
    </div>}
    {destination.mode==='create'&&<TeamEditor item={{kind:'project'}} close={()=>select({})} saved={r=>{refresh();select({id:r.id});}}/>}
  </>;
}

function Project({id}:{id:string}){
  const {directory,version,destination,select,refresh}=useTeamActions();
  const entry=directory.items.find(s=>s.id===id);
  const [team,detail]=useState<Detail>(),[error,fail]=useState('');
  useEffect(()=>{
    const ctrl=new AbortController();
    void operation('team.detail',{space_id:id},undefined,ctrl.signal).then(row=>{
      if(!ctrl.signal.aborted){
        detail({...row,key:row.key||entry?.key,members:(row.members||[]).filter((m:any)=>m.active&&m.enabled)});
        fail('');
      }
    }).catch(e=>{if(!ctrl.signal.aborted){fail(e.message);detail(undefined);}});
    return ()=>ctrl.abort();
  },[id,version,entry?.event_version,entry?.key,directory.failure]);
  if(!team)return <><button className="text-link" onClick={()=>select({})}><ArrowLeft size={14}/>团队项目</button>
    {error?<ErrorState message={error} retry={refresh}/>:<p role="status">正在读取项目…</p>}</>;
  if(destination.thread)return <TeamThread team={team} key={destination.thread.id} thread={destination.thread}
    back={()=>select({id,section:'threads'})}/>;
  return <ProjectHome team={team}/>;
}

function ProjectHome({team}:{team:Detail}){
  const c=useWorkbench();
  const {destination,select,start,refresh}=useTeamActions();
  const {act,write,live,busy,feedback,progress}=useActions();
  const [editor,edit]=useState<EditorItem>(),[object,inspect]=useState<any>(),[notice,notify]=useState('');
  const section=destination.section||'overview';
  const assets=['assets','shares'].includes(section),ability=['skill','mcp','methods'].includes(section);
  const active=ability?'skill':assets?'assets':section==='plans'||section==='activity'?'overview':section;
  const id=team.id,canWrite=editable(team),admin=manager(team);
  const go=(section:string)=>{inspect(null);notify('');select({id,section});};
  function show(group:Section,item:any){
    if(group==='threads'){
      c.host.set<Record<string,boolean>>('sidebar:expanded',old=>({...old,['project:'+team.key]:true}));
      select({id,section:group,thread:item});return;
    }
    if(group==='activity'||group==='methods')return;
    const kind=group==='plans'?'plan':group==='assets'?'asset':'share';
    void act(async()=>{
      const value=await operation('team.object',{...teamParams(team),kind,id:item.id},progress);
      if(live.current)inspect({...value,group});
    });
  }
  function changed(){refresh();inspect(null);edit(undefined);}
  async function upload(value?:any){
    const path=await rpc('dialog.choose',{kind:'file'});
    if(!path)return;
    const upload_id=await operation('team.upload',{...teamParams(team),path,operation_id:crypto.randomUUID()},progress);
    await write(teamParams(team),'asset.publish',{upload_id,...(value?{asset_id:value.id,revision:value.revision}:{})});
    notify('资料已上传');changed();
  }
  const selected=editor||(destination.mode==='thread'&&canWrite?{kind:'thread' as const}:
    destination.mode==='settings'&&admin?{kind:'project' as const,value:team}:undefined);
  const add=(key:Section)=>{
    if(!canWrite||key==='methods'||key==='activity')return null;
    const Icon=key==='assets'?Upload:Plus;
    return <button disabled={busy} className="secondary" onClick={()=>{
      if(key==='assets')void act(()=>upload());else edit({kind:itemKind[key]});
    }}><Icon size={15}/>{key==='assets'?'上传资料':'新建'+titles[itemKind[key]]}</button>;
  };
  const rows=(key:Section,compact=false)=><Rows key={key} group={key} team={team} compact={compact}
    show={item=>show(key,item)} visit={()=>go(key)} busy={busy}/>;
  return <>
    <header className="team-heading">
      <button className="icon-button" title="全部团队项目" onClick={()=>select({})}><ArrowLeft size={17}/></button>
      <Users className="team-symbol" size={24}/><h2>{team.name}</h2>
      <button className="team-people" title="成员与权限" onClick={()=>go('members')}>
        {team.members.slice(0,4).map(m=><i key={m.id} title={m.name} className="team-avatar">{m.name.slice(-1)}</i>)}<span>{team.members.length} 人</span>
      </button>
      {admin&&<button className="icon-button" title="邀请成员" onClick={()=>select({id,section:'members',mode:'invite'})}><UserPlus size={17}/></button>}
      {admin&&<button className="icon-button" title="项目设置" onClick={()=>select({id,mode:'settings',section})}><Settings2 size={17}/></button>}
      <button className="icon-button" title="刷新项目" onClick={refresh}><RefreshCw size={15}/></button>
    </header>
    <nav className="team-tabs" aria-label="项目导航">{tabs.map(([key,label])=><button key={key} aria-current={active===key?'page':undefined}
      onClick={()=>go(key)}>{label}</button>)}</nav>
    {!object&&feedback}
    {notice&&<p role="status">{notice}</p>}
    {section==='overview'?<>
      <section className="team-intro">
        <div><strong>{team.description||team.name}</strong>
        <div className="button-row"><button className="primary" disabled={busy} onClick={()=>void act(()=>start(team))}><MessageSquare size={15}/>个人对话</button>
          {canWrite&&<button className="secondary" onClick={()=>edit({kind:'thread'})}><SharedIcon size={16}/>新建共享对话</button>}
        </div></div>
        <div className="team-art" aria-hidden="true"><BookOpen size={68} strokeWidth={1.3}/></div>
      </section>
      <div className="team-grid">
        {rows('threads',true)}
        <article className="team-card"><h3><button onClick={()=>go('assets')}>资料与成果<ChevronRight size={15}/></button></h3>{rows('assets',true)}{rows('shares',true)}</article>
        {rows('plans',true)}
        <article className="team-card"><h3><button onClick={()=>go('skill')}>共享能力<ChevronRight size={15}/></button></h3>{rows('skill',true)}{rows('mcp',true)}</article>
      </div><button className="text-link" onClick={()=>go('activity')}>项目动态 <ChevronRight size={14}/></button>
    </>:section==='members'?<Members team={team}/>:<>
      <div className="team-tools">
        {ability||assets?<div className="segmented">{(ability?['skill','mcp','methods']:['assets','shares']).map(key=>
          <button key={key} className={section===key?'selected':''} onClick={()=>go(key)}>{projectTabs[key as Section]}</button>)}</div>:
          <h3>{projectTabs[section as Section]}</h3>}
        {add(section as Section)}
      </div>
      {assets&&team.library?.kb_id&&<button className="team-item linked" onClick={()=>void act(async()=>{
        const list=await sources(),kb=list.find(v=>sourceKey(v)===sourceKey(team.library));
        if(!kb)throw Error('当前 WeKnora 账号无法访问关联资料，请检查账号与知识库授权。');
        if(!live.current)return;
        c.host.set('library:source','weknora');c.host.set('library:team-target',kb);await c.goRoute('library');
      })}><BookOpen size={17}/>{team.library.name}<small>WeKnora</small><ArrowUpRight size={15}/></button>}
      {section==='methods'?<TeamMethods space={team} canPublish={canWrite}/>:rows(section as Section)}
    </>}
    {object&&!selected&&<Dialog title={object.title||object.name} className="team-dialog" onClose={()=>inspect(null)}>
      {feedback}<p className="muted">{object.author_name} · {shortDate(object.updated_at)}</p>
      <p className="team-body">{object.description||object.snapshots?.[0]?.body}</p>
      {object.revisions?.map((rev:any)=><div className="team-item" key={rev.id}>版本 {rev.number} · {rev.author_name}
        <button className="secondary" disabled={busy} onClick={()=>void act(async()=>{
          const path=await rpc('dialog.save',{name:object.name});
          if(path)await operation('team.download',{...teamParams(team),revision_id:rev.id,path},progress);
        })}><Download size={14}/>下载</button></div>)}
      {object.snapshots?.slice(1).map((rev:any)=><details key={rev.id}><summary>版本 {rev.number} · {rev.author_name}</summary><p className="team-body">{rev.body}</p></details>)}
      <div className="button-row">
        {canWrite&&<button className="secondary" disabled={busy} onClick={()=>edit({kind:itemKind[object.group as keyof typeof itemKind],value:object})}><Pencil size={15}/>编辑</button>}
        {object.group==='assets'&&canWrite&&<button className="secondary" disabled={busy} onClick={()=>void act(()=>upload(object))}><Upload size={15}/>上传新版</button>}
        {object.group==='plans'&&canWrite&&object.state!=='completed'&&<button className="secondary" disabled={busy} onClick={()=>void act(async()=>{
          await write(teamParams(team),'plan.status',{id:object.id,revision:object.revision,state:'completed',completion:'已完成'});changed();
        })}><Check size={15}/>完成计划</button>}
        {object.group==='mcp'?<button className="primary" disabled={busy} onClick={()=>void act(async()=>{
          const url=object.snapshots[0].body;
          const list=await rpc('mcp.list');
          if(!list.some((s:any)=>s.url===url)){
            if(await c.confirm('添加到我的 MCP？',url+'\n仅保存地址。请在本机配置认证并启用。',['取消','添加'])!==1)return;
            await rpc('mcp.save',{value:JSON.stringify({id:'team-'+crypto.randomUUID(),name:object.title,url,transport:'streamable-http',enabled:false})});
          }
          c.host.set('management:tab:capabilities','mcp');await c.goRoute('capabilities');
        })}>在本机配置</button>:
          <button className="primary" disabled={busy} onClick={()=>void act(()=>start(team,'请参考「'+(object.title||object.name)+'」'+(object.group==='skill'?'的 Skill 工作方法':'')+'，'))}><MessageSquare size={15}/>在个人对话中使用</button>}
      </div>
    </Dialog>}
    {selected&&<TeamEditor item={selected} team={team} close={()=>{edit(undefined);select({id,section});}}
      saved={r=>{
        changed();
        if(selected.kind==='thread'){
          c.host.set<Record<string,boolean>>('sidebar:expanded',old=>({...old,['project:'+team.key]:true}));
          select({id,section:'threads',thread:r});
        }else{notify('已保存');select({id,section});}
      }}/>}
  </>;
}

function Rows({group,team,compact,busy,show,visit}:{group:Section;team:Detail;compact:boolean;busy:boolean;show:(item:any)=>void;visit:()=>void}){
  const {version}=useTeamActions();
  const page=useTeamPage<any>(team.id,group,version+team.event_version);
  const Icon=icons[group as keyof typeof icons];
  const combined=['assets','shares','skill','mcp'].includes(group);
  const items=compact?page.items.slice(0,combined?2:4):page.items;
  const content=<>
    {page.loading?<p className="muted" role="status">正在读取…</p>:page.failure?<ErrorState message={page.failure} retry={page.refresh}/>:
      !items.length&&!page.index?<button className="team-item empty" onClick={visit}>暂无{projectTabs[group]}</button>:null}
    {items.map(item=><button key={item.id} className="team-item" disabled={busy||group==='activity'} onClick={()=>show(item)}>
      <Icon size={17}/><span className="grow" title={item.title||item.name}>{item.title||item.name||item.actor_name+' · '+item.kind}
        {!compact&&<small>{item.author_name}{item.latest?' · 第 '+item.latest+' 版':''}{item.assignee_name?' · '+item.assignee_name:''}</small>}
      </span>
      <small>{group==='plans'?planState(item.state):group==='skill'?'Skill':group==='mcp'?'MCP':shortDate(item.updated_at||item.created_at)}</small>
    </button>)}
    {!compact&&<TeamPager page={page} disabled={busy} onChange={()=>{}}/>}
  </>;
  return compact?combined?content:<article className="team-card"><h3><button onClick={visit}>{projectTabs[group]}<ChevronRight size={15}/></button></h3>{content}</article>:
    <div className="resource-list">{content}</div>;
}

function Members({team}:{team:Detail}){
  const {act,write,busy,feedback}=useActions();
  const {state}=useEnterpriseAccount(),{confirm}=useWorkbench();
  const {destination,select,refresh,version}=useTeamActions();
  const me=state?.member?.id||state?.member?.member_id;
  const [query,search]=useState(''),[candidates,list]=useState<any[]>([]),[error,fail]=useState('');
  const [role,choose]=useState('member');
  const admin=manager(team),owner=team.role==='owner',inherited=team.library?.inherit;
  const inviting=destination.mode==='invite'&&admin;
  const pending=useTeamPage<any>(admin?team.id:undefined,'invites',version);
  const pendingList=pending.items.filter(v=>v.state==='pending');
  const options=<>{owner&&<option value="admin">管理者</option>}<option value="member">可编辑</option><option value="viewer">可查看</option></>;
  useEffect(()=>{
    if(!inviting)return;
    const ctrl=new AbortController();
    const timer=setTimeout(()=>void operation('team.list',{candidates:query},undefined,ctrl.signal)
      .then(r=>{if(!ctrl.signal.aborted){list(r.items);fail('');}})
      .catch(e=>{if(!ctrl.signal.aborted)fail(e.message);}),220);
    return ()=>{ctrl.abort();clearTimeout(timer);};
  },[query,inviting]);
  const save=(action:string,payload:any)=>void act(async()=>{await write(teamParams(team),action,payload);refresh();});
  const close=()=>select({id:team.id,section:'members'});
  return <>
    <div className="team-tools"><h3>成员与权限</h3>
      {admin&&<button className="primary" onClick={()=>select({id:team.id,section:'members',mode:'invite'})}><UserPlus size={15}/>邀请成员</button>}</div>
    {inherited&&<p className="muted">普通成员继承 WeKnora 权限。通过企业 LDAP 重新登录可同步。</p>}
    {!inviting&&feedback}
    {team.members.map(m=><div key={m.id} className="team-item">
      <i className="team-avatar">{m.name.slice(-1)}</i><span className="grow">{m.name}{me===m.id?'（我）':''}</span>
      {admin&&m.role!=='owner'&&(m.role!=='admin'||owner)&&(!inherited||owner)?
        <select aria-label={m.name+' 的角色'} disabled={busy} value={m.role}
          onChange={e=>save('member.role',{member_id:m.id,role:e.target.value,revision:m.revision})}>
          {inherited?<><option value="admin">管理者</option><option value={m.role==='viewer'?'viewer':'member'}>继承 · {m.role==='viewer'?'可查看':'可编辑'}</option></>:options}
        </select>:<small>{roleName(m.role)}</small>}
      {m.role!=='owner'&&(me===m.id||admin&&(owner||m.role!=='admin'))&&
        <button className="icon-button" disabled={busy} title={me===m.id?'退出项目':'移除成员'} onClick={()=>void act(async()=>{
          const leave=me===m.id;
          if(await confirm(leave?'退出项目？':'移除「'+m.name+'」？','将失去项目访问权限。已分享的内容保留在项目中。',['取消',leave?'退出':'移除'])!==1)return;
          await write(teamParams(team),leave?'space.leave':'member.remove',{member_id:m.id,revision:m.revision});
          refresh();if(leave)select({});
        })}><X size={15}/></button>}
    </div>)}
    {pending.failure&&<ErrorState message={pending.failure} retry={pending.refresh}/>}
    {!!pendingList.length&&<h3>待加入</h3>}
    {pendingList.map(v=><div className="team-item" key={v.id}><span className="grow">{v.recipient_name}</span>
      <small>{roleName(v.role)}</small>{(owner||v.role!=='admin')&&<button disabled={busy} className="secondary"
        onClick={()=>save('invite.revoke',{id:v.id,revision:v.revision})}>撤销邀请</button>}</div>)}
    {inviting&&<Dialog title="邀请成员" className="team-dialog" onClose={close} closeDisabled={busy}>
      <div className="team-import"><input autoFocus placeholder="搜索姓名或邮箱" value={query} onChange={e=>search(e.target.value)}/>
        {!inherited&&<select aria-label="邀请角色" value={role} onChange={e=>choose(e.target.value)}>{options}</select>}
      </div>
      {feedback}{error&&<ErrorState message={error}/>}
      {candidates.filter(v=>!team.members.some(m=>m.id===v.id)).map(row=>{
        const invited=pendingList.some(v=>v.recipient_id===row.id);
        return <div key={row.id} className="team-item"><span className="grow">{row.name}<small>{row.account}</small></span>
          <button disabled={busy||invited} className="secondary" onClick={()=>save('invite.create',{member_id:row.id,role:inherited?'viewer':role})}>{invited?'已邀请':'邀请'}</button>
        </div>;
      })}
    </Dialog>}
  </>;
}

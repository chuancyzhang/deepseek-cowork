import {useEffect,useState,useSyncExternalStore} from 'react';
import {Search} from 'lucide-react';
import {PageToolbar} from '../Management';
import {useWorkbench} from '../host/Host';
import {useHostField} from '../host/context';
import {conversationAt} from '../host/conversations';
import {useStudioScope,useStudioShelf} from '../studio';
import {enterpriseExpertModel,useEnterpriseCapabilities, type EnterpriseCapability} from '../enterpriseCapabilities';
import {rpc} from '../managementApi';
import {openReusableTask,taskInProject,type ReusableTask} from '../reusableTasks';
import {readTeam,type Expert} from './expertMethod';
import type {Kit,Part,Component} from './studioTransfer';
import '../studio.css';

type Entry={id:string;name:string;kind:string;detail?:string;reason?:string;part?:Part;use?:()=>void|Promise<unknown>;managed?:EnterpriseCapability};
type Skill={name:string;display_name?:string;description?:string;source_kind?:string;enabled?:boolean};
type Theme={id:string;name:string;description?:string};
const partId=(p:Part)=>p.kind+'-'+p.key;

export default function StudioCatalog({open}:{open:(tab:string)=>Promise<void>}){
  const c=useWorkbench();
  useSyncExternalStore(c.registry.subscribe,c.registry.snapshot);
  const binding=useStudioScope();
  const kits=useStudioShelf<Kit>('kits','personal');
  const enterprise=useEnterpriseCapabilities(true);
  const [items,setItems]=useState<Entry[]>([]);
  const [name,setName]=useHostField('form:kit-name','');
  const [parts,setParts]=useHostField<Part[]>('form:kit-parts',[]);
  const [shared,setShared]=useHostField<{name:string;parts:Component[]}|null>('kit:review-shared',null);
  const [links,link]=useState<Record<number,string>>({});
  const [query,setQuery]=useHostField('catalog:search','');
  const [failure,setFailure]=useState('');
  const [pending,setPending]=useState(true);
  const [attempt,retry]=useState(0);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    let live=true;
    setPending(true);setFailure('');
    void Promise.all([rpc<Skill[]>('skills.list'),rpc<Expert[]>('experts.list'),
      rpc<{themes:Theme[]}>('themes.list'),rpc<ReusableTask[]>('favorites.list')]).then(([skills,experts,themes,tasks])=>{
      if(!live)return;
      const list:Entry[]=[];
      for(const s of skills.filter(s=>s.source_kind!=='core_builtin')){
        const kind=s.name.startsWith('mcp-server-')?'mcp':'skill';
        const part:Part={kind,key:s.name,name:s.display_name||s.name};
        list.push({id:partId(part),part,name:part.name,kind:kind==='skill'?'技能':'连接器',detail:s.description,reason:s.enabled===false?'已停用':''});
      }
      for(const e of experts){
        const team=readTeam(e.system_prompt);
        const part:Part={kind:'expert',key:e.id,name:e.name};
        list.push({id:partId(part),name:e.name,part,kind:team?'专家团队':'专家',
          detail:team?team.roles.map(r=>r.name).join('、'):e.description,reason:!e.enabled?'已停用':''});
      }
      for(const t of tasks.filter(t=>t.reusable&&taskInProject(t,binding.project)))list.push({
        id:'task-'+t.id,name:t.name,kind:'常用任务',detail:t.requires_files?'需要新文件':'可直接使用',
        use:()=>openReusableTask(c.host,t,binding.project)});
      for(const t of themes.themes)list.push({id:'theme-'+t.id,name:t.name,kind:'外观',detail:t.description,
        use:()=>{c.host.set('appearance:requested',t.id);return open('appearance');}});
      setItems(list);
    }).catch(e=>{if(live)setFailure(e.message);}).finally(()=>{if(live)setPending(false);});
    return ()=>{live=false;};
  },[attempt,binding.scope]);
  const list=[...items];
  for(const action of c.settings?.plugin_actions||[])list.push({id:'action-'+action.id,name:action.label,kind:'快捷操作',
    detail:action.configured?'带入聊天':'需要配置',use:()=>c.usePluginAction(action.id)});
  for(const p of c.registry.inventory.catalog||c.registry.inventory.plugins){
    const page=p.contributes.find(x=>x.kind==='page'&&!['*','plugins','multimedia'].includes(x.target)&&
      c.registry.resolve('page',x.target).some(r=>r.plugin.hash===p.hash&&r.extension.id===x.id));
    const app=!p.builtin&&!!page&&p.enabled!==false;
    list.push({id:'plugin-'+p.id,name:p.name,kind:app?'应用':'插件',detail:'v'+p.version+' · '+p.description,
      use:()=>app?c.goRoute(page!.target):open('plugins')});
  }
  for(const e of enterprise.catalog?.items||[]){
    const part:Part={kind:e.kind,key:e.selection_key||e.id,name:e.name};
    list.push({id:partId(part),part,name:e.name,managed:e,kind:'企业'+({skill:'技能',expert:'专家',mcp:'连接器'})[e.kind],
      detail:(enterprise.catalog?.platform_name||'企业')+' · v'+e.version+' · '+e.description,
      reason:!e.selection_key||e.available===false?e.reason||'请先在对应的企业页查看权限和凭据。':''});
  }
  const needle=query.trim().toLocaleLowerCase();
  const matches=list.filter(e=>[e.kind,e.name,e.detail].join(' ').toLocaleLowerCase().includes(needle));
  const resolve=(part:Part)=>list.find(e=>e.part&&partId(e.part)===partId(part));
  const currentPart=(part:Part)=>resolve(part)?.part||part;
  const savedKits=kits.value.map(k=>({...k,parts:k.parts.map(currentPart)}))
    .filter(k=>[k.name,...k.parts.map(p=>p.name)].join(' ').toLocaleLowerCase().includes(needle));
  async function act(fn:()=>unknown){
    if(busy)return;
    setBusy(true);setFailure('');setNotice('');
    try{await fn();}catch(e){setFailure((e as Error).message);}finally{setBusy(false);}
  }
  async function apply(selected:Part[]){
    if(c.active||c.sending)throw Error('请等当前任务结束后再选用。');
    const entries=selected.map(resolve);
    const invalid=selected.filter((_,i)=>!entries[i]||entries[i]?.reason);
    if(invalid.length)throw Error('请先配置或重新选择 '+invalid.map(p=>p.name).join('、'));
    const cid=await c.ensureConversation();
    if(!cid||c.selectedId.current!==cid)return;
    const chat=conversationAt(c.host,cid);
    const agent=entries.find(e=>e?.part?.kind==='expert');
    const model=agent?.managed&&enterpriseExpertModel(agent.managed,chat||null,c.settings);
    const skills=selected.filter(p=>p.kind!=='expert').map(p=>p.key);
    await c.preferences({
      ...(agent?{conversation_agent:{id:agent.part!.key,name:agent.name}}:{}),
      ...(model?{selected_model_id:model}:{}),
      ...(skills.length?{selected_skill_names:[...new Set([...(chat?.meta.selected_skill_names??chat?.view?.selectedSkills??[]),...skills])]}:{}),
    },cid);
    if(c.selectedId.current===cid)await c.goRoute('chat');
  }
  async function save(){
    const title=name.trim();
    const prev=kits.value.find(k=>k.name===title);
    if(prev&&await c.confirm('更新同名组合？',prev.parts.map(p=>p.name).join('、')+' 将替换为 '+parts.map(p=>p.name).join('、'),['取消','更新组合'])!==1)return;
    await kits.save([{name:title,parts:parts.map(currentPart),id:prev?.id||crypto.randomUUID()},...kits.value.filter(k=>k!==prev)]);
    setParts([]);setName('');setNotice('已保存。下次选用组合即可带入聊天。');
  }
  const toggle=(part:Part)=>{
    const found=parts.some(p=>partId(p)===partId(part));
    if(found)setParts(parts.filter(p=>partId(p)!==partId(part)));
    else setParts([...parts.filter(p=>part.kind!=='expert'||p.kind!=='expert'),part]);
  };
  return <section className="studio-panel" aria-label="全部能力">
    <PageToolbar title="全部能力"><label className="page-search"><Search size={16}/>
      <input aria-label="跨类别搜索" value={query} placeholder="搜索用途、名称或团队成员" onChange={e=>setQuery(e.target.value)}/></label></PageToolbar>
    <small>选用时会带入当前聊天。技能和连接器可以多选，专家或团队保留一位。消息由你发送。</small>
    {(failure||kits.failure||enterprise.failure)&&<div role="alert">{failure||kits.failure||enterprise.failure}
      <button className="text-link" onClick={()=>{retry(n=>n+1);kits.refresh();enterprise.reload();}}>重新读取</button></div>}
    {shared&&<div className="studio-tip">
      <strong>导入「{shared.name}」</strong>
      <p>把分享的名称对应到自己可用的能力。不会带入作者的账号和连接信息。</p>
      {shared.parts.map((p,i)=><label key={i}>{p.name}
        <select value={links[i]||''} onChange={e=>link({...links,[i]:e.target.value})}>
          <option value="">选择本机的{({skill:'技能',mcp:'连接器',expert:'专家'})[p.kind]}</option>
          {list.filter(e=>e.part?.kind===p.kind&&!e.reason).map(e=><option value={e.id} key={e.id}>{e.kind} · {e.name}</option>)}
        </select></label>)}
      <div className="studio-row">
        <button className="secondary" onClick={()=>setShared(null)}>取消导入</button>
        <button className="primary" disabled={!shared.parts.every((_,i)=>list.some(e=>e.id===links[i]&&!e.reason&&e.part))}
          onClick={()=>void act(async()=>{
            if(parts.length&&await c.confirm('替换当前组合草稿？','已保存的组合会保留。',['取消','替换草稿'])!==1)return;
            setName(shared.name);setParts(Array.from(new Set(shared.parts.map((_,i)=>list.find(e=>e.id===links[i])!.part!))));
            setShared(null);link({});
          })}>作为组合草稿</button>
      </div>
    </div>}
    {notice&&<p role="status">{notice}</p>}
    {!!parts.length&&<div className="studio-tip">
      <div className="studio-row">{parts.map(p=><button className="secondary" key={partId(p)} onClick={()=>toggle(p)}>{currentPart(p).name}{!resolve(p)&&!pending?' · 待配置':''} ×</button>)}</div>
      <div className="studio-row"><input value={name} placeholder="给这组能力起个名字" aria-label="组合名称" maxLength={80} onChange={e=>setName(e.target.value)}/>
        <button className="secondary" disabled={busy||!name.trim()||!kits.ready} onClick={()=>void act(save)}>保存组合</button>
        <button className="primary" disabled={pending||busy} onClick={()=>void act(()=>apply(parts))}>带入聊天</button></div>
    </div>}
    {savedKits.map(k=>
      <div className="studio-row studio-tip" key={k.id}>
        <div className="grow"><strong>{k.name}</strong><p>{k.parts.map(p=>p.name).join('、')}</p></div>
        <button className="secondary" disabled={busy||pending} onClick={()=>void act(()=>apply(k.parts))}>选用组合</button>
        <button className="text-link" onClick={()=>{setName(k.name);setParts(k.parts);}}>调整</button>
        <button className="text-link" disabled={busy} onClick={()=>void act(async()=>{
          if(await c.confirm('移除「'+k.name+'」？','保留其中的能力和聊天。',['取消','移除'])===1)await kits.save(kits.value.filter(v=>v.id!==k.id));
        })}>移除</button></div>)}
      {pending?<p role="status">正在读取能力…</p>:!matches.length&&!savedKits.length&&<p>没有匹配的能力，可以换个名称或用途。</p>}
    {matches.map(e=><div className="studio-row studio-entry" key={e.id}>
      <div className="grow"><strong>{e.name}</strong><small>　{e.kind}</small>
        {e.detail&&<p>{e.detail}</p>}{e.reason&&<small>{e.reason}</small>}</div>
      {e.part&&!e.reason&&<button className="text-link" onClick={()=>toggle(e.part!)}>
        {parts.some(p=>partId(p)===e.id)?'移出组合':'加入组合'}</button>}
      <button className="secondary" disabled={busy||!!e.reason} onClick={()=>void act(()=>e.use?e.use():apply([e.part!]))}>
        {e.part?'选用':e.kind==='外观'?'预览':e.kind==='插件'?'管理':'打开'}</button>
    </div>)}
  </section>;
}

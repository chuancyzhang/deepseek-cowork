import {useEffect,useRef,useState} from 'react';
import {Check,FileUp,LoaderCircle} from 'lucide-react';
import {ErrorState,Field,useFormDraft} from '../Management';
import {operation,rpc} from '../managementApi';
import {teamParams,type Team} from '../teamProjects';
import Dialog from '../Dialog';
import {useWorkbench} from '../host/Host';

export type Member={id:string;name:string;role:string;revision:number;active:boolean;enabled:boolean};
type Source={url:string;tenant_id:string;kb_id:string;organization_id:string;name:string;inherit:boolean};
export type Detail=Team & {revision:number;allow_personal:boolean;members:Member[];library?:Source};
export type EditorItem={kind:'project'|'thread'|'result'|'skill'|'mcp'|'plan'|'asset';value?:any;answer?:string};
export const titles={project:'团队项目',thread:'共享对话',result:'成果',skill:'Skill',mcp:'MCP',plan:'计划',asset:'资料'};

export async function sources(){
  const account=(await rpc('library.status')).sources.weknora;
  if(!account?.base_url||account.unavailable)return [];
  const result=await operation('library.catalog',{source:'weknora',generation:account.generation});
  return [...result.shared,...result.mine,...result.others].map((item:any)=>({
    url:account.base_url,tenant_id:String(account.tenant_id),name:item.name,kb_id:String(item.id),
    organization_id:String(item.organization_id||''),inherit:false,organization:item.organization_name||''
  }));
}
export const sourceKey=(s?:Source)=>s?.kb_id?JSON.stringify([s.url,s.tenant_id,s.organization_id,s.kb_id]):'';
function SourceField({value,set,name}:{value?:Source;set:(value:Partial<Source>)=>void;name:string}) {
  const [items,update]=useState<Awaited<ReturnType<typeof sources>>>([]);
  const [error,fail]=useState(''),[loaded,ready]=useState(false);
  useEffect(()=>{let live=true;void sources().then(rows=>{if(live){update(rows);ready(true);}}).catch(e=>{if(live)fail(e.message);});return ()=>{live=false;};},[]);
  const key=sourceKey(value);
  const match=items.find(row=>name.trim()&&row.name===name.trim());
  return <>
    <Field label="资料库" wide>
      <select value={key} onChange={e=>{
        const row=items.find(item=>sourceKey(item)===e.target.value);
        if(!row)return set({});
        const {organization,...source}=row;
        set(source);
      }}>
        <option value="">Cowork 内置资料库</option>
        {key&&!items.some(s=>sourceKey(s)===key)&&<option value={key}>{value?.name} · WeKnora</option>}
        {items.map(item=><option key={sourceKey(item)} value={sourceKey(item)}>
          {item.organization||'WeKnora'} / {item.name}{item===match?' · 同名推荐':''}
        </option>)}
      </select>
    </Field>
    {error&&<p className="error-text" role="alert">{error}</p>}
    {loaded&&!items.length&&<small>连接 WeKnora 后可在这里关联知识库。</small>}
    {value?.organization_id&&<Field label="成员权限" wide>
      <select value={value.inherit?'inherit':'custom'} onChange={e=>set({...value,inherit:e.target.value==='inherit'})}>
        <option value="custom">自定义</option><option value="inherit">继承 WeKnora 共享权限</option>
      </select>
      {value.inherit&&<small>通过企业 LDAP 登录时同步。未同步的普通成员仅可查看，管理者由项目指定。</small>}
    </Field>}
  </>;
}

function serviceAddress(value:string) {
  let endpoint=value.trim();
  if(endpoint.startsWith('{')){
    const raw=JSON.parse(endpoint);
    const list:any[]=raw.mcpServers?Object.values(raw.mcpServers):[raw];
    if(list.length!==1||typeof list[0]?.url!=='string')throw Error('请选择只有一个 HTTP 服务的配置文件。');
    endpoint=list[0].url;
  }
  const url=new URL(endpoint);
  if(!['http:','https:'].includes(url.protocol)||url.search||url.hash||url.username||url.password)
    throw Error('请移除地址中的凭据、查询参数和片段。');
  return endpoint;
}

export default function TeamEditor({team,item,close,saved}:{team?:Team & Partial<Detail>;item:EditorItem;close:()=>void;saved:(receipt:any)=>void}) {
  const c=useWorkbench();
  const {kind,value,answer}=item;
  const project=kind==='project', capability=kind==='skill'||kind==='mcp';
  const edit=!!value?.id;
  const [busy,wait]=useState(false),[error,fail]=useState(''),[local,choices]=useState<any[]>([]);
  const [selected,select]=useState('');
  const [target,to]=useState('result'),[threads,setThreads]=useState<any[]>([]);
  const [job,progress]=useState<any>();
  const op=useRef(new Map<string,string>());
  const init={title:value?.name||value?.title||'',body:answer||value?.snapshots?.[0]?.body||value?.description||'',
    assignee:value?.assignee_id||'',priority:value?.priority||'normal',library:value?.library||{},allow_personal:value?.allow_personal??false};
  const [unsaved,setUnsaved]=useState(false);
  const form=useFormDraft('team-project:'+JSON.stringify([team?.key||c.host.get('teams:activeAccount',''),kind,value?.id||'',answer?c.current?.id:'']),
    init,setUnsaved,kind==='mcp'||!!answer?['body']:[]);
  const data=form.value;
  const update=(change:any)=>form.change({...data,...change});
  const title=answer?'分享这一条':(edit?'编辑':'新建')+titles[kind];
  async function leave(){
    if(busy)return;
    if(unsaved&&await c.confirm('放弃本次修改？','已发布的内容不会改变。',['继续编辑','放弃修改'])!==1)return;
    form.reset();close();
  }
  useEffect(()=>{
    let active=true;
    if(capability)void rpc(kind==='mcp'?'mcp.list':'skills.inventory').then(rows=>{
      if(active)choices(rows.filter((row:any)=>kind!=='mcp'||row.url));
    }).catch(e=>{if(active)fail(e.message);});
    if(answer&&team)void operation('team.collection',{...teamParams(team),collection:'threads',filters:{limit:100}})
      .then(r=>{if(active)setThreads(r.items);}).catch(e=>{if(active)fail(e.message);});
    return ()=>{active=false;};
  },[]);
  async function take(label:string,content:Promise<string>){
    wait(true);fail('');
    try{const text=await content; update({title:label||data.title,body:kind==='mcp'?serviceAddress(text):text});}
    catch(e){fail((e as Error).message);}finally{wait(false);}
  }
  async function submit(){
    if(busy)return;
    wait(true);fail('');
    try{
      const action=project?edit?'space.update':'space.create':kind==='thread'?'thread.create':
        kind==='asset'?'asset.update':kind==='plan'?edit?'plan.update':'plan.create':target==='result'?'share.publish':'message.send';
      const payload={...(edit?{id:value.id,revision:value.revision}:{}),
        ...(project?{name:data.title,description:data.body,library:data.library,
          ...(!edit||team?.role==='owner'?{allow_personal:data.allow_personal}:{})}:
          kind==='thread'?{title:data.title}:kind==='asset'?{name:data.title,description:data.body}:
          kind==='plan'?{title:data.title,description:data.body,assignee_id:data.assignee,priority:data.priority,inputs:value?.inputs||[]}:
          target!=='result'?{thread_id:target,body:data.body}:
          {title:data.title,body:kind==='mcp'?serviceAddress(data.body):data.body,content_type:kind,source_state:'manual',
            ...(value?.plan_id?{plan_id:value.plan_id}:{}),...(value?.snapshots?.[0]?.assets?.length?{assets:value.snapshots[0].assets}:{})})};
      const token=JSON.stringify([action,payload]);
      if(!op.current.has(token))op.current.set(token,crypto.randomUUID());
      const receipt=await operation('team.execute',{...(team?teamParams(team):{space_id:''}),action,payload,operation_id:op.current.get(token)},progress);
      form.done();saved(kind==='thread'?{...receipt,title:data.title}:receipt);
    }catch(e){fail((e as Error).message);}finally{wait(false);progress(null);}
  }
  return <Dialog className="team-dialog" title={title} closeDisabled={busy} onClose={()=>void leave()}>
    <form onSubmit={e=>{e.preventDefault();void submit();}}>
    <fieldset disabled={busy}>
      {answer&&<Field label={team?.name+' · 项目成员可见'} wide>
        <select value={target} onChange={e=>to(e.target.value)}><option value="result">存为团队成果</option>
          {threads.map(row=><option key={row.id} value={row.id}>共享对话 · {row.title}</option>)}</select>
      </Field>}
      {capability&&<div className="team-import">
        <select aria-label="选择我的能力" value={selected} onChange={e=>{
          const row=local[Number(e.target.value)];select(e.target.value);if(!e.target.value)return;
          void take(row.display_name||row.name,kind==='mcp'?Promise.resolve(row.url):rpc('skills.read',{name:row.name,path:'SKILL.md'}).then(v=>v.content));
        }}><option value="">从我的 {titles[kind]} 选择</option>
        {local.map((v,i)=><option key={i} value={i}>{v.display_name||v.name}</option>)}</select>
        <label className="secondary"><FileUp size={15}/>上传文件<input type="file" className="sr-only" accept={kind==='mcp'?'.json':'.md,.txt'}
          onChange={e=>{const f=e.target.files?.[0];if(f)void take(f.name.replace(/\.[^.]+$/,''),f.text());e.target.value='';}}/></label>
      </div>}
      {target==='result'&&<Field label={project?'项目名称':'名称'} wide><input autoFocus required maxLength={project?120:200} value={data.title}
        onChange={e=>update({title:e.target.value})} placeholder={project?'例如，读书分享会':kind==='thread'?'这次一起讨论什么？':''}/></Field>}
      {kind!=='thread'&&<Field label={project?'项目背景':kind==='mcp'?'HTTP 服务地址':kind==='plan'||kind==='asset'?'说明':answer?'仅分享以下正文':'正文'} wide>
        {kind==='mcp'?<input required type="url" placeholder="https://example.com/mcp" value={data.body} onChange={e=>update({body:e.target.value})}/>:
        <textarea rows={project?3:8} required={!project&&kind!=='plan'&&kind!=='asset'} maxLength={kind==='skill'?60000:undefined} value={data.body} onChange={e=>update({body:e.target.value})}/>}
        {capability&&<small>{kind==='mcp'?'仅共享服务地址，认证信息由各成员在本机配置。':'仅共享 SKILL.md 正文，请检查是否包含私人信息。'}</small>}
      </Field>}
      {project&&<><SourceField name={data.title} value={data.library} set={library=>update({library})}/>
        {(!edit||team?.role==='owner')&&<label className="check-line"><input type="checkbox" checked={data.allow_personal}
          onChange={e=>update({allow_personal:e.target.checked})}/>允许使用个人模型处理项目资料</label>}</>}
      {kind==='plan'&&<div className="team-import">
        <select aria-label="负责人" value={data.assignee} onChange={e=>update({assignee:e.target.value})}>
          <option value="">未分配</option>{team?.members?.filter(m=>m.enabled&&m.active).map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select>
        <select aria-label="优先级" value={data.priority} onChange={e=>update({priority:e.target.value})}>
          <option value="normal">普通</option><option value="high">高优先级</option></select>
      </div>}
      {error&&<ErrorState message={error}/>}
      <div className="button-row"><button type="button" className="secondary" onClick={()=>void leave()}>取消</button>
        <button className="primary" type="submit">{busy?<LoaderCircle className="spin" size={15}/>:<Check size={15}/>}
          {busy?job?.message||'正在保存…':answer?'确认分享':edit?'保存':project||kind==='thread'?'创建':'发布'}</button></div>
    </fieldset>
    </form>
  </Dialog>;
}

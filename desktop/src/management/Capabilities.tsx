import {useEnterpriseAccount} from '../host/EnterpriseAccount';
import { lazy, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronRight, Download, FileCode2, FolderOpen, LoaderCircle, MoreHorizontal, Play, Plus, Search, Trash2, Upload, Users } from 'lucide-react';
import { Empty, ErrorState, Field, JobProgress, PageHead, PageToolbar, useFormDraft } from '../Management';
import { operation, rpc } from '../managementApi';
import {ConnectionForm} from './ConnectionForm';
import ToolCatalog, {AddMenu, ToolSwitch, enterpriseTool} from './ToolCatalog';
import { sameFormValue } from '../host/forms';
import SkillHub from './SkillHub';
import Experts, {ExpertRow} from './Experts';
import {useHost, useHostField} from '../host/context';
import {TaskFieldPicker, TaskRunDialog, taskLabels} from '../TaskFields';
import {openReusableTask, taskInProject} from '../reusableTasks';
import type {Settings} from '../types';
import {enterpriseSource, useEnterpriseCapabilities, type EnterpriseCapability} from '../enterpriseCapabilities';
const Multimedia = lazy(()=>import('../plugins/multimedia/Multimedia'));

type Props = { kind: string; initialFilter?:string; openTab:(tab:string)=>Promise<void>; onError: (message: string) => void; onDirty: (value: boolean) => void;
  confirm: (title: string, detail: string, choices: string[]) => Promise<number>; openConversation: (id: string) => void; returnToChat:()=>void;
  openEnterpriseAccount: () => void; useEnterpriseCapability: (item: EnterpriseCapability) => Promise<void> };
const titles: Record<string, string> = { skills: '工具', connections: '管理连接', mcp: 'MCP 服务', experts: '专家', favorites: '常用任务' };
const descriptions: Record<string, string> = { skills: '按任务选择能力，也可以安装自己的技能。', mcp: '连接已有工具与服务，在你的工作环境中完成任务。', experts: '保存角色、工作方法与可用工具，在对话中随时选择。', favorites: '把经常做的事保存下来，一键运行或安排时间。' };
export default function Capabilities(props: Props) {
  return props.kind==='favorites' ? <CapabilityPage {...props}/> : <EnterpriseCapabilityPage {...props}/>;
}

function EnterpriseCapabilityPage(props: Props) {
  const {signedIn,packageBrandName}=useEnterpriseAccount();
  return <CapabilityPage {...props} signedIn={signedIn} packageBrandName={packageBrandName}/>;
}

function CapabilityPage(props: Props & {signedIn?:boolean; packageBrandName?:string}) {
  const {kind,onError,confirm,signedIn,packageBrandName}=props;
  const tools=kind==='skills'||kind==='connections';
  const host=useHost();
  const [items,setItems]=useState<any[]>([]),[selected,setSelected]=useState<any>(null);
  const [status,setStatus]=useState(''),[failure,setFailure]=useState(''),[busy,setBusy]=useState(false),[job,setJob]=useState<any>(null);
  const [query,setQuery]=useState(''), [filter,setFilter]=useState(props.initialFilter||'');
  const [hub,setHub]=useState(false);
  const enterprise=useEnterpriseCapabilities(kind!=='favorites');
  const rows=enterprise.catalog?.items || [];
  const managed=rows.filter(item=>tools?item.kind!=='expert':item.kind==='expert');
  const [review,setReview]=useHostField('experts:review-shared',false);
  const [requestedSkill,setRequestedSkill]=useHostField('management:skill','');
  const [favoriteSearch,setFavoriteSearch]=useHostField('management:favoriteSearch','');
  useEffect(()=>{
    if(kind==='experts'&&review){setSelected({mode:'import'});setReview(false);}
    if(kind==='favorites'&&favoriteSearch){setQuery(favoriteSearch);setFavoriteSearch('');}
    if(kind==='skills'&&requestedSkill){setSelected({name:requestedSkill});setRequestedSkill('');}
  },[kind,review,requestedSkill,favoriteSearch]);
  const reload=useCallback(async()=>{
    setBusy(true);setFailure('');
    try {setItems(await rpc(tools?'skills.inventory':kind+'.list',tools?{tools:true}:{}));}
    catch(error){setFailure((error as Error).message);}finally{setBusy(false);}
  },[kind]);
  useEffect(()=>{void reload();},[reload]);
  useEffect(()=>{
    if(kind==='favorites')return window.cowork.onEvents(events=>{
      if(events.some(event=>event.event==='schedule_changed'))void reload();
    });
  },[kind,reload]);
  async function act(method:string,params:any){
    setBusy(true); setStatus(''); setFailure('');
    try {const result=await operation(method,params,setJob);await reload();return result;}
    catch(error){onError((error as Error).message);}finally{setBusy(false);setJob(null);}
  }
  function back(){setSelected(null);setStatus('');void reload();}
  async function use(item:EnterpriseCapability){
    setBusy(true);
    try{await props.useEnterpriseCapability(item);}
    catch(error){onError((error as Error).message);}finally{setBusy(false);}
  }
  async function toggle(item:any){
    if(!item.enabled&&item.needs_setup){setSelected({...item,enable:true});return;}
    if(!item.enabled&&item.provider==='skill'&&!item.enterprise&&['browser-automation','computer-use'].includes(item.name)){
      setBusy(true);setFailure('');
      try{
        const setup=await rpc(item.name==='computer-use'?'skills.computer_status':'skills.browser_status');
        if(!setup.ready){setSelected(item);return;}
      }catch(error){setFailure((error as Error).message);return;}
      finally{setBusy(false);}
    }
    if(item.enterprise){
      await act('enterprise.capabilityEnable',{selection_key:item.enterprise.selection_key,enabled:!item.enabled});
    }else if(item.provider==='mcp')await act('mcp.enable',{id:item.id,enabled:!item.enabled});
    else await act('skills.enable',{name:item.name,enabled:!item.enabled});
  }
  async function upload(){
    try {
      const path=await rpc('dialog.choose',{kind:'skill'});
      if(path&&await act('skills.import',{path})){
        setQuery('');setFilter('local');host.set('tools:state:all','all');
        setStatus('技能已导入，打开开关即可使用。');
      }
    }catch(error){onError((error as Error).message);}
  }
  const feedback=<>
    {status&&<p role="status" className="muted">{status}</p>}
    <JobProgress job={job}/>{failure&&<ErrorState message={failure} retry={reload}/>}
    {enterprise.failure&&<ErrorState message={enterprise.failure} retry={enterprise.reload}/>}
    {(busy&&!items.length||enterprise.loading&&filter==='enterprise')&&<div className="loading"><LoaderCircle className="spin"/>正在读取…</div>}
  </>;
  if(selected?.enterprise){
    const item=rows.find(row=>row.selection_key===selected.enterprise.selection_key);
    if(!item)return <><PageHead title={selected.enterprise.name} back={back}/>{feedback}
      {!enterprise.loading&&!enterprise.failure&&<p>企业授权已变化，请返回目录刷新。</p>}</>;
    return <><PageHead title={item.name} detail={item.description} back={back}>
      {item.policy==='required'?<small>企业统一启用</small>:<ToolSwitch name={item.name} enabled={item.enabled!==false} disabled={busy||item.enabled===false&&item.available===false} change={()=>void toggle(enterpriseTool(item))}/>}
      <button className="primary" aria-label={'在聊天中使用 '+item.name} disabled={busy||item.available===false||item.enabled===false} onClick={()=>void use(item)}>在聊天中使用</button>
    </PageHead>
    <section className="settings-section">
      <h3>{enterpriseSource(packageBrandName??enterprise.catalog?.platform_name,item)}</h3>
      <p>{({expert:'企业专家',skill:'企业技能',mcp:'企业 MCP 服务'})[item.kind]}{item.endpoint_host&&' · '+item.endpoint_host}</p>
      {item.reason&&<p role="status">{item.reason}</p>}
      {item.requires_credential&&<EnterpriseMcpCredential item={item} saved={enterprise.reload}/>}
      {item.details&&<pre className="code-input enterprise-info">{item.details}</pre>}
    </section></>;
  }
  if(hub)return <SkillHub back={()=>{setHub(false);void reload();}} mine={()=>{setHub(false);setQuery('');setFilter('hub');host.set('tools:state:all','all');void reload();}} onError={onError}/>;
  if(selected&&kind==='experts')return <Experts selected={selected} experts={items} select={setSelected} confirm={confirm} onDirty={props.onDirty}
    saved={message=>{back();setQuery('');setStatus(message);}}/>;
  if(selected)return tools&&selected.provider!=='mcp'?<SkillEditor key={selected.name} {...props} item={selected} back={back} saved={reload}/>
    :<ItemEditor key={selected.id||'new'} {...props} kind={tools?'mcp':kind} item={selected} refresh={setSelected} back={back}/>;
  if(tools)return <ToolCatalog items={[...items,...managed.map(enterpriseTool)]} busy={busy} filter={filter} setFilter={setFilter} query={query} setQuery={setQuery}
    connections={kind==='connections'} open={setSelected} toggle={toggle} hub={()=>setHub(true)} upload={upload} kits={()=>void props.openTab('catalog')}
    signedOut={enterprise.catalog?.status==='signed_out'||enterprise.catalog?.status==='expired'||!signedIn&&!enterprise.catalog} account={props.openEnterpriseAccount} refresh={enterprise.reload} feedback={feedback}/>;
  const matches=(item:any)=>[item.name,item.description,item.favorite_name,item.prompt,item.system_prompt].some(value=>String(value||'').toLowerCase().includes(query.trim().toLowerCase()));
  const local=items.filter(matches),team=managed.filter(matches);
  return <>
    <PageToolbar title={titles[kind]}>
      <div className="page-search"><Search size={17}/><input aria-label={'搜索'+titles[kind]} placeholder={kind==='experts'?'搜索专家、团队或分工':'搜索名称或用途'} value={query} onChange={e=>{setQuery(e.target.value);setStatus('');}}/></div>
      {kind==='favorites'?<>
        <button className="secondary" onClick={()=>host.set('task:transfer',{})}><Upload size={16}/>导入做法</button>
        <button className="primary" disabled={busy} onClick={()=>setSelected({})}><Plus size={16}/>新建</button>
      </>:<AddMenu label="新建">
        <button onClick={()=>setSelected({mode:'edit'})}><Plus/>新建专家</button>
        <button onClick={()=>setSelected({mode:'team'})}><Users/>新建团队</button>
        <button onClick={()=>setSelected({mode:'import'})}><Upload/>导入做法</button>
      </AddMenu>}
    </PageToolbar>
    {feedback}
    {!busy&&!local.length&&!team.length&&<Empty title={query?'没有匹配的内容':'从你的第一项开始'} detail={query?'换一个名称或用途试试。':descriptions[kind]}/>}
    {kind==='favorites'?<div className="automation-list">{local.map(item=><AutomationRow key={item.id} item={item} busy={busy} edit={()=>setSelected(item)} act={act} {...props}/>)}</div>:
      <div className="resource-list">
        {team.map(item=><article className="resource-card expert-row" key={item.selection_key}>
          <div className="resource-symbol"><Users size={20}/></div><div className="resource-body">
          <button className="resource-title" onClick={()=>setSelected(enterpriseTool(item))}>{item.name}</button>
          <p>{item.reason||item.description}</p><small>{enterpriseSource(packageBrandName??enterprise.catalog?.platform_name,item)}</small></div>
          <div className="resource-actions"><button className="secondary" aria-label={'在聊天中使用 '+item.name} disabled={busy||item.available===false||item.enabled===false} onClick={()=>void use(item)}>在聊天中使用</button>
          <button className="secondary" onClick={()=>setSelected(enterpriseTool(item))}>查看</button></div></article>)}
        {local.map(item=><ExpertRow key={item.id} item={item} busy={busy} select={setSelected}
          use={()=>void use({id:item.id,selection_key:item.id,kind:'expert',version:1,name:item.name,description:item.description})}
          remove={async()=>{if(await confirm('删除「'+item.name+'」？','已有对话、运行结果和复制到其他团队的分工会保留。',['取消','删除'])===1)await act('experts.delete',{id:item.id});}}/>)}
      </div>}
  </>;
}

function EnterpriseMcpCredential({item, saved}: {item: EnterpriseCapability; saved: () => void}) {
  const [open, setOpen] = useState(false), [value, setValue] = useState('');
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState('');
  async function save(next: string) {
    setBusy(true); setFailure('');
    try {
      await rpc('enterprise.capabilityCredential', {selection_key: item.selection_key, value: next});
      setValue(''); setOpen(false); saved();
    } catch (error) {setFailure((error as Error).message);} finally {setBusy(false);}
  }
  return <div className="enterprise-mcp-credential">
    {!open ? <button className="text-link" onClick={() => setOpen(true)}>{item.credential_configured ? '管理凭据' : '配置凭据'}</button> :
      <form onSubmit={event => {event.preventDefault(); if (value.trim()) void save(value);}}>
        <Field label={item.endpoint_host ? item.endpoint_host + ' 的访问令牌' : 'MCP 访问令牌'}><input type="password" autoComplete="off" value={value} onChange={event => setValue(event.target.value)} disabled={busy}/></Field>
        {failure && <ErrorState message={failure}/>}
        <div className="button-row">
          <button type="button" className="secondary" disabled={busy} onClick={() => {setValue(''); setOpen(false); setFailure('');}}>取消</button>
          {item.credential_configured && <button type="button" className="secondary" disabled={busy} onClick={() => void save('')}>清除凭据</button>}
          <button className="primary" disabled={busy || !value.trim()}>{busy ? '正在保存…' : '保存凭据'}</button>
        </div>
      </form>}
  </div>;
}

function TaskModelOptions({models,id,inherit}:{models:Settings['models'];id?:string;inherit?:boolean}){
  const choices=models.filter(model=>model.chat_supported!==false);
  return <>
    {inherit?<option value="">沿用任务模型</option>:!id&&<option value="">选择任务模型</option>}
    {id&&!choices.some(m=>m.id===id)&&<option value={id} disabled>已不可用 · {id}</option>}
    {choices.map(m=><option value={m.id} key={m.id}>{m.label}{m.configured===false?'（待配置）':''}</option>)}
  </>;
}

function AutomationRow({item, busy, edit, act, onError, openConversation, confirm}: Props & {item: any; busy: boolean; edit: () => void; act: (method: string, params: any) => Promise<any>}) {
  const menu = useRef<HTMLDetailsElement>(null), schedule = item.schedule;
  const [filling,setFilling]=useState(false);
  const needsInput=taskLabels(item.prompt||'').length>0;
  const host = useHost();
  const [settings] = useHostField<Settings | null>('settings', null);
  const scope = item.workspace_dir ? settings?.projects.find(project => taskInProject(item, project))?.name || item.workspace_dir : '我的所有项目';
  const [, setTab] = useHostField('management:tab:favorites', 'favorites');
  const [, setTask] = useHostField('history:task', '');
  const [, setIssue] = useHostField('history:issue', false);
  function history() {
    setTask(item.id);
    setIssue(false);
    setTab('schedule_history');
  }
  async function run(source: string) {
    if (item.reusable && source === 'task') return openReusableTask(host, item);
    if (needsInput && source==='task') {setFilling(true);return;}
    const result = await act('favorites.run', {id: item.id, source, request_id: crypto.randomUUID()});
    if (result?.error) onError(result.error);
    if (result?.conversation_id) openConversation(result.conversation_id);
  }
  return <article className="automation-row">
    {filling&&<TaskRunDialog item={item} close={()=>setFilling(false)} opened={openConversation}/>}
    <div className="automation-task"><button className="resource-title" onClick={edit}>{item.name}</button><p>{item.description || item.prompt || '打开后输入任务'}</p>
      {item.reusable && <small className="muted" title={item.workspace_dir}>{scope} · {item.requires_files ? '每次选择新文件' : '运行前确认做法'}</small>}
      {item.model_id&&<small className="muted">任务模型 · {settings?.models.find(m=>m.id===item.model_id)?.label||'已不可用，请重新选择'}</small>}
      {schedule?.model_id&&<small className="muted">计划模型 · {settings?.models.find(m=>m.id===schedule.model_id)?.label||'已不可用，请重新选择'}</small>}
      {item.configuration_issues?.map((issue: any, index: number) => <p className="error-text" key={index}>{issue.skill_name ? issue.skill_name + '：' : ''}{issue.reason}</p>)}
    </div>
    <div className="automation-time">{schedule ? <><span>{schedule.schedule_summary}</span><small>{schedule.enabled ? (schedule.next_run_at ? '下次 ' + new Date(schedule.next_run_at * 1000).toLocaleString('zh-CN', {timeZone: schedule.timezone === 'local' ? undefined : schedule.timezone}) : '已启用') : '计划已暂停'}</small><small>{schedule.timezone_label || schedule.timezone || '本机时区'}</small></> : <span className="muted">手动运行</span>}</div>
    <div className="automation-actions"><button className="text-link" onClick={history}>运行记录</button><button className="secondary" disabled={busy} title={item.reusable ? '确认本次资料和做法' : item.prompt ? '立即运行任务' : '打开能力组合'} onClick={() => void run('task')}><Play size={15}/>{item.requires_files ? '选文件运行' : needsInput ? '填写并运行' : item.prompt ? '运行' : '打开'}</button>
      <details ref={menu} className="automation-menu" onKeyDown={event => {if(event.key === 'Escape' && menu.current) {menu.current.open = false; menu.current.querySelector('summary')?.focus();}}} onBlur={event => {if(!event.currentTarget.contains(event.relatedTarget as Node) && menu.current) menu.current.open = false;}}>
        <summary className="icon-button" aria-label={'更多操作：' + item.name}><MoreHorizontal size={18}/></summary>
        <div onClick={() => {if(menu.current) menu.current.open = false;}}><button disabled={busy} onClick={edit}>编辑任务</button>
          {item.reusable && <button disabled={busy} onClick={()=>openReusableTask(host,item)}>调整做法与版本</button>}
          {item.reusable && <button disabled={busy} onClick={() => host.set('task:transfer', {task:item})}>分享做法</button>}
          {schedule && <><button disabled={busy} onClick={() => void run('schedule')}>执行一次计划</button><button disabled={busy} onClick={() => void act('favorites.save', {value: {id: item.id, revision: item.revision, schedule: {enabled: !schedule.enabled}}})}>{schedule.enabled ? '暂停计划' : '启用计划'}</button></>}
          <button className="automation-delete" disabled={busy} onClick={async () => {if(await confirm('删除' + item.name + '？', '任务和计划会删除；已有对话、运行记录及正在执行的任务会保留。', ['取消', '删除']) === 1) await act('favorites.delete', {id: item.id, revision: item.revision});}}>删除任务</button>
        </div>
      </details>
    </div>
  </article>;
}

function ItemEditor({ item, kind, onDirty, onError, confirm, back, refresh }: Props & { item: any; back: () => void; refresh: (item: any) => void }) {
  const [settings] = useHostField<Settings | null>('settings', null);
  const taskPrompt=useRef<HTMLTextAreaElement>(null);
  const initial = kind === 'mcp' ? { name: '', transport: 'stdio', command: '', args: [], url: '', enabled: true, ...item,
    _importJson: '', _connectionJson: JSON.stringify(item.id ? {auth:item.auth} : {env:{},headers:{},auth:{}}, null, 2) }
    : { name: '', description: '', prompt: '', skill_names: [], execution_mode: 'chat', workspace_dir: '', schedule: null, model_id:settings?.selected_model_id, ...item };
  const form = useFormDraft(kind + ':' + (item.id || 'new'), initial, onDirty, ['api_key', 'headers', 'env', 'auth', '_importJson', '_connectionJson']);
  const v = form.value, set = (key: string, value: any) => form.change({ ...v, [key]: value });
  const projects = settings?.projects.filter(project => !project.archived && !project.hidden) || [];
  const project = v.workspace_dir && projects.find(item => taskInProject(v,item));
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState(''), [skills, setSkills] = useState<any[]>([]);
  useEffect(() => { if (kind !== 'mcp') void rpc('skills.list',{picker:true}).then(setSkills).catch(error => onError(error.message)); }, [kind]);
  const schedule = v.schedule || {};
  const setSchedule = (values: any) => set('schedule', { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    time_of_day: '09:00', weekdays: [0], day_of_month: 1, interval_minutes: 60, ...schedule, ...values });
  const [testResult,setTestResult]=useState('');
  async function testMcp(){
    setBusy(true);setTestResult('');setFailure('');
    try {
      const result=await operation('mcp.test',{id:item.id},()=>{});
      setTestResult('连接成功，发现 '+result.tool_count+' 个工具。');
    }catch(error){setFailure((error as Error).message);}finally{setBusy(false);}
  }
  async function reloadTask() {
    setBusy(true);
    try {
      const latest = (await rpc<any[]>('favorites.list')).find(value => value.id === item.id);
      if (!latest) throw Error('任务已被删除，当前编辑仍保留；可复制内容后新建任务。');
      const names: Record<string,string> = {name:'名称',description:'用途',prompt:'任务内容',skill_names:'工具',execution_mode:'执行位置',workspace_dir:'工作目录',schedule:'定时计划',model_id:'任务模型',requires_files:'新文件'};
      const conflicts = Object.keys(names).filter(key => !sameFormValue(v[key],form.saved[key]) && !sameFormValue(latest[key],form.saved[key]) && !sameFormValue(v[key],latest[key]));
      if (conflicts.length && await confirm('合并最新版本？', conflicts.map(key => names[key]).join('、') + '同时有其他修改。保留当前编辑会在这些部分使用你的内容，其余部分读取最新版本；核对后再保存。', ['继续编辑', '保留当前编辑并合并']) !== 1) return;
      refresh(latest); setFailure('');
    } catch (error) {setFailure((error as Error).message);} finally {setBusy(false);}
  }
  async function leave() { if (!form.dirty || await confirm('保留编辑草稿？', kind==='mcp'?'普通字段会保留，未保存的认证信息需重新填写。':'下次打开可以继续编辑。', ['继续编辑', '保留并返回']) === 1) back(); }
  return <><header className="item-editor-heading"><button className="icon-button" title={'返回' + titles[kind]} aria-label={'返回' + titles[kind]} onClick={() => void leave()}><ArrowLeft size={18}/></button><h2>{item.id ? v.name || titles[kind] : '新建' + titles[kind]}</h2></header>
    <form className={'detail-form' + (kind === 'mcp' ? ' mcp-form' : '')} onSubmit={async e => { e.preventDefault(); setBusy(true); setFailure('');
      try { const { _importJson, _connectionJson, ...fields } = v;
        const value = kind === 'mcp' ? { ...fields, ...JSON.parse(_connectionJson) } : v.reusable ? {...v,prompt:item.prompt} : v;
        await rpc(kind + '.save', { value }); form.done(); back();
      } catch (error) { setFailure((error as Error).message); } finally { setBusy(false); }
    }}>{kind === 'mcp' && <McpJsonImport value={v._importJson} change={text => set('_importJson', text)} apply={server => form.change({
      ...initial, ...server, id: item.id || crypto.randomUUID(), _importJson: '',
      _connectionJson: JSON.stringify({env: server.env, headers: server.headers, auth: server.auth}, null, 2),
    })}/>}<div className="form-grid">
      <Field label="名称" wide><input required value={v.name} onChange={e => set('name', e.target.value)}/></Field>
      {kind !== 'mcp' && <Field label="用途" wide><input value={v.description} onChange={e => set('description', e.target.value)}/></Field>}
      {kind === 'mcp' ? <>
        <label className="check-line wide"><input type="checkbox" checked={Boolean(v.enabled)} onChange={e => set('enabled', e.target.checked)}/>启用连接</label>
        <Field label="连接方式"><select value={v.transport} onChange={e => set('transport', e.target.value)}><option value="stdio">本机程序</option><option value="streamable_http">Streamable HTTP</option></select></Field>
        {v.transport === 'stdio' ? <><Field label="程序"><input required value={v.command} onChange={e => set('command', e.target.value)}/></Field><Field label="启动参数" wide><textarea rows={3} placeholder="每行一个参数" value={v.args.join('\n')} onChange={e => set('args', e.target.value.split('\n'))}/></Field></> : <Field label="服务地址"><input type="url" required value={v.url} onChange={e => set('url', e.target.value)}/></Field>}
        <details className="wide"><summary>环境变量、请求头与认证</summary>{!!item.protected_fields?.length&&<p>已保存 {item.protected_fields.join('、')}。省略字段可保留原值，填入空对象可清除。</p>}<textarea aria-label="连接配置 JSON" className="code-input" rows={10} value={v._connectionJson} onChange={e => set('_connectionJson', e.target.value)}/><small>环境变量和请求头由系统加密保存。离开前请先保存新凭据。</small></details>
      </> : <>
        <Field label="任务模型" wide><select aria-label="任务模型" value={v.model_id||''} onChange={e=>set('model_id',e.target.value)}>
          <TaskModelOptions models={settings?.models||[]} id={v.model_id}/>
        </select></Field>
        <Field label={v.reusable ? '下次保留的做法' : '任务内容'} wide help={v.reusable ? '点任务行的「⋯ → 调整做法与版本」试用后再改。' : '只保存工具组合时可留空，打开后再输入任务。'}><textarea ref={taskPrompt} readOnly={!!v.reusable} rows={9} required={v.reusable || !v.skill_names.length} value={v.prompt} onChange={e => set('prompt', e.target.value)}/></Field>
        {!v.reusable&&<div className="wide"><TaskFieldPicker input={taskPrompt} change={prompt=>set('prompt',prompt)}/></div>}
        <details className="wide"><summary>指定可用工具 · {v.skill_names.length} 项</summary><div className="skill-picker">{skills.map(skill => <label key={skill.name} className={v.skill_names.includes(skill.name) ? 'selected' : ''}><input type="checkbox" checked={v.skill_names.includes(skill.name)} onChange={e => set('skill_names', e.target.checked ? [...v.skill_names, skill.name] : v.skill_names.filter((name: string) => name !== skill.name))}/><span>{skill.display_name || skill.name}</span></label>)}</div></details>
        {kind === 'favorites' && <>
          {v.reusable ? <>
            <Field label="适用范围" wide><select value={project?.path || v.workspace_dir} onChange={e => form.change({
              ...v, workspace_dir:e.target.value, execution_mode:e.target.value ? 'workspace' : 'chat',
            })}><option value="">我的所有项目</option>
              {v.workspace_dir && !project && <option value={v.workspace_dir}>{v.workspace_dir}</option>}
              {projects.map(item => <option key={item.path} value={item.path} title={item.path}>仅「{item.name}」项目</option>)}
            </select></Field>
            <label className="check-line wide"><input type="checkbox" checked={!!v.requires_files} onChange={e => set('requires_files',e.target.checked)}/>每次手动运行前选择新文件</label>
          </> : <Field label="工作目录" wide><div className="input-action"><input readOnly placeholder="自动创建独立工作目录" value={v.workspace_dir}/><button type="button" className="secondary" onClick={async () => { const path = await rpc('dialog.workspace'); if (path) form.change({ ...v, workspace_dir: path, execution_mode: 'workspace' }); }}><FolderOpen size={16}/>选择</button></div></Field>}
          <section className="automation-schedule wide" aria-label="定时执行">
            <header><h3>定时执行</h3><label className="check-line"><input type="checkbox" checked={Boolean(schedule.enabled)} onChange={e => setSchedule({ enabled: e.target.checked, schedule_type: schedule.schedule_type || 'daily' })}/>{schedule.enabled ? '已启用' : v.schedule ? '已暂停' : '启用'}</label></header>
            {v.schedule && <>
              <div className="automation-timing">
                <Field label="频率"><select value={schedule.schedule_type || 'daily'} onChange={e => setSchedule({ schedule_type: e.target.value })}><option value="daily">每天</option><option value="weekly">每周</option><option value="monthly">每月</option><option value="interval">固定间隔</option><option value="once">只运行一次</option><option value="cron">Cron</option></select></Field>
                {['daily', 'weekly', 'monthly'].includes(schedule.schedule_type || 'daily') && <Field label="时间"><input type="time" required value={schedule.time_of_day || '09:00'} onChange={e => setSchedule({ time_of_day: e.target.value })}/></Field>}
                {schedule.schedule_type === 'monthly' && <Field label="日期"><input type="number" min={1} max={31} value={schedule.day_of_month || 1} onChange={e => setSchedule({ day_of_month: +e.target.value })}/></Field>}
                {schedule.schedule_type === 'interval' && <Field label="间隔（分钟）"><input type="number" min={1} max={1440} value={schedule.interval_minutes || 60} onChange={e => setSchedule({ interval_minutes: +e.target.value })}/></Field>}
                {schedule.schedule_type === 'once' && <Field label="运行时间" help="按本机时区输入。"><input required type="datetime-local" value={schedule.one_time_at ? new Date((schedule.one_time_at * 1000) - new Date(schedule.one_time_at * 1000).getTimezoneOffset()*60000).toISOString().slice(0,16) : ''} onChange={e => setSchedule({ one_time_at: Date.parse(e.target.value)/1000 })}/></Field>}
                {schedule.schedule_type === 'cron' && <Field label="Cron 表达式"><input required value={schedule.cron_expression || ''} onChange={e => setSchedule({ cron_expression: e.target.value })} placeholder="0 9 * * 1-5"/></Field>}
              </div>
              {schedule.schedule_type === 'weekly' && <div className="weekday-picker" role="group" aria-label="每周执行日期">{['一','二','三','四','五','六','日'].map((day, i) => <label key={day}><input type="checkbox" checked={(schedule.weekdays || [0]).includes(i)} onChange={e => setSchedule({ weekdays: e.target.checked ? [...(schedule.weekdays || [0]), i] : (schedule.weekdays || [0]).filter((n: number) => n !== i) })}/>周{day}</label>)}</div>}
              <details className="automation-timezone"><summary>{schedule.timezone === 'local' ? '本机时区' : schedule.timezone || '本机时区'}</summary><Field label="时区" help="填写 Asia/Shanghai 等时区名称；local 跟随本机。"><input required value={schedule.timezone || 'local'} onChange={e => setSchedule({timezone: e.target.value})}/></Field></details>
              <Field label="计划模型"><select aria-label="计划模型" value={schedule.model_id||''} onChange={e=>setSchedule({model_id:e.target.value})}>
                <TaskModelOptions models={settings?.models||[]} id={schedule.model_id} inherit/>
              </select></Field>
              <div className="automation-prompt"><Field label="执行内容" help={v.requires_files ? '定时执行不能临时选文件，请单独填写计划内容和资料来源。' : undefined}><select value={schedule.prompt_mode || 'inherit'} onChange={e => setSchedule({prompt_mode: e.target.value})}><option value="inherit">使用上面的任务内容</option><option value="custom">单独填写计划内容</option></select></Field>
                {schedule.prompt_mode === 'custom' && <textarea aria-label="计划专用内容" required rows={4} value={schedule.custom_prompt || ''} onChange={e => setSchedule({custom_prompt: e.target.value})}/>}
              </div>
              <footer><small>后台需保持运行；错过的计划可在运行记录中查看。</small><button type="button" className="text-link" onClick={() => set('schedule', null)}>移除计划</button></footer>
            </>}
          </section>
        </>}
      </>}
    </div>{kind==='mcp'&&item.id&&<>
      {item.issue&&<p role="status">{item.issue}</p>}
      <div className="button-row">
        <button className="secondary" type="button" disabled={busy||form.dirty||!item.enabled} onClick={()=>void testMcp()}>测试连接</button>
        <button className="secondary" type="button" disabled={busy} onClick={async()=>{
          if(await confirm('移除「'+item.name+'」？','连接及凭据将被删除，已有对话保留。',['取消','移除'])!==1)return;
          setBusy(true);
          try{await rpc('mcp.delete',{id:item.id});form.reset();back();}catch(error){setFailure((error as Error).message);}finally{setBusy(false);}
        }}><Trash2 size={14}/>移除</button>
        {form.dirty&&<small>保存后可测试连接</small>}
      </div>
      {testResult&&!form.dirty&&<p role="status">{testResult}</p>}
    </>}{failure && <><ErrorState message={failure}/>{kind === 'favorites' && item.id && <button type="button" className="secondary" disabled={busy} onClick={() => void reloadTask()}>读取最新版本并合并编辑</button>}</>}<div className="form-actions"><button type="button" className="secondary" onClick={() => void leave()}>返回</button><button className="primary" disabled={busy}>{busy ? <LoaderCircle className="spin" size={16}/> : <Check size={16}/>}保存</button></div></form>
  </>;
}

function McpJsonImport({ value, change, apply }: {value: string; change: (text: string) => void; apply: (server: any) => void}) {
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState(''), [servers, setServers] = useState<any[]>([]);
  const file = useRef<HTMLInputElement>(null), panel = useRef<HTMLDetailsElement>(null), sequence = useRef(0);
  useEffect(() => () => {sequence.current++;}, []);
  function edit(text: string) {sequence.current++; change(text); setBusy(false); setFailure(''); setServers([]);}
  function fill(server: any) {apply(server); setServers([]); if (panel.current) panel.current.open = false;}
  async function parse(text: string) {
    const current = ++sequence.current;
    setBusy(true); setFailure(''); setServers([]);
    try {const result = await rpc<any[]>('mcp.parse', {value: text});
      if (current !== sequence.current) return;
      if (result.length === 1) fill(result[0]); else setServers(result);
    } catch (error) {if (current === sequence.current) setFailure((error as Error).message);}
    finally {if (current === sequence.current) setBusy(false);}
  }
  return <details ref={panel} className="mcp-json-import"><summary><Upload size={15}/>导入 JSON<ChevronRight size={15} className="disclosure-arrow"/></summary>
    <textarea aria-label="MCP 配置 JSON" className="code-input" rows={3} value={value} onChange={event => edit(event.target.value)} placeholder="粘贴 MCP 配置 JSON"/>
    <input ref={file} type="file" accept=".json,application/json" hidden aria-label="选择 MCP JSON 文件" onChange={async event => {
      const selected = event.target.files?.[0]; event.target.value = ''; if (!selected) return;
      const current = ++sequence.current; setBusy(true); setFailure('');
      try {const text = await selected.text(); if (current !== sequence.current) return; change(text); await parse(text);}
      catch (error) {if (current === sequence.current) {setFailure('文件读取失败：' + (error as Error).message); setBusy(false);}}
    }}/>
    <div className="button-row"><button type="button" className="secondary" disabled={busy} onClick={() => file.current?.click()}><FolderOpen size={15}/>选择 JSON 文件</button><button type="button" className="secondary" disabled={busy || !value.trim()} onClick={() => void parse(value)}>{busy ? <LoaderCircle className="spin" size={15}/> : <Check size={15}/>}解析并填入</button></div>
    {servers.length > 1 && <div className="mcp-import-choice" role="group" aria-label="选择导入的 MCP 服务">{servers.map((server, index) => <button key={index} type="button" aria-label={'导入' + server.name} onClick={() => fill(server)}><FileCode2 size={16}/><span>{server.name}</span><ChevronRight size={15}/></button>)}</div>}
    {failure && <p className="error-text" role="alert">{failure}</p>}
  </details>;
}

function SkillEditor({ item, onDirty, onError, confirm, back, saved, returnToChat }: Props & { item: any; back: () => void; saved: () => Promise<void> }) {
  const [detail,setDetail]=useState<any>(null),[path,setPath]=useState(''),[file,setFile]=useState<any>(null);
  const [failure,setFailure]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const [fileDirty,setFileDirty]=useState(false),[connectionDirty,setConnectionDirty]=useState(false);
  const dirty=connectionDirty||fileDirty;
  const load=useCallback(async()=>{
    const latest=await rpc('skills.get',{name:item.name});
    setDetail(latest);
    setPath(current=>latest.files.files.includes(current)?current:latest.files.files.includes('SKILL.md')?'SKILL.md':latest.files.files[0]||'');
  },[item.name]);
  useEffect(()=>{void load().catch(error=>setFailure(error.message));},[load]);
  useEffect(()=>{onDirty(dirty);return ()=>onDirty(false);},[dirty,onDirty]);
  useEffect(()=>{
    if(!path)return;
    let alive=true;setFile(null);setFailure('');
    void rpc('skills.read',{name:item.name,path}).then(result=>{if(alive)setFile(result);}).catch(error=>{if(alive)setFailure(error.message);});
    return ()=>{alive=false;};
  },[item.name,path]);
  async function leave(){
    if(busy)return;
    if(!dirty||await confirm('保留编辑草稿？','文件和普通字段会保留，未保存的凭据需重新填写。',['继续编辑','保留并返回'])===1)back();
  }
  async function reload(){await load();await saved();}
  async function remove(){
    if(await confirm('删除「'+detail.display_name+'」？','此技能的本地文件将被删除。可以先导出备份。',['取消','删除'])!==1)return;
    setBusy(true);
    try{await rpc('skills.delete',{name:item.name});back();}catch(error){setFailure((error as Error).message);}finally{setBusy(false);}
  }
  const name=detail?.display_name||item.display_name||item.name;
  const media=item.name==='multimedia';
  const exportButton=<button className="secondary" disabled={busy||dirty} onClick={async()=>{
        try{const target=await rpc('dialog.save',{name:item.name+'.zip'});if(!target)return;
          await rpc('skills.export',{name:item.name,path:target});setNotice('已导出技能包。');
        }catch(error){setFailure((error as Error).message);}
      }}><Download size={16}/>导出</button>;
  return <>
    {media?<Multimedia onDirty={setConnectionDirty} back={back} saved={saved} returnToChat={returnToChat} confirm={confirm} actions={exportButton}/>:
    <PageHead title={name} detail={detail?.user_description||detail?.description} back={()=>void leave()}>
      {detail?.files.editable&&<button className="icon-button" title="删除技能" disabled={busy||dirty} onClick={remove}><Trash2 size={16}/></button>}
      {exportButton}
      {detail&&detail.source_kind!=='core_builtin'&&!['browser-automation','computer-use'].includes(item.name)&&<ToolSwitch name={name} enabled={detail.enabled} disabled={busy||dirty||!!detail.platform_unavailable||!!detail.issue}
        change={async()=>{
          if(!detail.enabled&&!detail.config_status.complete){document.querySelector<HTMLInputElement>('.tool-connection input')?.focus();return;}
          setBusy(true);setFailure('');setNotice('');
          try{await rpc('skills.enable',{name:item.name,enabled:!detail.enabled});await reload();}
          catch(error){setFailure((error as Error).message);}finally{setBusy(false);}
        }}/>}
    </PageHead>}
    {notice&&<p role="status">{notice}</p>}{failure&&<ErrorState message={failure} retry={load}/>}
    {item.name==='browser-automation'&&<BrowserSkillSetup saved={reload}/>}
    {item.name==='computer-use'&&<ComputerSetup saved={reload}/>}
    {detail?.issue&&<ErrorState message={detail.issue}/>}
    {detail?.platform_unavailable&&<ErrorState message={detail.platform_unavailable}/>}
    {!media&&!!detail?.fields.length&&<ConnectionForm detail={detail} enable={!!item.enable} confirm={confirm} changed={setConnectionDirty} saved={reload} busy={busy} setBusy={setBusy}/>}
    {!!detail?.managed?.length&&<details className="settings-section tool-files">
      <summary>MCP 服务 · {detail.managed.length}</summary>
      {detail.managed.map((server:any)=><div className="section-heading" key={server.id}>
        <span>{server.name} · {server.transport==='stdio'?'本机程序':'Streamable HTTP'}</span>
        <button className="secondary" disabled={busy||dirty||!detail.enabled} onClick={async()=>{
          setBusy(true);setNotice('正在测试…');setFailure('');
          try{const result=await operation('mcp.test',{id:server.id});setNotice(server.name+' 连接成功，发现 '+result.tool_count+' 个工具。');}
          catch(error){setNotice('');setFailure((error as Error).message);}finally{setBusy(false);}
        }}>测试连接</button>
      </div>)}
    </details>}
    {detail&&<details className="settings-section tool-files" open={detail.files.editable||!media&&!detail.fields.length&&!['computer-use','browser-automation'].includes(item.name)}>
      <summary>技能文件{!detail.files.editable&&' · 只读'}</summary>
      <div className="section-heading">
        <span>{item.origin?.source==='skillhub'?'SkillHub · '+item.origin.namespace+'/'+item.origin.slug+' · '+item.origin.version:item.name}</span>
        <select aria-label="选择技能文件" value={path} onChange={async event=>{
          const next=event.target.value;
          if(!fileDirty||await confirm('切换文件？','当前文件的草稿会保留。',['继续编辑','切换'])===1)setPath(next);
        }}>{detail.files.files.map((name:string)=><option key={name}>{name}</option>)}</select>
      </div>
      {file&&<SkillFile key={path} name={item.name} path={path} content={file.content} editable={detail.files.editable} onDirty={setFileDirty} onError={onError}
        saved={async()=>{await reload();setNotice('文件已保存。');}}/>}
    </details>}
  </>;
}

function ComputerSetup({saved}: {saved: () => Promise<void>}) {
  const [status, setStatus] = useState<{enabled:boolean; ready:boolean; version:string; platform:string; winapp:string; system_input:boolean}>();
  const [permissions, setPermissions] = useState<{application:string; accessibility:boolean; screenRecording:boolean}>();
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState(''), [job, setJob] = useState<any>(null);
  const refresh = useCallback(async () => {setStatus(await rpc('skills.computer_status')); setFailure('');}, []);
  useEffect(() => {void refresh().catch(error => setFailure(error.message));}, [refresh]);
  async function change(enabled?:boolean, settings?:{system_input?:boolean; permission?:string}) {
    setBusy(true); setFailure('');
    try {
      if (settings) {
        const result = await rpc('skills.computer_settings', settings);
        if (settings.system_input === undefined) setPermissions(result);
      } else if (enabled === undefined) await operation('skills.computer_prepare', {}, setJob);
      else await rpc('skills.enable', {name:'computer-use', enabled});
      await refresh();
      if (enabled !== undefined) await saved();
    } catch (error) {setFailure((error as Error).message);}
    finally {setBusy(false); setJob(null);}
  }
  return <section className="settings-section">
    <div className="section-heading"><h3>{status?.platform === 'macos' ? 'macOS' : 'Windows'} 桌面</h3>
      <label className="check-line"><input type="checkbox" checked={Boolean(status?.enabled)}
        disabled={busy || !status || !status.enabled && !status.ready} onChange={e => void change(e.target.checked)}/>启用电脑操作</label>
    </div>
    {status ? <p role="status">DSH CUA {status.version}{status.winapp && ' · WinApp CLI ' + status.winapp}
      {status.ready ? ' 已就绪' : ' 尚未就绪，请先下载并校验组件。'}</p>
      : !failure && <p role="status">正在检查电脑操作组件…</p>}
    {status && !status.ready && <button className="primary" disabled={busy} onClick={() => void change()}>
      <Download size={16}/>准备或修复组件</button>}
    <JobProgress job={job}/>
    {status?.platform === 'macos' && status.ready && <>
      <p>请在系统设置的“隐私与安全性”中允许辅助功能。查看截图或预览还需要屏幕录制权限。</p>
      <div className="button-row">
        <button className="secondary" disabled={busy} onClick={() => void change(undefined,{})}>检查权限</button>
        {(['accessibility','screenRecording'] as const).map(key => <button className="secondary" key={key}
          disabled={busy || permissions?.[key]} onClick={() => void change(undefined,{permission:key})}>
          {key === 'accessibility' ? '辅助功能' : '屏幕录制'}{permissions?.[key] ? '已允许' : '设置'}</button>)}
      </div>
      {permissions && <p style={{overflowWrap:'anywhere',userSelect:'text'}}>需要授权的应用为 {permissions.application}</p>}
    </>}
    {status && <div className="button-row" style={{marginTop:18}}>
      <label className="check-line"><input type="checkbox" disabled={busy} checked={status.system_input}
        onChange={e => void change(undefined,{system_input:e.target.checked})}/>允许使用系统鼠标和键盘</label>
    </div>}
    <p>优先在后台操作。开启系统键鼠后，AI 可使用前台输入，可能影响你正在做的事。</p>
    {failure && <ErrorState message={failure} retry={() => void refresh().catch(error => setFailure(error.message))}/>}
    <p>在聊天里选用“电脑操作”，说出应用名称和任务。可在聊天顶部查看实时预览、接管电脑或交还控制权。</p>
    <p>默认读取控件文字。需要看图时，目标窗口截图会保存在当前会话中并发送给支持图片的模型。</p>
  </section>;
}

function BrowserSkillSetup({saved}: {saved: () => Promise<void>}) {
  const [status,setStatus]=useState<any>(null), [failure,setFailure]=useState(''), [busy,setBusy]=useState(false), [job,setJob]=useState<any>(null);
  const refresh=useCallback(async()=>{setStatus(await rpc('skills.browser_status'));setFailure('');},[]);
  useEffect(()=>{void refresh().catch(error=>setFailure(error.message));},[refresh]);
  async function run(command:string, browser='') {
    setBusy(true);setFailure('');
    try {await operation('skills.browser_action',{command,browser},setJob);await refresh();}
    catch(error){setFailure((error as Error).message);} finally{setBusy(false);setJob(null);}
  }
  return <section className="settings-section"><div className="section-heading"><h3>外部浏览器</h3>
    <label className="check-line"><input type="checkbox" disabled={busy||!status} checked={Boolean(status?.enabled)} onChange={async event=>{setBusy(true);setFailure('');try{await rpc('skills.enable',{name:'browser-automation',enabled:event.target.checked});await refresh();await saved();}catch(error){setFailure((error as Error).message);}finally{setBusy(false);}}}/>启用 BrowserSkill</label></div>
    <p>{status?.enabled ? '新任务使用外部 Chrome / Edge；连接未就绪时保留任务并提示恢复。' : '新任务默认使用内置浏览器，无需安装扩展。'} 正在运行的任务保持原浏览器。</p>
    {status && <p role="status">{status.state_text}{status.health_error ? '：'+status.health_error : ''}</p>}
    {!status&&!failure&&<p role="status">正在读取浏览器组件状态…</p>}
    <JobProgress job={job}/>{failure && <ErrorState message={failure} retry={()=>void refresh().catch(error=>setFailure(error.message))}/>}
    <div className="button-row"><button className={!status?.installed||status?.needs_update||status?.needs_repair?'primary':'secondary'} disabled={busy||!status} onClick={()=>void run('prepare')}>准备或修复组件</button>
      <button className={status?.installed&&!status?.needs_update&&!status?.needs_repair?'primary':'secondary'} disabled={busy||!status?.installed} onClick={()=>void run('check')}>检查连接</button>
      {status?.runs?.recoverable && <button className="secondary" disabled={busy} onClick={()=>void run('recover')}>释放已结束任务</button>}</div>
    {status?.extension_prepared && <><p>在浏览器扩展页打开开发者模式，加载以下目录；更新后重新加载扩展，再检查连接。</p><div className="form-grid"><Field label="扩展目录" wide><input aria-label="扩展目录" readOnly value={status.extension_path}/></Field></div>
      <div className="button-row">{status.available_browsers?.map((browser:any)=><button key={browser.id} className="secondary" disabled={busy} onClick={()=>void run('open_browser',browser.id)}>打开 {browser.name || browser.id} 扩展页</button>)}</div></>}
    {status?.runs?.cleanup_errors?.map((error:string,index:number)=><p className="error-text" key={index}>{error}</p>)}
  </section>;
}
function SkillFile({ name, path, content, editable, onDirty, onError, saved }: any) {
  const form = useFormDraft('skill:' + name + ':' + path, { content }, onDirty);
  const [original, setOriginal] = useState(content), [busy, setBusy] = useState(false);
  return <><textarea className="code-input skill-file" aria-label={path} readOnly={!editable} value={form.value.content} onChange={e => form.change({ content: e.target.value })}/>{editable && <button className="primary" disabled={busy || !form.dirty} onClick={async () => { setBusy(true); try { await rpc('skills.write', { name, path, original, content: form.value.content }); setOriginal(form.value.content); form.done(); await saved(); } catch (error) { onError((error as Error).message); } finally { setBusy(false); } }}><Check size={16}/>保存文件</button>}</>;
}

import {brandedModel} from '../host/enterpriseIdentity';
import {useEnterpriseAccount} from '../host/EnterpriseAccount';
import { useEffect, useState } from 'react';
import { ArrowUpRight, Building2, Check, ChevronRight, FileText, LoaderCircle, LogOut, Plus, RefreshCw, Users } from 'lucide-react';
import { Empty, ErrorState, Field, JobProgress, PageHead, PageToolbar, useFormDraft } from '../Management';
import {TeamPager,useTeamPage} from './TeamPage';
import TeamMethods from './TeamMethods';
import { operation, rpc } from '../managementApi';
type Props = { kind: string; onError: (message: string) => void; onDirty: (value: boolean) => void; openConversation: (id: string) => void;
  confirm: (title: string, detail: string, choices: string[]) => Promise<number> };
export default function Enterprise(props: Props) {
  const account=useEnterpriseAccount();
  const {state,packageBrandName,statusFailure,failure,busy,job,signedIn,load,act,switchEnterprise,logout}=account;
  const company=packageBrandName || state?.connection?.platform_name || '企业账号';
  const member=state?.member;
  useEffect(()=>{if(props.kind==='enterprise') void load();},[props.kind,load]);
  const login=account.activeAction==='login';
  const previous=state?.previous_connection;
  if (props.kind === 'team' && signedIn) return <TeamSpaces key={JSON.stringify([state?.connection?.platform_url,
    member?.id||member?.member_id||member?.username])} {...props}/>;
  return <div className="enterprise-page"><PageHead title={props.kind === 'team' ? '连接团队空间' : '企业账号'}/>
    {failure && <ErrorState message={failure}/>}
    {statusFailure && <ErrorState message={statusFailure} retry={() => void load()}/>}
    {!state && !statusFailure ? <div className="loading" role="status"><LoaderCircle className="spin"/>正在读取企业账号…</div>
      : state?.connection_error ? <ErrorState message={state.connection_error + ' 请向管理员获取正确的企业安装包。'}/>
      : state?.connection ? <section className={'enterprise-identity-row '+(signedIn&&!previous?'enterprise-account':'connection-form')}>
        <Building2 size={28}/>
        <div className="enterprise-identity-text"><h3>{previous?previous.platform_name+' → '+company:member&&!login?(member.name || member.display_name || member.username || '企业成员'):company}</h3>
          {previous?<p>{previous.platform_name===company||previous.platform_name===state.connection.platform_name
            ?previous.platform_url+' → '+state.connection.platform_url:'切换后需重新登录，已有对话、草稿和文件会保留。'}</p>
            :<p>{login?'登录中…':signedIn?company:member?company+' · 已过期':'未登录'}</p>}</div>
        <div className="button-row">
          {login?<>{job?.url&&<button className="secondary" onClick={()=>void account.reopenLogin()}>重新打开登录页 ↗</button>}
            {job?.id&&<button className="secondary" onClick={()=>void account.cancelLogin()}>取消登录</button>}</>
            :previous?<button className="primary" disabled={busy} onClick={()=>void switchEnterprise()}>切换到安装包企业</button>
            :signedIn?<button className="secondary" disabled={busy} onClick={()=>void act('enterprise.refresh')}><RefreshCw size={15}/>刷新授权</button>
            :<button className="primary" disabled={busy} onClick={()=>void act('enterprise.login')}>{member?'重新登录企业账号':'登录企业账号'} <ArrowUpRight size={14}/></button>}
          {member&&!previous&&!login&&<button className="secondary" disabled={busy} onClick={event=>void logout(event.currentTarget)}><LogOut size={15}/>退出登录</button>}
        </div>
      </section>
      : state && <ConnectionForm {...props} submit={async value => Boolean(await act('enterprise.bind', { connection: value }))} busy={busy}/>}
    {signedIn && state?.protection && <section className="enterprise-audit">
      <h3>数据安全已启用</h3>
      <p>由企业统一管理。{state.protection.features.join('、')}</p>
      {!!state.protection.categories.length && <details><summary>脱敏范围</summary>{state.protection.categories.join('、')}</details>}
      <details><summary>处理记录</summary>{state.protection.events.length ? [...state.protection.events].reverse().map((e,i) =>
        <p key={i}>{new Date(e.timestamp*1000).toLocaleString()}　{e.message}
          {e.counts && ' 共 '+Object.values(e.counts).reduce((a,b)=>a+b,0)+' 项'}</p>) : <p>暂无处理记录</p>}</details>
    </section>}
    {state?.connection && !previous && !state.connection_error && <div className="enterprise-audit">
      <p>个人资料保存在本机。支持聊天审计的企业中心按聊天保留最近一次符合规则的模型请求 30 天。</p>
      <details><summary>审计范围</summary>请求可能包含此前的对话文字。使用自配模型的企业任务按企业设置记录。</details>
      {!!state.chat_audit_sync?.pending && <p>{state.chat_audit_sync.pending} 个聊天请求等待同步。</p>}
      {!!state.chat_audit_sync?.failed && <p>{state.chat_audit_sync.failed} 个聊天请求未能同步。后续符合条件的新请求可替换这些记录。</p>}
    </div>}
  </div>;
}
function ConnectionForm({ onDirty, submit, busy }: Props & { submit: (value: any) => Promise<boolean>; busy: boolean }) {
  const form = useFormDraft('enterprise-connection', { schema_version: 1, config_version: 1, distribution_channel: 'enterprise', platform_id: '', platform_name: '', platform_url: '' }, onDirty);
  return <form className="detail-form" onSubmit={async e => { e.preventDefault(); if (await submit(form.value)) form.done(); }}><div className="form-grid">{[['platform_name','企业名称'],['platform_id','企业标识'],['platform_url','平台地址']].map(([key,label]) => <Field key={key} label={label} wide><input required type={key === 'platform_url' ? 'url' : 'text'} value={form.value[key]} onChange={e => form.change({ ...form.value, [key]: e.target.value })}/></Field>)}</div><button className="primary" disabled={busy}>连接企业</button></form>;
}

function TeamSpaces(props: Props) {
  const [spaces, setSpaces] = useState<any[]>([]), [space, setSpace] = useState<any>(null), [tab, setTab] = useState('plans');
  const [failure, setFailure] = useState(''), [busy, setBusy] = useState(false), [job, setJob] = useState<any>(null), [form, setForm] = useState<any>(null), [object, setObject] = useState<any>(null);
  async function act(method: string, params: any = {}) { setBusy(true); setFailure(''); try { return await operation(method, { space_id: space?.id, ...params }, setJob); } catch (error) { setFailure((error as Error).message); } finally { setBusy(false); setJob(null); } }
  async function load() { const result = await act('team.list'); if (result) setSpaces(result.items); }
  useEffect(() => { void load(); }, []);
  async function open(id: string) { const value = await act('team.detail', { space_id: id }); if (value) { setSpace(value); setTab('plans'); setObject(null); setForm(null); } }
  const page=useTeamPage<any>(tab==='methods'?undefined:space?.id,tab,space?.revision);
  const items=page.items;
  if (form) return <TeamForm {...props} item={form} space={space} back={() => setForm(null)} saved={async result => { setForm(null); await open(result.id || space.id); }}/ >;
  const createButton = <button className="primary" disabled={busy} onClick={() => setForm({ action: space ? 'conversation' : 'space.create' })}><Plus size={16}/>{space ? '新建任务' : '创建空间'}</button>;
  return <>{space ? <PageHead title={space.name} detail={space.description} back={() => { setSpace(null); setObject(null); void load(); }}>{createButton}</PageHead> : <PageToolbar title="团队空间">{createButton}</PageToolbar>}
    <JobProgress job={job}/>{failure && <ErrorState message={failure} retry={() => void (space ? open(space.id) : load())}/>}
    {!space ? <div className="capability-grid">{spaces.map(item => <button className="library-collection" key={item.id} onClick={() => void open(item.id)}><Users size={24}/><span><strong>{item.name}</strong><small>{item.description || (item.state === 'archived' ? '已归档' : '团队协作')}</small></span><ChevronRight size={17}/></button>)}</div> : <>
      <div className="segmented">{[['plans','计划'],['assets','资料'],['shares','成果'],['methods','做法'],['snapshots','任务快照'],['members','成员'],['events','动态']].map(([id,label]) => <button key={id} className={tab === id ? 'selected' : ''} onClick={() => { setTab(id); setObject(null); }}>{label}</button>)}</div>
      {tab==='methods'?<TeamMethods key={space.id} space={space}/>:<>
      {tab === 'plans' && <button className="secondary" onClick={() => setForm({ action: 'plan.create' })}><Plus size={15}/>新建计划</button>}
      {page.legacy&&<p role="status">团队服务升级前，成果和做法会一起显示。</p>}
      {page.loading&&<p role="status">正在读取…</p>}
      {page.failure&&<ErrorState message={page.failure} retry={page.refresh}/>}
      {!items.length && !busy && !page.loading && !page.failure && !page.index && <Empty title="这里还没有内容" detail="从创建一项计划或任务开始。"/>}
      <div className="resource-list">{items.map(item => <div className="model-row" key={item.id}><FileText size={19}/><div className="grow"><button className="resource-title" onClick={async () => { if (['members','events'].includes(tab)) return; const result = await act('team.object', { kind: ({ plans:'plan',assets:'asset',shares:'share',snapshots:'snapshot' } as any)[tab], id: item.id }); if (result) setObject(result); }}>{item.title || item.name || item.event || item.type}</button><small>{item.description || item.status || item.role || item.state}</small></div></div>)}</div>
      <TeamPager page={page} disabled={busy} onChange={()=>setObject(null)}/>
      {object && <section className="object-detail"><div className="section-heading"><h3>{object.title || object.name}</h3><button className="secondary" onClick={() => setObject(null)}>收起</button></div><p className="preserve-lines">{object.description || object.body || object.content || object.snapshots?.[0]?.body}</p>
        {tab === 'plans' && <button className="secondary" onClick={() => setForm({ ...object, action: 'plan.update' })}>编辑计划</button>}
        {tab === 'assets' && object.revisions?.map((revision: any) => <div className="model-row" key={revision.id}><span>版本 {revision.number}</span><button className="secondary" onClick={async () => { const path = await rpc('dialog.save', { name: object.name }); if (path) await act('team.download', { revision_id: revision.id, path }); }}>下载</button></div>)}
      </section>}
      </>}
    </>}
  </>;
}
function TeamForm({ item, space, back, saved, onDirty, openConversation }: Props & { item: any; space: any; back: () => void; saved: (result: any) => Promise<void> }) {
  const {packageBrandName} = useEnterpriseAccount();
  const initial = item.action === 'conversation' ? { title: '', prompt: '', directory: '', model_id: '', acknowledge_skills: false } : item.action === 'space.create' ? { name: '', description: '', allow_personal: true } : { title: '', description: '', assignee_id: '', priority: 'normal', inputs: [], ...item };
  const form = useFormDraft('team:' + (space?.id || '') + ':' + item.action + ':' + (item.id || 'new'), initial, onDirty);
  const [models, setModels] = useState<any[]>([]), [job, setJob] = useState<any>(null), [busy, setBusy] = useState(false), [failure, setFailure] = useState('');
  const [operationId] = useState(() => crypto.randomUUID());
  const v = form.value, set = (key: string, value: any) => form.change({ ...v, [key]: value });
  useEffect(() => { if (item.action === 'conversation') void rpc('settings.get').then(settings => setModels(settings.models)); }, []);
  return <><PageHead title={item.action === 'conversation' ? '新建空间任务' : item.action === 'space.create' ? '创建空间' : '编辑计划'} back={back}/><JobProgress job={job}/><form className="detail-form" onSubmit={async e => { e.preventDefault(); setBusy(true); setFailure(''); try {
    const result = item.action === 'conversation' ? await operation('team.conversation', { ...v, space_id: space.id, description_revision: space.description_revision }, setJob)
      : await operation('team.execute', { space_id: space?.id || '', action: item.action, payload: { ...v, action: undefined }, operation_id: operationId }, setJob);
    form.done(); if (result.conversation_id) openConversation(result.conversation_id); else await saved(result);
  } catch (error) { setFailure((error as Error).message); } finally { setBusy(false); setJob(null); } }}><div className="form-grid"><Field label="名称" wide><input required value={v.name ?? v.title} onChange={e => set(v.name !== undefined ? 'name' : 'title', e.target.value)}/></Field><Field label={item.action === 'conversation' ? '这次要完成什么' : '说明'} wide><textarea rows={8} required value={v.prompt ?? v.description} onChange={e => set(v.prompt !== undefined ? 'prompt' : 'description', e.target.value)}/></Field>
    {item.action === 'conversation' && <><Field label="空间专用目录" wide><div className="input-action"><input required readOnly value={v.directory}/><button className="secondary" type="button" onClick={async () => { const path = await rpc('dialog.workspace'); if (path) set('directory', path); }}>选择</button></div></Field><Field label="本次模型" wide><select required value={v.model_id} onChange={e => set('model_id', e.target.value)}><option value="">请选择</option>{models.map(model => <option key={model.id} value={model.id}>{brandedModel(model, packageBrandName).label}</option>)}</select></Field>{space.skills?.length > 0 && <label className="check-line wide"><input type="checkbox" checked={v.acknowledge_skills} onChange={e => set('acknowledge_skills', e.target.checked)}/>本次不使用空间指定版本的技能引用，进入对话后手动选择可用技能</label>}</>}
    {item.action.startsWith('plan.') && <><Field label="负责人"><select value={v.assignee_id} onChange={e => set('assignee_id', e.target.value)}><option value="">未分配</option>{space.members?.filter((m: any) => m.active && m.enabled).map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field><Field label="优先级"><select value={v.priority} onChange={e => set('priority', e.target.value)}><option value="normal">普通</option><option value="high">高</option></select></Field></>}
  </div>{failure && <ErrorState message={failure}/>}<button className="primary" disabled={busy}><Check size={16}/>{item.action === 'conversation' ? '创建并打开对话' : '保存'}</button></form></>;
}

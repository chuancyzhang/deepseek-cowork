import {useEnterpriseAccount} from '../host/EnterpriseAccount';
import { useEffect } from 'react';
import { ArrowUpRight, Building2, LoaderCircle, LogOut, RefreshCw } from 'lucide-react';
import { ErrorState, Field, PageHead, useFormDraft } from '../Management';
import TeamProjects from './TeamProjects';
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
  if (props.kind === 'team' && signedIn) return <TeamProjects/>;
  return <div className="enterprise-page"><PageHead title={props.kind === 'team' ? '连接团队项目' : '企业账号'}/>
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

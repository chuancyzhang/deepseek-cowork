import {useEffect, useState} from 'react';
import {ArrowUpRight, Building2, ChevronRight, Download, LoaderCircle, Settings2} from 'lucide-react';
import {BrandLabel, useBrand} from './branding';
import Dialog from './Dialog';
import {useWorkbench} from './host/Host';
import {useHostField} from './host/context';
import {useEnterpriseAccount} from './host/EnterpriseAccount';
import {operation, rpc} from './managementApi';
import type {Settings} from './types';

const dismissed = 'cowork:setup:dismissed';

export default function ModelSetup() {
  const c = useWorkbench();
  const account = useEnterpriseAccount();
  const brand = useBrand();
  const [fresh] = useHostField('setup:newInstallation', false);
  const [open, setOpen] = useHostField('setup:open', false);
  const [checked, setChecked] = useHostField('setup:checked', false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<{id:string; message:string; status:string}|null>(null);
  const [error, setError] = useState('');
  const {state, signedIn, activeAction, failure, statusFailure} = account;
  const packaged = state?.connection_source === 'package';
  const enterprise = packaged || Boolean(state?.connection);
  const needsLogin = !signedIn || Boolean(state?.previous_connection);
  const ready = c.settings?.models.some(m => m.configured && m.chat_supported !== false);
  const hasEnterpriseModel = c.settings?.models.some(m => m.id.startsWith('enterprise:') && m.chat_supported !== false
    && (m.authorization_until == null || m.authorization_until*1000 > Date.now()));

  useEffect(() => {
    if (checked || c.loading || !c.settings || !state) return;
    setChecked(true);
    if (fresh && !c.current && c.route === 'chat' && !ready && !localStorage.getItem(dismissed)) setOpen(true);
  }, [checked, fresh, c.loading, c.settings, state, ready, c.current, c.route, setOpen, setChecked]);

  function finish() {
    setOpen(false);
    setKey('');
    setError('');
    if (fresh) localStorage.setItem(dismissed,'1');
    requestAnimationFrame(() => c.composer.current?.focus());
  }
  useEffect(() => {
    if (open && enterprise && !needsLogin && !account.busy && hasEnterpriseModel) finish();
  }, [open, enterprise, needsLogin, account.busy, hasEnterpriseModel]);

  async function connect(importing = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      let settings: Settings | null;
      if (importing) {
        settings = await rpc<Settings|null>('dialog.import_settings');
        if (!settings) return;
      } else {
        await operation('models.quickstart', {api_key:key.trim()}, setJob);
        settings = await rpc<Settings>('settings.get');
      }
      c.setSettings(settings);
      if (!settings.models.some(m => m.configured && m.chat_supported !== false)) {
        setError('导入的设置中没有可用的对话模型。请检查密钥或选择其他服务。');
        return;
      }
      finish();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {setBusy(false); setJob(null);}
  }
  async function manage(page: 'enterprise'|'models') {
    try {
      if (page === 'enterprise') await c.goRoute(page);
      else await c.openSettings('models');
      if (c.host.get('navigation:route') !== 'chat') finish();
    } catch (reason) {setError((reason as Error).message);}
  }
  if (!open || c.route !== 'chat') return null;
  const login = activeAction === 'login';
  const locked = busy || account.busy;
  const loginIssue = state?.connection_error || (enterprise ? statusFailure : '');
  const message = error || loginIssue || (enterprise ? failure : '');
  return <Dialog className="model-setup" title={enterprise ? '企业账号' : '连接模型'} closeDisabled={locked} onClose={finish}>
    <div className="setup-heading">
      <BrandLabel/>
      <h3>欢迎使用{!packaged && enterprise ? ' ' + state?.connection?.platform_name : ' ' + brand.name}</h3>
      <p>{loginIssue ? '请核对企业连接。' : !enterprise ? '连接一个模型，开始你的第一项任务。'
        : state?.previous_connection ? '这台电脑已连接其他企业。请先确认切换。'
        : login ? '请在浏览器完成登录，然后回到这里。'
        : needsLogin ? '登录企业账号，即可使用企业分配的模型。'
        : account.busy ? '正在同步企业授权…'
        : failure ? '暂时无法获取可用模型，请刷新授权。'
        : '当前账号暂无可用的企业模型。请联系管理员分配后刷新。'}</p>
    </div>
    {message && <p className="error-text" role="alert">{message}</p>}
    {loginIssue ? <button className="primary" onClick={() => void account.load()}>重试连接</button>
      : enterprise ? login ? <div className="setup-actions">
        <button className="primary" disabled={!account.job?.url} onClick={() => void account.reopenLogin()}>重新打开登录页 <ArrowUpRight size={15}/></button>
        <button disabled={!account.job?.id} onClick={() => void account.cancelLogin()}>取消登录</button>
      </div> : <button className="primary" disabled={locked} onClick={() => void (state?.previous_connection
        ? manage('enterprise') : account.act(needsLogin ? 'enterprise.login' : 'enterprise.refresh'))}>
        {locked ? <LoaderCircle className="spin" size={16}/> : <Building2 size={16}/>}
        {state?.previous_connection ? '核对企业连接' : needsLogin ? state?.member ? '重新登录企业账号' : '登录企业账号' : '刷新授权'}
        {needsLogin && <ArrowUpRight size={15}/>}
      </button> : <>
        <form onSubmit={event => {event.preventDefault(); if (key.trim()) void connect();}}>
          <div className="setup-key"><label htmlFor="setup-api-key">DeepSeek 官方 API Key</label>
            <button className="text-link" type="button" onClick={() => void rpc('external.open',{url:'https://platform.deepseek.com/api_keys'}).catch(reason => setError(reason.message))}>获取 API Key <ArrowUpRight size={13}/></button>
          </div>
          <input id="setup-api-key" type="password" autoComplete="off" autoFocus disabled={busy} value={key}
            placeholder="粘贴 API Key" onChange={event => {setKey(event.target.value); setError('');}}/>
          <button className="primary" disabled={busy || !key.trim()}>{busy ? <><LoaderCircle className="spin" size={16}/>{job?.message || '正在连接…'}</> : '验证并连接'}</button>
          {job && <button type="button" disabled={job.status==='stopping'} onClick={() => void rpc('jobs.cancel',{id:job.id}).catch(reason=>setError(reason.message))}>取消连接</button>}
        </form>
        <div className="setup-options">
          <button disabled={busy} onClick={() => void manage('models')}><Settings2 size={16}/>其他模型服务<ChevronRight size={15}/></button>
          <button disabled={busy} onClick={() => void connect(true)}><Download size={16}/>导入模型设置<ChevronRight size={15}/></button>
          <button disabled={busy} onClick={() => void manage('enterprise')}><Building2 size={16}/>连接企业<ChevronRight size={15}/></button>
        </div>
      </>}
    {enterprise && !packaged && <button disabled={locked} className="setup-later" onClick={()=>void manage('models')}>个人模型设置</button>}
    {!locked && <button className="setup-later" onClick={finish}>{enterprise ? '稍后处理' : '稍后配置'}</button>}
  </Dialog>;
}

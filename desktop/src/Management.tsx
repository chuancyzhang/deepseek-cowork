import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, Boxes, CircleUserRound, Clock3, LayoutGrid, LoaderCircle, Link2, Wrench, Star, Users, X } from 'lucide-react';
import { rpc } from './managementApi';
import type { Settings } from './types';
import {useHost, useHostField} from './host/context';
import {prepareFormDraft, publicFormDraft, restoreFormRecovery, sameFormValue, type FormDraft, type SecretFields} from './host/forms';
import type { LibrarySelection } from './management/libraryCatalog';
import type {EnterpriseCapability} from './enterpriseCapabilities';
const RunHistory = lazy(() => import('./management/RunHistory'));
const StudioCatalog=lazy(()=>import('./management/StudioCatalog'));
const Capabilities = lazy(() => import('./management/Capabilities'));
const SettingsPage = lazy(() => import('./management/SettingsPage'));
const Library = lazy(() => import('./management/Library'));
const Enterprise = lazy(() => import('./management/Enterprise'));
const PluginManager = lazy(() => import('./plugins/PluginManager'));

export const managementNames: Record<string, string> = { enterprise: '企业账号', capabilities: '能力', library: '资料库', favorites: '常用任务', team: '团队项目', settings: '设置' };
const groups: Record<string, [string, string, any][]> = {
  enterprise: [['enterprise', '企业账号', Users]],
  capabilities: [['skills', '工具', Wrench], ['experts', '专家', CircleUserRound], ['apps', '应用', LayoutGrid]],
  favorites: [['favorites', '常用任务', Star], ['schedule_history', '运行记录', Clock3]],
  library: [['library', '资料库', BookOpen]], team: [['team', '团队项目', Users]],
};

export default function Management({ returnToChat, route, settings, updateSettings, openConversation, onReference, onError, confirm, registerLeave, openEnterpriseAccount, useEnterpriseCapability }: {
  returnToChat:()=>void; route: string; settings: Settings | null; updateSettings: (value: Settings) => void; openConversation: (id: string, fromHistory?:boolean) => void;
  onReference: (source: string, items: LibrarySelection[]) => Promise<void>; onError: (message: string) => void;
  confirm: (title: string, detail: string, choices: string[]) => Promise<number>; registerLeave: (callback: () => Promise<boolean>) => void;
  openEnterpriseAccount: () => Promise<boolean>; useEnterpriseCapability: (item: EnterpriseCapability) => Promise<void>;
}) {
  const host = useHost();
  const tabs = groups[route] || [];
  const [selectedTab, setTab] = useHostField('management:tab:' + route, tabs[0]?.[0] || 'appearance');
  const tab = tabs.some(([id]) => id === selectedTab) || route === 'capabilities' && ['connections','catalog','mcp'].includes(selectedTab)
    ? selectedTab : tabs[0]?.[0];
  const [dirty, setDirty] = useState(false);
  const settingsExit = useRef<(() => Promise<boolean>) | null>(null);
  const libraryLeave = useRef<(() => Promise<boolean>) | undefined>(undefined);
  const registerLibraryLeave = useCallback((callback?: () => Promise<boolean>) => {libraryLeave.current = callback;}, []);
  useEffect(() => window.cowork.onEvents(events => {
    if (events.some(event => event.event === 'settings_changed')) void rpc('settings.get').then(updateSettings).catch(error => onError(error.message));
  }), [updateSettings, onError]);
  const leave = useCallback(async () => {
    if (route === 'settings' && settingsExit.current) return settingsExit.current();
    if (route === 'library') return (await libraryLeave.current?.()) ?? true;
    return !dirty || await confirm('保留未保存的编辑？', '普通字段和文件草稿会保留。未保存的凭据需重新输入。', ['继续编辑', '保留草稿并离开']) === 1;
  }, [dirty, confirm, route]);
  useEffect(() => { registerLeave(leave); return () => registerLeave(async () => true); }, [leave, registerLeave]);
  async function openTab(id: string) {
    if (tab === id || !await leave()) return;
    if (id === 'schedule_history') {
      host.set('history:task', '');
      host.set('history:issue', false);
    }
    setDirty(false);
    setTab(id);
  }
  const common = { onError, confirm, onDirty: setDirty };
  if (route === 'settings') return <Suspense fallback={<div className="loading">正在打开设置…</div>}>
    <SettingsPage openEnterpriseAccount={openEnterpriseAccount} pageId={selectedTab} selectPage={setTab} leave={leave} exitSlot={settingsExit} settings={settings}
      updateSettings={updateSettings} openConversation={openConversation} {...common}/>
  </Suspense>;
  return <div className={'management-layout ' + (route === 'favorites' ? 'favorites-layout' : route === 'capabilities' ? 'capabilities-layout' : route === 'library' ? 'library-layout' : '')}>
    {tabs.length > 1 && tab !== 'schedule_history' && <nav className="management-nav" aria-label={managementNames[route]}>{route === 'capabilities' && <strong>能力</strong>}{tabs.map(([id, label, Icon]) => <button key={id} aria-current={tab === id ? 'page' : undefined} className={tab === id ? 'selected' : ''} onClick={() => void openTab(id)}><Icon size={17}/><span>{label}</span></button>)}{route === 'capabilities' && <button className={'connection-link' + (tab === 'connections' ? ' selected' : '')} onClick={()=>void openTab('connections')}><Link2 size={16}/>管理连接</button>}</nav>}
    <div className="management-content"><Suspense fallback={<div className="loading"><LoaderCircle className="spin"/>正在打开…</div>}>
      {tab === 'schedule_history' ? <RunHistory openConversation={openConversation}/> : ['skills', 'mcp', 'experts', 'favorites', 'connections'].includes(tab) ? <Capabilities key={tab} kind={tab === 'mcp' ? 'skills' : tab} initialFilter={tab === 'mcp' ? 'mcp' : ''} openTab={openTab} {...common} openConversation={openConversation} returnToChat={returnToChat}
        openEnterpriseAccount={openEnterpriseAccount} useEnterpriseCapability={useEnterpriseCapability}/>
        : tab === 'catalog' ? <StudioCatalog/>
        : tab === 'apps' ? <PluginManager kind={tab}/>
        : tab === 'library' ? <Library onError={onError} confirm={confirm} registerLeave={registerLibraryLeave} onReference={onReference} projectsKey={JSON.stringify(settings?.projects || [])}/>
        : <Enterprise kind={tab} {...common} openConversation={openConversation}/>}
    </Suspense></div>
  </div>;
}

export function PageHead({ title, detail, children, back, compact = false }: { title: string; detail?: string; children?: React.ReactNode; back?: () => void; compact?: boolean }) {
  return <header className={'page-head' + (compact ? ' page-head-compact' : '')}><div>{back && <button className="back-link" onClick={back}><ArrowLeft size={16}/>返回</button>}<h2 className={compact ? 'sr-only' : undefined}>{title}</h2>{detail && <p>{detail}</p>}</div><div className="button-row">{children}</div></header>;
}
export function PageToolbar({ title, children }: { title: string; children?: React.ReactNode }) {
  return <header className="management-toolbar"><h2 className="sr-only">{title}</h2>{children}</header>;
}
export function ErrorState({ message, retry }: { message: string; retry?: () => void }) {
  return <div className="inline-error" role="alert"><p>{message}</p>{retry && <button className="secondary" data-setting-retry onClick={retry}>重试</button>}</div>;
}
export function Empty({ icon: Icon = Boxes, title, detail, children }: { icon?: any; title: string; detail: string; children?: React.ReactNode }) {
  return <div className="management-empty"><Icon size={32}/><h3>{title}</h3><p>{detail}</p>{children}</div>;
}
export function Field({ label, help, children, wide, anchor }: { anchor?: string; label: string; help?: string; children: React.ReactNode; wide?: boolean }) {
  return <label data-setting-anchor={anchor} className={wide ? 'wide' : ''}><span>{label}</span>{children}{help && <small>{help}</small>}</label>;
}
export function JobProgress({ job }: { job: any }) {
  const [code, setCode] = useState(''), [failure, setFailure] = useState('');
  return job && !['completed', 'failed', 'cancelled'].includes(job.status) ? <div className="job-progress" role="status"><LoaderCircle size={16} className="spin"/><span>{job.message || '正在处理…'}</span>{job.url && <button className="secondary" onClick={() => void rpc('external.open', { url: job.url })}>打开登录页</button>}<button className="icon-button" title="取消操作" onClick={() => void rpc('jobs.cancel', { id: job.id })}><X size={15}/></button>{job.qr_data && <img className="connection-qr" src={job.qr_data} alt="连接二维码"/>}{job.verification_required && <div className="input-action"><input aria-label="手机配对码" value={code} onChange={e => setCode(e.target.value)}/><button type="button" onClick={async () => {try {await rpc('im.verify', {code}); setCode(''); setFailure('');} catch (error) {setFailure((error as Error).message);}}}>确认配对码</button></div>}{failure && <span className="error-text">{failure}</span>}</div> : null;
}

export function useFormDraft(key: string, initial: any, onDirty: (dirty: boolean) => void, secrets: SecretFields = [], offerLegacy = false) {
  const [stored,setEntry] = useHostField<FormDraft>('form:' + key, () => {
    const cached=localStorage.getItem('form:' + key);
    return prepareFormDraft(initial, cached ? JSON.parse(cached) : null, offerLegacy);
  });
  const secretFields = useRef(secrets);
  secretFields.current = secrets;
  useEffect(() => () => {
    // The host outlives the editor. Keep the same public draft there as on disk.
    const fields = secretFields.current;
    if (typeof fields === 'function' || fields.length) setEntry(previous => publicFormDraft(previous, fields));
  }, [setEntry]);
  const entry = stored.version === 1 ? stored : prepareFormDraft(initial, stored, offerLegacy);
  const {value,saved}=entry;
  const dirty = !sameFormValue(value,saved);
  const initialKey = key + ':' + JSON.stringify(initial), seenInitial = useRef('');
  function persist(next: FormDraft) {
    if (!next.recovery && sameFormValue(next.value,next.saved)) localStorage.removeItem('form:' + key);
    else localStorage.setItem('form:' + key, JSON.stringify(publicFormDraft(next,secrets)));
  }
  useEffect(()=>{
    if(seenInitial.current===initialKey)return;
    seenInitial.current=initialKey;
    const next=prepareFormDraft(initial,entry,offerLegacy);
    if(!sameFormValue(stored,next))setEntry(next);
    persist(next);
    if(next.recovery)console.info('form_draft_recovery_available', {form:key});
  },[initialKey]);
  useEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty, onDirty]);
  function update(next: FormDraft) {setEntry(next);persist(next);}
  function change(next: any) { update({...entry,value:next}); }
  function rebase(next: any, baseline: any) {
    update({...entry,value:next,saved:baseline});
    onDirty(!sameFormValue(next,baseline));
  }
  function done(next = value) {
    let remaining = false;
    setEntry(previous=>{
      const current=sameFormValue(previous.value,value)?next:previous.value;
      remaining=!sameFormValue(current,next);
      const result={...previous,version:1 as const,value:current,saved:next};
      persist(result);return result;
    });onDirty(remaining);
  }
  return { value, saved, change, rebase, done, dirty, recovery:entry.recovery,
    restore: () => {update(restoreFormRecovery(entry));console.info('form_draft_restored', {form:key});},
    discardRecovery: () => {const {recovery,...next}=entry;update(next);console.info('form_draft_discarded', {form:key});},
    reset: () => {update({...entry,value:saved});onDirty(false);} };
}

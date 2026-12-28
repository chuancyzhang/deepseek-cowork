import {lazy, useCallback, useEffect, useState, useSyncExternalStore} from 'react';
import {ArrowUpRight, Code2, FileText, LayoutGrid, Paintbrush, Plus, Search} from 'lucide-react';
import {useHostField} from '../host/context';
import {useWorkbench} from '../host/Host';
import {Empty, ErrorState, managementNames, PageToolbar} from '../Management';
import {rpc} from '../managementApi';
import type {Plugin} from '../types';
import './pluginManager.css';
import DshPlugins from '../management/DshPlugins';
import {AppLibrary} from './AppLibrary';

const Appearance = lazy(() => import('../management/Preferences').then(module => ({default: module.Appearance})));
const permissions: Record<string, string> = {
  backend:'运行本机代码，可联网并读写文件',
  'document.read': '读取当前文档', 'document.edit': '编辑当前文档',
  'conversations.read': '读取对话', 'conversations.write': '修改对话', 'runs.control': '控制运行',
  'drafts.read': '读取草稿', 'drafts.write': '修改草稿', 'files.read': '读取文件', 'files.write': '写入文件',
  'management.read': '读取管理设置', 'management.write': '修改管理设置', navigation: '页面导航',
  theme: '主题', dialogs: '对话框', desktop: '桌面操作',
};

export default function PluginManager({kind = 'plugins'}: {kind?: string}) {
  const c = useWorkbench();
  if (kind === 'appearance') return <section className="capability-appearance">
    <Appearance kind="appearance" settings={c.settings} updateSettings={c.setSettings} onError={c.error} confirm={c.confirm} onDirty={() => {}}/>
    <button className="secondary" onClick={() => void c.enterCreation('themes').catch(reason => c.error(reason.message))}>
      <Paintbrush size={16}/>在创造模式中设计主题
    </button>
  </section>;
  return kind === 'apps' ? <PluginCatalog apps/> : <PluginSources/>;
}

function PluginSources() {
  const [source, setSource] = useHostField('extensions:source','cowork');
  const c = useWorkbench();
  const [engine, setEngine] = useState<{native_plugins: boolean; values: {execution_engine: string}}>();
  const [failure, setFailure] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let alive = true;
    setFailure('');
    void rpc('settings.page', {page: 'engine'}).then(page => {
      if (alive) setEngine(page);
    }).catch(error => { if (alive) setFailure(error.message); });
    return () => { alive = false; };
  }, [refresh]);
  return <>
    {failure && <ErrorState message={failure} retry={() => setRefresh(value => value + 1)}/>}
    <div className="segmented" role="group" aria-label="插件来源">
      {['cowork', 'dsh'].map(id => <button key={id} aria-pressed={source === id}
        className={source === id ? 'selected' : ''} onClick={() => setSource(id)}>
        {id === 'cowork' ? 'Cowork 插件' : 'DSH 插件'}
      </button>)}
    </div>
    {source === 'dsh'
      ? engine?.native_plugins ? <DshPlugins active={engine.values.execution_engine === 'dsh'}/>
        : engine ? <Empty title="准备 DeepSeek Harness" detail="安装支持插件的 DSH 后，即可管理原生插件。">
          <button className="primary" onClick={()=>void c.openSettings('engine')}>打开执行引擎</button>
        </Empty> : !failure && <p role="status">正在检查执行引擎…</p>
      : <PluginCatalog apps={false}/>}
  </>;
}

function PluginCatalog({apps}: {apps: boolean}) {
  const {registry, saves, host, selectedId, setNotice, settings, usePluginAction, goRoute} = useWorkbench();
  useSyncExternalStore(registry.subscribe, registry.snapshot);
  const [query, setQuery] = useState(''), [failure, setFailure] = useState(''), [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true); setFailure('');
    try {await registry.refresh();} catch (reason) {setFailure((reason as Error).message);} finally {setBusy(false);}
  }, [registry]);
  useEffect(() => {void load();}, [load]);
  const pending = busy || registry.switching;
  const catalog = registry.inventory.catalog || registry.inventory.plugins;
  const matches = (...fields: string[]) => fields.join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const plugins = catalog.filter(plugin => !apps || !plugin.builtin && plugin.contributes.some(entry => entry.kind === 'page'))
    .filter(plugin => matches(plugin.name, plugin.id, plugin.description));
  const modes = apps ? [] : (registry.inventory.modes || []).filter(mode => matches(mode.name, mode.description));
  const actions = apps ? (settings?.plugin_actions || []).filter(action => matches(action.label, action.plugin)) : [];
  async function perform(action: () => Promise<unknown>) {
    if (pending) return;
    setBusy(true); setFailure('');
    try {await action();} catch (reason) {setFailure((reason as Error).message);} finally {setBusy(false);}
  }
  async function preview(method: string, id?: string) {
    const cid = selectedId.current;
    const value = await rpc<Plugin | null>(method, id ? {id} : {});
    if (value) host.set(host.sessionKey('pluginPreview', cid), value);
  }
  const title = apps ? '应用' : '插件';
  return <section className="plugin-manager" aria-label={apps ? '应用' : '界面插件'}>
    <PageToolbar title={title}>
      <div className="page-search"><Search size={16}/><input aria-label={'搜索' + title} placeholder={'搜索' + title + '名称或用途'} value={query} onChange={event => setQuery(event.target.value)}/></div>
      <button className={apps?'secondary':'primary'} disabled={pending} onClick={() => void perform(() => preview('plugins.preview'))}><Plus size={15}/>{apps ? '导入应用' : '添加本地插件'}</button>
    </PageToolbar>
    {failure && <ErrorState message={failure} retry={load}/>}
    {busy && <p role="status" className="muted">正在处理…</p>}
    {apps && <AppLibrary query={query}/>}
    {!failure && !busy && !plugins.length && !modes.length && !actions.length && (!apps || !!query && !registry.inventory.apps?.some(app=>matches(app.name))) &&
      <Empty icon={LayoutGrid} title={query ? '没有匹配的' + title : '还没有应用'} detail={query ? '换个名称试试。' : '创建应用，或从本机导入已有应用。'}/>}
    <div className="plugin-list">
      {actions.map(action => <section className="plugin-card" key={action.id}>
        <div className="plugin-icon"><LayoutGrid size={21}/></div>
        <div><h3>{action.label}<small>{action.configured ? '快捷操作' : '待配置'}</small></h3>
          <div className="button-row"><button className="secondary" disabled={pending} onClick={() => void perform(() => usePluginAction(action.id))}>
            {action.configured ? '带入聊天' : '配置'}<ArrowUpRight size={14}/>
          </button></div>
        </div>
      </section>)}
      {modes.map(plugin => <section className="plugin-card" key={plugin.id}>
        <div className="plugin-icon"><Code2 size={21}/></div>
        <div><h3>{plugin.name}<small>模式插件 · {plugin.enabled ? '已启用' : '已停用'}</small></h3>
          <p>{plugin.description}</p>
          <div className="button-row"><button className="secondary" disabled={pending}
            onClick={() => void perform(() => registry.enableMode(plugin.id, !plugin.enabled))}>{plugin.enabled ? '停用' : '启用'}</button></div>
        </div>
      </section>)}
      {plugins.map(plugin => {
        const pages = plugin.contributes.filter(entry => entry.kind === 'page');
        const available = pages.filter(entry => !['plugins', 'multimedia', '*'].includes(entry.target) &&
          registry.resolve('page', entry.target).some(owner => owner.plugin.hash === plugin.hash && owner.extension.id === entry.id));
        const Icon = pages.length ? LayoutGrid : FileText;
        return <section className="plugin-card" key={plugin.id}>
          <div className="plugin-icon"><Icon size={21}/></div>
          <div><h3>{plugin.name}<small>{plugin.builtin ? '内置' : plugin.enabled === false ? '已停用' : '已启用'} · v{plugin.version}</small></h3>
            {plugin.description && <p>{plugin.description}</p>}
            {apps && plugin.enabled !== false && !available.length && <p>当前页面由其他插件提供，或需要从对应入口打开。</p>}
            {!!plugin.capabilities?.length && <details><summary>查看权限 · {plugin.capabilities.length} 项</summary>
              <p>{plugin.capabilities.map(name => permissions[name] || name).join('、')}</p></details>}
            <div className="button-row">
              {apps && plugin.enabled !== false && available.map(page => <button key={page.id} className="secondary" disabled={pending}
                onClick={() => void perform(() => goRoute(page.target))}>
                打开{available.length > 1 && (page.title || managementNames[page.target] || (page.target === 'chat' ? '聊天' : page.target))}<ArrowUpRight size={14}/>
              </button>)}
              {!apps && plugin.id !== 'cowork.workbench' && <button className="secondary" disabled={pending || plugin.enabled === false}
                onClick={() => void perform(async () => {
                  const result = await rpc('plugins.export', {id: plugin.id});
                  if (result) setNotice('插件源码已保存到：' + result.path);
                })}><Code2 size={14}/>导出可编辑源码</button>}
              {!plugin.builtin && <>
                {plugin.previous && <button className="secondary" disabled={pending} onClick={() => void perform(() => preview('plugins.rollback_preview', plugin.id))}>预览上一版</button>}
                <button className="secondary" disabled={pending} onClick={() => void perform(() =>
                  plugin.enabled === false ? preview('plugins.enable_preview', plugin.id) : registry.disable(plugin.id, saves))}>
                  {plugin.enabled === false ? '预览并启用' : '停用'}
                </button>
              </>}
            </div>
          </div>
        </section>;
      })}
    </div>
    {!apps && <details className="plugin-explainer"><summary>如何自定义界面</summary>
      <p>导出源码并修改后，通过“添加本地插件”选择文件夹，预览后应用。</p>
      <p>右下角的“界面恢复与诊断”可停用自定义插件或恢复内置界面。</p>
    </details>}
  </section>;
}

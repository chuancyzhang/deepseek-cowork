import { useEffect, useState } from 'react';
import { CircleCheck, CircleMinus, CircleAlert, ExternalLink, LoaderCircle, Plug, RefreshCw, Search } from 'lucide-react';
import { Empty, ErrorState, PageToolbar } from '../Management';
import { rpc } from '../managementApi';

type Plugin = {name: string; title: string; version: string; description: string;
  state: 'enabled' | 'disabled' | 'unavailable'};
const states = {enabled: '已启用', disabled: '未启用', unavailable: '无法加载'};

export default function DshPlugins({active}: {active: boolean}) {
  const [items, setItems] = useState<Plugin[]>([]);
  const [query, setQuery] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [failure, setFailure] = useState('');
  const reload = () => setRefresh(value => value + 1);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setFailure('');
    void rpc<Plugin[]>('engine.plugins.list').then(rows => {
      if (alive) setItems(rows);
    }).catch(error => {
      if (alive) setFailure(error.message);
    }).finally(() => { if (alive) setLoading(false); });
    window.addEventListener('focus', reload);
    return () => { alive = false; window.removeEventListener('focus', reload); };
  }, [refresh]);

  async function manage() {
    setOpening(true);
    setFailure('');
    try {
      await rpc('settings.action', {page: 'engine', action: 'engine.plugins'});
    } catch (error) {
      setFailure((error as Error).message);
    } finally {
      setOpening(false);
    }
  }

  const match = query.trim().toLocaleLowerCase();
  const filtered = items.filter(item => [item.title, item.name, item.description].some(
    value => value.toLocaleLowerCase().includes(match)));
  return <>
    <PageToolbar title="DSH 插件">
      <div className="page-search"><Search size={17}/><input aria-label="搜索 DSH 插件"
        placeholder="搜索插件名称或用途" value={query} onChange={e => setQuery(e.target.value)}/></div>
      <button className="icon-button" aria-label="刷新插件列表" title="刷新插件列表"
        disabled={loading || opening} onClick={reload}><RefreshCw size={16}/></button>
      <button className="primary" disabled={opening || loading} onClick={() => void manage()}>
        {opening ? <LoaderCircle className="spin" size={16}/> : <ExternalLink size={16}/>}
        {opening ? '正在打开…' : '管理 DSH 插件'}
      </button>
    </PageToolbar>
    {!active && <p className="muted">在「设置 → 执行引擎」切换到 DeepSeek Harness 后生效。</p>}
    {failure && <ErrorState message={failure} retry={reload}/>}
    {loading && <div className="loading" role="status"><LoaderCircle className="spin" size={16}/>正在读取 DSH 插件…</div>}
    {!loading && !failure && !filtered.length && <Empty icon={Plug} title={match ? '没有匹配的插件' : '还没有插件'}
      detail={match ? '换个名称或用途试试。' : '打开插件管理器，添加你需要的插件。'}/>}
    {!failure && <div className="resource-list" aria-busy={loading}>{filtered.map(item =>
      <article className="resource-card" key={item.name}>
        <div className="resource-symbol"><Plug size={20}/></div>
        <div className="resource-body">
          <strong>{item.title}</strong>
          {item.description && <p>{item.description}</p>}
          <small>{[item.title !== item.name && item.name, item.version && 'v' + item.version].filter(Boolean).join(' · ')}</small>
        </div>
        <span title={states[item.state]} aria-label={states[item.state]} role="img"
          className={item.state === 'unavailable' ? 'error-text' : 'muted'}>
          {item.state === 'enabled' ? <CircleCheck size={18}/> : item.state === 'disabled'
            ? <CircleMinus size={18}/> : <><CircleAlert size={16}/> 无法加载</>}
        </span>
      </article>)}</div>}
  </>;
}

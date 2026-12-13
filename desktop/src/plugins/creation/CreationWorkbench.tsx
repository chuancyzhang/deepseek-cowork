import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react';
import {ArrowLeft, Check, Columns2, LoaderCircle, MousePointer2, Palette, PanelRight, RefreshCw, RotateCcw, Sparkles, X} from 'lucide-react';
import {useWorkbench} from '../../host/Host';
import {useHostField} from '../../host/context';
import type {Plugin} from '../../types';
import PluginManager from '../PluginManager';
import {AppNameDialog} from '../AppLibrary';
import {isWorkbenchApp} from '../registry';
import {useApps} from '../useApps';
import {Appearance} from '../../management/Preferences';
import {CandidateView, previewPages, WorkbenchPreview} from './WorkbenchPreview';
import {useDesignLab} from './useDesignLab';
import {DesignNotebook, type Keep} from './DesignNotebook';
import {reviewDesign,noteVersion,practiceInstructions,designRequest, emptyPlan, sameExample, rememberResult, type Example} from './designPlan';
import type {WorkspaceView} from '../../Workspace';

const call = <T=any,>(method:string, params?:unknown) => window.cowork.call<T>(method,params);
export const creationScopes = ['整个界面','首页布局','侧栏导航','顶部工具栏','对话输入区','工作区','管理页面','主题'];
type PreviewState = {buttons?:string[];revision:number; plugin:Plugin|null; checking:boolean; error:string};
const emptyPreview:PreviewState = {revision:0,plugin:null,checking:false,error:''};
const defaultStatus = '设计会话单独保存。完整工作台可保存到「我的应用」。';

export default function CreationWorkbench({children}:{children:ReactNode}) {
  const c = useWorkbench();
  const {current,registry,creationTab:tab,setCreationTab:setTab,creationScope:scope,setCreationScope:setScope,selectedId} = c;
  const cid = current!.id;
  const apps=useApps();
  const [copying,setCopying]=useState(false);
  const editing=apps.list.find(a=>a.designId===cid);
  const [picking,setPicking] = useState(false);
  const [comparing,setComparing] = useState(false);
  const [busy,setBusy] = useState(false);
  const [failure,setFailure] = useState('');
  const [resolved,setResolved] = useState<any>(null);
  const [selectedTheme,setSelectedTheme] = useState<any>(null);
  const [candidate,setCandidate] = useState<any>(null);
  const [candidateName,setCandidateName] = useState('');
  const [hasInterface,setHasInterface] = useState(false);
  const [preview,setPreview] = useState(emptyPreview);
  const [extension,setExtension] = useState(0);
  const [previewPage,setPreviewPage] = useState('对话');
  const [status,setStatus] = useState(defaultStatus);
  const [lastTheme,setLastTheme] = useHostField<string>('plugin-state:cowork.creation:previous-theme','');
  const [activeTheme,setActiveTheme] = useState('');
  const [collapsed,setCollapsed]=useState(false);
  const [compactPanel,setCompactPanel]=useState(tab!=='design');
  const plan=c.workspaceView.creationPlan||emptyPlan;
  const alive = useRef(true),generation = useRef(0),candidateIdentity = useRef('');
  const localPlugin = c.pluginPreview;
  const plugin = localPlugin || preview.plugin;
  const designingApp=plugin&&isWorkbenchApp(plugin);
  const updateApp=localPlugin?undefined:editing;
  const selected = plugin?.contributes[extension] || plugin?.contributes[0];
  const [saved,setSaved]=useState<Plugin>();
  const savedHash=editing?.versions[0].hash;
  useEffect(()=>{
    if(!editing)return;
    let live=true;
    void apps.preview(editing.versions[0],editing).then(async value=>{
      if(live)setSaved(value);
      await apps.discard(value);
    }).catch(reason=>{if(live)setFailure('读取已保存的应用失败。'+reason.message);});
    return ()=>{live=false;};
  },[editing?.id,savedHash]);
  const activeWorkbench = saved&&saved.hash===savedHash
    ? registry.contributions(saved,'workbench','main')[0]
    : registry.resolve('workbench','main').find(item => !item.plugin.builtin);
  const activeToolbar = registry.resolve('toolbar','chat')[0]?.extension;
  const target=plugin?.hash || (candidate ? 'theme:'+candidate.preview.preview_id+':'+candidate.preview.revision :
    'active:'+activeTheme+':'+(activeWorkbench?.plugin.hash||registry.resolve('toolbar','chat')[0]?.plugin.hash||'builtin')+':'+practiceInstructions(plan));
  const mismatch=plan.cases.filter(item=>item.result?.target===target&&!item.result.ok).length;
  const confirmed=plan.rules.filter(r=>r.state==='confirmed'&&r.text.trim());
  const lab=useDesignLab(tab,next=>void selectTab(next));
  const [more,setMore]=useState(false);
  const [mute,setMute]=useHostField<boolean>('plugin-state:cowork.creation:mute',false);
  const repeated=confirmed.find((rule,i)=>confirmed.slice(0,i).some(x=>x.text.trim()===rule.text.trim()));
  const duplicate=repeated?'「'+repeated.text.trim().slice(0,50)+'」写了两次，放下一条就行。':'';
  const actions=localPlugin?[]:preview.buttons||[];
  const overlapping=actions.find((label,i)=>label.length>1&&actions.indexOf(label)<i);
  const missing=actions.length&&plan.cases.find(e=>e.button?.trim()&&!actions.includes(e.button.trim()));
  const tips=[duplicate,...reviewDesign(plan),
    missing?'首屏没找到「'+missing.button+'」。核对「'+missing.condition.slice(0,36)+'」是否还可以完成。':'',
    overlapping?'首屏有多个「'+overlapping+'」。如果用途相同，可以合并。不同用途可以分开命名。':'',...lab.tips];
  const nudge=!mute&&tips.find(t=>t&&!plan.ignored?.includes(t));
  const affected=nudge?plan.cases.filter(e=>e.condition.trim()&&(nudge.includes(e.condition.slice(0,36))||
    e.button&&nudge.includes(e.button))):[];
  const ready = Boolean(candidate || plugin);
  const session = {conversation_id:cid};
  const clearLocalPlugin = () => c.host.set(c.host.sessionKey('pluginPreview',cid),null);
  const enabled = () => alive.current && selectedId.current === cid;

  const receivePreview = useCallback((value:PreviewState) => {
    if (alive.current && selectedId.current === cid) setPreview(previous => value.revision >= previous.revision ? value : previous);
  },[cid,selectedId]);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    const session = {conversation_id:cid};
    const [themes,theme,generated] = await Promise.all([
      call('themes.list',session),call('themes.preview',session),call('creation.candidate',session),
    ]);
    const dark = themes.appearance.mode === 'dark' || themes.appearance.mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches;
    const active = await call('themes.resolve',{dark});
    if (!alive.current || request !== generation.current) return;
    setActiveTheme(themes.active);setResolved(active);setCandidate(theme.preview ? theme : null);setHasInterface(Boolean(generated.path));
    const id = theme.preview?.preview_id || '';
    if (id !== candidateIdentity.current) {
      candidateIdentity.current = id;setCandidateName(theme.preview?.name || '');
    }
  },[cid]);
  useEffect(() => {
    alive.current = true;
    const fail = (reason:Error) => {if (alive.current) setFailure(reason.message);};
    void refresh().catch(fail);
    const unsubscribe = window.cowork.onEvents(events => {
      for (const event of events) {
        if (event.event === 'creation_preview_changed' && event.conversation_id === cid) receivePreview(event.data);
      }
      if (events.some(event => event.event === 'appearance_changed' || event.conversation_id === cid &&
          event.event === 'runtime' && ['tool_result','final','error'].includes(event.data?.type))) void refresh().catch(fail);
    });
    void call<PreviewState>('creation.preview_state',{conversation_id:cid}).then(receivePreview).catch(fail);
    return () => {alive.current = false;generation.current++;unsubscribe();};
  },[cid,receivePreview,refresh]);
  useEffect(() => {
    setExtension(0);setComparing(false);setPicking(false);
    if (plugin) setStatus(defaultStatus);
    if (plugin?.contributes[0]?.kind === 'toolbar') setPreviewPage('对话');
  },[plugin?.hash]);
  useEffect(()=>{
    if(localPlugin) {setTab('design');setCollapsed(false);setCompactPanel(true);}
  },[localPlugin?.token]);

  async function perform(action:() => Promise<void>) {
    setBusy(true);setFailure('');
    try { await action(); }
    catch (reason) { if (enabled()) setFailure((reason as Error).message); }
    finally { if (enabled()) setBusy(false); }
  }
  async function tryPreview() {
    setFailure('');
    setStatus(defaultStatus);
    try { receivePreview(await call<PreviewState>('creation.preview',session)); }
    catch (reason) { if (enabled()) setFailure((reason as Error).message); }
  }
  async function selectTab(next:string) {
    if (next === 'design' && c.route!=='chat' && !await c.goRoute('chat'))return;
    if (enabled()) {setTab(next);setCollapsed(false);setCompactPanel(true);setPicking(false);}
  }
  async function discard() {
    await perform(async () => {
      if (localPlugin?.token) {
        await call('plugins.discard',{token:localPlugin.token});
        clearLocalPlugin();
      } else if (plugin) {
        await call('creation.preview_clear',{...session,hash:plugin.hash});
      } else if (candidate) {
        await call('themes.discard_preview',{...session,id:candidate.preview.preview_id,revision:candidate.preview.revision});
        await refresh();
      }
      if (enabled()) {
        setComparing(false);setStatus('候选已放弃，设计描述和生成文件已保留。');
      }
    });
  }
  async function apply() {
    await perform(async () => {
      if (mismatch && (await c.confirm('还有未通过的例子',mismatch+' 项检查不符合预期。可先在「验证」中核对，或继续应用当前候选。',['返回','仍然应用'])!==1||!enabled()))return;
      if (localPlugin) {
        await registry.apply(localPlugin,c.saves);
        clearLocalPlugin();
      } else if (plugin) {
        const exact = await call<Plugin>('creation.preview_use',{...session,hash:plugin.hash});
        try { await registry.apply(exact,c.saves); }
        catch (error) {
          void call('plugins.discard',{token:exact.token}).catch(reason => console.warn('creation_preview_release_failed',reason.message));
          throw error;
        }
        await call('creation.preview_clear',{...session,hash:plugin.hash});
      } else if (candidate) {
        await call('themes.commit_preview',{...session,id:candidate.preview.preview_id,revision:candidate.preview.revision,name:candidateName});
        setLastTheme(activeTheme);await refresh();
      }
      if (enabled()) {
        setComparing(false);setSelectedTheme(null);setStatus('已应用到日常工作台。');
      }
    });
  }
  async function saveApp(open:boolean,copyName?:string){
    if(!plugin||!designingApp||!enabled())return;
    if(!copyName&&mismatch&&(await c.confirm('还有未通过的例子',mismatch+' 项检查不符合预期，仍要保存吗？',['返回','仍然保存'])!==1||!enabled()))return;
    const exact=localPlugin||await call<Plugin>('creation.preview_use',{...session,hash:plugin.hash});
    try {
      await apps.save(exact,{open,name:copyName,target:copyName?undefined:updateApp,designId:copyName||localPlugin?undefined:cid});
    }catch(reason){
      if(!localPlugin)await call('plugins.discard',{token:exact.token});
      throw reason;
    }
    if(localPlugin)clearLocalPlugin();
    else await call('creation.preview_clear',{...session,hash:plugin.hash});
    if(enabled()){
      setComparing(false);
      setStatus('已保存「'+(copyName||updateApp?.name||plugin.name)+'」。退出创造后可从左侧「我的应用」打开。');
    }
  }
  function seed(text:string, region=scope) {
    void perform(async()=>{
      if(c.route!=='chat'&&!await c.goRoute('chat'))return;
      if(!enabled())return;
      const existing=c.draftRef.current.text;
      if(existing.trim()&& !existing.endsWith(text) &&
        (await c.confirm('保留输入并追加请求？','已有文字和附件会保留，新请求会加到输入框末尾。可以修改后再发送。',['取消','追加请求'])!==1||!enabled()))return;
      const draft=c.draftRef.current.text;
      if(!draft.endsWith(text))c.setDraft(draft.trim()?draft+'\n\n'+text:text);
      setScope(region);setTab('design');setCompactPanel(false);
      setStatus('已填入请求。请核对内容，修改后发送。');
      await c.saveDraft(cid);
      if(enabled())requestAnimationFrame(()=>{if(enabled())c.composer.current?.focus();});
    });
  }
  function restart(keep:Keep){
    void perform(async()=>{
      await c.saveDraft(cid);await c.saveView(cid);
      if(!enabled())return;
      const result=await call<{conversation_id:string}>('creation.prepare',{...session,restart:true,keep});
      await c.refreshList();
      if(enabled()){
        // Reopening the old work should lead to its notes, not to the restart confirmation.
        setTab('idea');
        await c.switchConversation(result.conversation_id);
      }
    });
  }
  function previewPrevious(id:string){
    void perform(async()=>{
      if(localPlugin)throw new Error('请先应用或放弃正在预览的本地插件。');
      const former=await call<Plugin>('plugins.rollback_preview',{id});
      if(!enabled()){await call('plugins.discard',{token:former.token});return;}
      c.setPluginPreview(former);
    });
  }
  function restoreTheme(){
    void perform(async()=>{
      if(await c.confirm('恢复上次应用前的主题？','只切换当前主题，不更改界面插件、工作内容和设计候选。',['取消','恢复主题'])!==1||!enabled())return;
      await call('themes.activate',{id:lastTheme});
      setLastTheme(activeTheme);
      if(enabled()){setStatus('主题已恢复。');await refresh();}
    });
  }
  function runExample(item:Example){
    void perform(async()=>{
      const result=await call<{ok:boolean;hash:string;error:string}>('creation.check',{
        ...session,hash:target,button:item.button?.trim(),text:item.expected.trim(),
      });
      if(!enabled()||result.hash!==target)return;
      const latest=c.host.get<WorkspaceView>(c.host.sessionKey('workspaceView',cid)).creationPlan;
      const current=latest?.cases.find(row=>sameExample(row,item));
      if(!latest||!current)return;
      const next=rememberResult(current,{target,ok:result.ok,method:'click',detail:result.ok?'点击后出现预期文字':result.error});
      c.changeWorkspace({creationPlan:{...latest,cases:latest.cases.map(row=>row.id===item.id?next:row)}});
    });
  }
  async function recover() {
    await perform(async () => {
      if (await c.confirm('恢复界面？','恢复内置工作台和上次应用前的主题，启动时回到聊天首页。我的应用、历史版本、对话和设计草稿都会保留。',['取消','恢复界面']) !== 1 || !enabled()) return;
      await apps.recover();
      if (lastTheme) await call('themes.activate',{id:lastTheme});
      if (enabled()) {
        setSelectedTheme(null);setComparing(false);await refresh();
        setStatus('界面已恢复，可继续修改设计。');
      }
    });
  }
  function pick(region:string) {
    setScope(region);setPicking(false);setTab('design');setStatus('已选中'+region+'，在输入框描述修改要求。');
    setCompactPanel(false);
    requestAnimationFrame(()=>{if(enabled())c.composer.current?.focus();});
  }
  const theme = tab === 'themes' ? selectedTheme || resolved : !plugin && !comparing ? candidate?.resolved || resolved : resolved;
  const showCandidate = tab !== 'themes' && selected && !comparing;
  const original = selected && registry.resolve(selected.kind,selected.target).find(item => !item.plugin.builtin);
  const alternate = tab === 'themes' || !plugin && candidate && !comparing ? undefined : original || activeWorkbench;
  const shown = showCandidate ? {plugin:plugin!,extension:selected} : alternate;
  const toolbar = shown?.extension.kind === 'toolbar';
  const external = shown && !toolbar;
  const locked = busy || registry.switching;
  const previewError = tab === 'design' && preview.error;
  const panelOpen=compactPanel&&!collapsed;
  const notebook=!['design','themes','plugins'].includes(tab);
  const togglePanel=()=>{
    if(matchMedia('(max-width: 800px)').matches){setCollapsed(false);setCompactPanel(!panelOpen);}
    else setCollapsed(!collapsed);
  };
  const simplify=()=>seed([designRequest(plan,'simplify'),nudge?'重点核对：'+nudge:'',
    editing?'正在修改「'+editing.name+'」，已保存 '+editing.versions.length+' 个版本。优先考虑旧入口和使用习惯。':'',
    actions.length?'预览首屏的操作名称（仅供核对）：'+JSON.stringify([...new Set(actions)].slice(0,30)):''].filter(Boolean).join('\n'));
  return <div className={'creation-workbench'+(panelOpen?' panel-open':'')+(collapsed?' panel-closed':'')}>
    <header className="creation-header"><div><Sparkles size={18}/><strong>创造模式</strong>{editing&&<span className="editing-app-name" title={editing.name}>{editing.name}</span>}</div><div>
      <button className="secondary creation-panel-toggle" onClick={togglePanel}><PanelRight size={15}/>
        <span className="creation-narrow">{panelOpen?'返回对话':ready?'查看候选':'查看预览'}</span>
        <span className="creation-wide">{collapsed?'展开预览':'收起预览'}</span>
      </button>
      <button className="secondary" disabled={locked} onClick={() => void perform(c.exitCreation)}><ArrowLeft size={15}/>退出创造</button>
    </div></header>
    <div className="creation-layout">
      <section className="creation-chat" aria-label="设计对话">
        <div className="creation-design-controls">
          <label>修改范围<select aria-label="修改范围" value={scope} disabled={c.active} onChange={event=>setScope(event.target.value)}>
            {creationScopes.map(value=><option key={value}>{value}</option>)}
          </select></label>
          <div className="button-row">
            <button onClick={()=>void selectTab('options')}><Columns2 size={14}/>探索方案</button>
            <button disabled={locked||c.active} onClick={simplify}><Sparkles size={14}/>整体优化</button>
            <button onClick={()=>void selectTab('restart')}><RotateCcw size={14}/>重新开始</button>
            <button disabled={locked||c.active} onClick={()=>seed('设计一个柔和、适合长时间阅读的主题。先生成候选供我预览。','主题')}>
              <Palette size={14}/>AI 主题</button>
          </div>
        </div>
        {nudge&&<div className="creation-suggestion"><div><span>{nudge}</span>
          <details><summary>影响和恢复方式</summary>
            <p>{affected.length?'需要复查 '+affected.length+' 个相关例子。':'先在预览中检查操作入口和原有结果。'}
              {repeated&&nudge===duplicate?'合并只调整笔记，可从「版本」恢复。':editing?'保存前不改变现有应用。保存后可从「历史版本」恢复。':'拟请求不会更改原版，试过后再决定是否保存。'}</p>
            {!!plan.cases.length&&<button onClick={()=>void selectTab('checks')}>查看验证例子</button>}
          </details></div>
          {repeated&&nudge===duplicate?<button disabled={locked||c.active} onClick={()=>c.changeWorkspace({creationPlan:{...plan,
            versions:[noteVersion(plan),...plan.versions||[]],rules:plan.rules.map(r=>r===repeated?{...r,state:'dropped'}:r)}})}>合并重复要求</button>:
            <button disabled={locked||c.active} onClick={simplify}>帮我理顺</button>}
          <button onClick={()=>setMute(true)}>关闭建议</button>
          <button className="icon-button" aria-label="暂不提醒" onClick={()=>lab.ignore(nudge)}><X size={14}/></button>
        </div>}
        <div className="creation-assistant">{children}</div>
      </section>
      <aside className="creation-tools" aria-label="创造工具">
        <nav className="creation-tabs" aria-label="创造工具类型">
          {[['design','预览'],['idea','想法'],['checks','验证'],['versions','版本']].map(([id,label]) =>
            <button key={id} aria-pressed={tab === id} onClick={() => void selectTab(id)}>{label}
              {id==='checks'&&mismatch>0&&<span aria-label={mismatch+' 项不符合预期'}>{mismatch}</span>}
              {id==='design'&&tab!=='design'&&ready&&<span>有候选</span>}
            </button>)}
          <button aria-expanded={more} onClick={()=>setMore(!more)}>更多工具</button>
          {(more||tab==='themes'||tab==='plugins')&&<>
            <button aria-pressed={tab==='themes'} onClick={()=>void selectTab('themes')}>主题</button>
            <button aria-pressed={tab==='plugins'} onClick={()=>void selectTab('plugins')}>插件</button>
          </>}
        </nav>
        {(failure || previewError) && <div className="creation-error" role="alert">
          <p>{failure || previewError}</p>
          {previewError && plugin && <small>仍显示上一可用版本。</small>}
          {previewError ? <button className="secondary" disabled={preview.checking || locked} onClick={() => void tryPreview()}>重新试跑</button>
            : <button className="secondary" onClick={() => void perform(refresh)}>重新读取</button>}
        </div>}
        {preview.checking && <div className="creation-generated" role="status"><LoaderCircle size={14} className="spin"/>正在试跑新版本…</div>}
        <section className="creation-canvas" aria-label="界面设计预览" hidden={tab!=='design'&&tab!=='themes'}>
        <div className="creation-preview-toolbar"><span>{showCandidate || !comparing && tab === 'design' && candidate ? '候选预览' : editing&&external?'已保存的版本':'工作台预览'}</span><div>
          {showCandidate && plugin!.contributes.length > 1 && <select aria-label="候选预览区域" value={extension}
            onChange={event => setExtension(Number(event.target.value))}>
            {plugin!.contributes.map((item,i) => <option value={i} key={item.id}>{item.title || item.target}</option>)}
          </select>}
          {!external && previewPages.map(([page,label]) => <button key={page} aria-pressed={previewPage === page}
            onClick={() => setPreviewPage(page)}>{label}</button>)}
        </div></div>
        <div className="creation-preview-content">
          {external ? <CandidateView plugin={shown.plugin} extension={shown.extension} theme={theme} mode={c.theme}/>
            : <WorkbenchPreview theme={theme} page={previewPage} scope={scope} picking={picking} pick={pick}
                toolbar={toolbar ? shown.extension : activeToolbar} changePage={setPreviewPage}/>}
        </div>
        <div className="creation-canvas-footer"><span>示例内容</span>
          {!external && tab==='design'&&<button aria-pressed={picking} disabled={c.active} onClick={()=>setPicking(!picking)}>
            <MousePointer2 size={14}/>{picking?'点击预览中的区域':'选择界面区域'}</button>}
          <button disabled={locked} onClick={() => void recover()}><RefreshCw size={14}/>恢复界面</button>
        </div>
        </section>
        {ready && tab === 'design' && <section className="creation-candidate">
          <div className="creation-candidate-heading"><strong>{plugin ? (designingApp&&updateApp?.name)||plugin.name : candidate.preview.name}</strong>
            <span>{plugin && !localPlugin ? '试跑通过' : '仅预览'}</span></div>
          {!plugin && <label>主题名称<input aria-label="候选主题名称" value={candidateName} onChange={event => setCandidateName(event.target.value)}/></label>}
          <div className="button-row">
            <button className="secondary" onClick={() => setComparing(!comparing)}>{comparing ? '回到候选' : editing?'对照已保存版本':'对照当前界面'}</button>
            {designingApp&&<button className="secondary" disabled={locked} onClick={()=>{
              setCompactPanel(false);requestAnimationFrame(()=>c.composer.current?.focus());
            }}>继续调整</button>}
            <button className="secondary" disabled={locked || preview.checking} onClick={() => void discard()}>放弃</button>
            {designingApp?<><button className="secondary" disabled={locked||comparing||preview.checking}
              onClick={()=>updateApp?setCopying(true):void perform(()=>saveApp(false))}>{updateApp?'另存为新应用':'保存为应用'}</button>
              <button className="primary" disabled={locked||comparing||preview.checking} onClick={()=>void perform(()=>saveApp(!updateApp))}>
                {locked?<LoaderCircle size={14} className="spin"/>:<Check size={14}/>}{updateApp?'保存更新':'保存并打开'}
              </button></>:<button className="primary" disabled={locked || preview.checking || comparing || !plugin && !candidateName.trim()} onClick={() => void apply()}>
              {locked ? <LoaderCircle size={14} className="spin"/> : <Check size={14}/>}应用
            </button>}
          </div>
          {copying&&updateApp&&<AppNameDialog title="另存为新应用" initial={updateApp.name.slice(0,75)+' 副本'} submit="保存" onClose={()=>setCopying(false)} onSave={name=>saveApp(false,name)}/>}
        </section>}
        {tab === 'design' && hasInterface && !plugin && !preview.checking && !previewError && <div className="creation-generated">
          <button className="secondary" disabled={locked} onClick={() => void tryPreview()}>试跑已有候选</button>
        </div>}
        {notebook&&<DesignNotebook key={tab} tab={tab} extra={<>{lab.content}
          {tab==='idea'&&<label className="studio-row"><input type="checkbox" checked={!mute} onChange={e=>setMute(!e.target.checked)}/>在创造模式中提示重复和冲突</label>}</>} busy={locked||lab.busy||preview.checking} target={target}
          previewHash={localPlugin?undefined:preview.plugin?.hash} previousTheme={lastTheme}
          onTry={runExample} onDraft={text=>seed(text)} onRestart={restart} onTheme={restoreTheme}
          onPreview={previewPrevious} onTab={next=>void selectTab(next)}/>}
        {tab === 'themes' && <div className="creation-management">
          <Appearance settings={c.settings} updateSettings={c.setSettings} onError={setStatus} onDirty={()=>{}} confirm={c.confirm} kind="appearance"
            previewChanged={setSelectedTheme} applied={setLastTheme}/>
        </div>}
        {tab === 'plugins' && <div className="creation-management"><PluginManager/></div>}
      </aside>
    </div>
    <div className="creation-tools-footer" role="status">{status}</div>
  </div>;
}

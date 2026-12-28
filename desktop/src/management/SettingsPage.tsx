import {useWorkbench} from '../host/Host';
import PluginManager from '../plugins/PluginManager';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useHostField } from '../host/context';
import Preferences, { Jobs } from './Preferences';
import SystemSettings from './SystemSettings';
import Updates from './Updates';
import SettingsSearch from './SettingsSearch';
import { resolveSettingsRoute, sections, type DiagnosticTab, type SettingTarget } from './settingsCatalog';
import { SettingsExitContext, type ExitCheck } from './settingsExit';

type Props = Omit<React.ComponentProps<typeof Preferences>,'kind'> & {
  openEnterpriseAccount:()=>Promise<boolean>; pageId: string; selectPage:(page:string)=>void; leave: ExitCheck;
  exitSlot:React.MutableRefObject<ExitCheck|null>;
  openConversation:(id:string)=>void;
};

function Diagnostics({tab, select, ...common}: Pick<Props,'onDirty'|'onError'|'confirm'> & {
  tab:DiagnosticTab; select:(next:DiagnosticTab)=>void;
}) {
  const [visited,setVisited]=useState<DiagnosticTab[]>([tab]);
  useEffect(()=>{setVisited(previous=>previous.includes(tab)?previous:[...previous,tab]);},[tab]);
  return <div className="settings-diagnostics"><header><h2>诊断与日志</h2>
    <div className="segmented" role="group" aria-label="诊断视图">{(['jobs','logs'] as const).map(key=>
      <button key={key} aria-pressed={tab===key} className={tab===key?'selected':''}
        onClick={()=>select(key)}>{key==='jobs'?'后台操作':'运行日志'}</button>)}</div></header>
    {(tab==='jobs'||visited.includes('jobs')) && <section hidden={tab!=='jobs'} aria-label="后台操作"><Jobs onError={common.onError}/></section>}
    {(tab==='logs'||visited.includes('logs')) && <section hidden={tab!=='logs'} aria-label="运行日志"><SystemSettings kind="logs" {...common}/></section>}
  </div>;
}

function findAnchor(root:HTMLElement|null, key?:string) {
  if (!key) return null;
  return Array.from(root?.querySelectorAll<HTMLElement>('[data-setting-anchor]') || []).find(
    node=>node.dataset.settingAnchor===key && !node.closest('[hidden]')) || null;
}
function focusTarget(node:HTMLElement) {
  const disclosure=node.closest('details');
  if(disclosure) disclosure.open=true;
  const control=node.matches('input,select,button,textarea')?node:node.querySelector<HTMLElement>('input,select,button,textarea');
  (control || node).focus({preventScroll:true});
  node.scrollIntoView({block:'nearest'});
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches)
    node.animate([{outline:'2px solid var(--muted)'},{outline:'2px solid transparent'}],{duration:950});
}

export default function SettingsPage({pageId, selectPage, leave, exitSlot, openEnterpriseAccount, openConversation, ...props}:Props) {
  const [last,setLast]=useHostField<DiagnosticTab>('management:settings:diagnostics',()=>localStorage.getItem('management:settings:diagnostics')==='logs'?'logs':'jobs');
  const {page,subTab}=resolveSettingsRoute(pageId,last);
  const [revision,setRevision]=useState(0), [pending,setPending]=useState<SettingTarget|null>(null);
  const content=useRef<HTMLDivElement>(null), navigation=useRef(0);
  useEffect(()=>{
    localStorage.setItem('management:tab:settings',page);
    if(subTab) localStorage.setItem('management:settings:diagnostics',subTab);
  },[page,subTab]);
  const isLegacy=pageId==='logs'||pageId==='jobs';
  useEffect(()=>{
    if(isLegacy){setLast(pageId);selectPage('diagnostics');}
  },[isLegacy,pageId,setLast,selectPage]);
  useLayoutEffect(()=>{
    const root=content.current;
    if(!pending || !root) return;
    if(pending.page!==page){setPending(null);return;}
    if(!pending.anchor){root.scrollTop=0;root.focus({preventScroll:true});setPending(null);return;}
    function locate() {
      const node=findAnchor(root,pending?.anchor);
      if(node) focusTarget(node);
      if(node || !root?.querySelector('[data-setting-loading]')) {
        setPending(null);
        return true;
      }
      return false;
    }
    if(locate()) return;
    const observer=new MutationObserver(()=>{if(locate())observer.disconnect();});
    function cancelOnInteraction(event:Event) {
      const retry = root?.querySelector('[data-setting-loading] [data-setting-retry]');
      if (retry && (retry.contains(event.target as Node) || (event instanceof KeyboardEvent && event.key === 'Tab'))) return;
      observer.disconnect();
      setPending(null);
    }
    observer.observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
    const interactions = new AbortController();
    for (const event of ['pointerdown','keydown','input']) {
      document.addEventListener(event,cancelOnInteraction,{capture:true,signal:interactions.signal});
    }
    return ()=>{
      observer.disconnect();
      interactions.abort();
    };
  },[pending,page,revision,subTab]);
  const workbench=useWorkbench();
  async function navigate(target:SettingTarget) {
    if(target.page==='connections') {
      if(!await workbench.goRoute('capabilities'))return false;
      workbench.host.set('management:tab:capabilities','connections');
      return true;
    }
    const request=++navigation.current;
    if(target.page==='enterprise') return openEnterpriseAccount();
    const samePage=target.page===page;
    setPending(null);
    if(samePage && !target.anchor && !exitSlot.current && (!target.subTab || target.subTab===subTab)) return true;
    const visible=samePage && findAnchor(content.current,target.anchor);
    if(visible && (!target.subTab || target.subTab===subTab)){focusTarget(visible);return true;}
    const resetSubview=samePage && Boolean(exitSlot.current);
    if((!samePage || resetSubview) && !await leave()) return false;
    if(request!==navigation.current)return false;
    if(resetSubview)setRevision(v=>v+1);
    if(target.subTab)setLast(target.subTab);
    selectPage(target.page);setPending(target);
    return true;
  }
  return <SettingsExitContext.Provider value={exitSlot}><div className="settings-shell">
    <SettingsSearch navigate={navigate}/>
    <div className="settings-compact"><label>当前页面<select value={page} onChange={e=>void navigate({page:e.target.value})}>
      {sections.map(s=><optgroup key={s.label} label={s.label}>{s.pages.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>)}
    </select></label></div>
    <div className="settings-layout"><nav className="management-nav settings-nav" aria-label="设置">{sections.map((section,i)=>
      <div key={section.label} role="group" aria-label={section.label}>
        {i<3 && <span className="settings-group-label">{section.label}</span>}
        {section.pages.map(({id,label,icon:Icon})=><button key={id} aria-current={page===id?'page':undefined}
          className={page===id?'selected':''} onClick={()=>void navigate({page:id})}><Icon size={16}/>{label}</button>)}
      </div>)}</nav>
      <div ref={content} className="management-content settings-content" tabIndex={-1} aria-label="设置内容">
        {page==='diagnostics'?<Diagnostics tab={subTab || 'jobs'} select={next=>void navigate({page,subTab:next})} {...props}/>
          :page==='extensions'?<PluginManager/>
          :page==='update'?<Updates/>
          :['preferences','im','storage','memory','engine'].includes(page)?<SystemSettings key={page} kind={page} {...props} openModels={()=>void navigate({page:'models'})}/>
          :<Preferences key={page+revision} kind={page} {...props}/>}
      </div>
    </div>
  </div></SettingsExitContext.Provider>;
}

import {useState,useSyncExternalStore} from 'react';
import {X,RefreshCw,Code2} from 'lucide-react';
import Dialog from '../Dialog';
import ProjectDialog from '../ProjectDialog';
import ThemePreview from '../ThemePreview';
import {useHostField} from './context';
import {useWorkbench} from './Host';
import PluginFrame from '../plugins/PluginFrame';
import {CandidateView} from '../plugins/creation/WorkbenchPreview';
import {CandidateProbes,CommandServices} from '../plugins/PluginSlot';
import type {Plugin} from '../types';
import {useApps} from '../plugins/useApps';
import {isWorkbenchApp} from '../plugins/registry';
import PluginMenu from '../plugins/PluginMenu';
const call=<T=any,>(method:string,params?:unknown)=>window.cowork.call<T>(method,params);
export default function HostRecovery(){
  const c=useWorkbench(),{registry,host,saves,ask,setAsk,notice,setNotice,pluginPreview,setPluginPreview,error}=c;
  const apps=useApps();
  useSyncExternalStore(registry.subscribe,registry.snapshot);
  const [open,setOpen]=useHostField('host:recoveryOpen',false),[failure,setFailure]=useHostField('host:failure','');
  const [pending]=useHostField('query:pending',false),[index,setIndex]=useState(0),[previewReady,setPreviewReady]=useState(false);
  async function closePreview(){if(registry.switching)return;const token=pluginPreview?.token;setPluginPreview(null);setIndex(0);if(token)await call('plugins.discard',{token});}
  return <>
    <CandidateProbes/><CommandServices/><PluginMenu/>
    {!c.loading && !c.creationOpen && !apps.active && registry.resolve('workbench','main').some(item=>!item.plugin.builtin) && registry.inventory.modes?.some(item=>item.mode==='creation'&&item.enabled) && <button className="host-creation-toggle" onClick={()=>void apps.run(()=>apps.design(apps.active))}>创造模式</button>}
    <button className="host-recovery-toggle" aria-label="界面恢复与诊断" title="界面恢复与诊断" onClick={()=>setOpen(true)}><RefreshCw size={14}/></button>
    {pending&&<div className="query-pending" role="status">正在同步历史记录…</div>}
    {notice&&<div className="notice host-notice" role="status"><span>{typeof notice==='string'?notice:notice.text}</span>
      {typeof notice!=='string'&&<button className="text-link" onClick={()=>{setNotice('');void c.switchConversation(notice.conversationId).catch(reason=>error(reason.message));}}>前往查看</button>}
      <button className="icon-button" aria-label="关闭提示" onClick={()=>setNotice('')}><X size={15}/></button></div>}
    {failure&&<div className="service-error host-error" role="alert"><span>{failure}</span><button onClick={()=>setOpen(true)}>界面恢复</button><button onClick={()=>setFailure('')}>关闭提示</button></div>}
    {ask&&<Dialog title={ask.title} onClose={()=>{setAsk(null);ask.resolve(0);}}><p>{ask.detail}</p><div className="button-row">{ask.choices.map((choice,index)=><button key={choice} autoFocus={index===0} className={index===ask.choices.length-1?'primary':'secondary'} onClick={()=>{setAsk(null);ask.resolve(index);}}>{choice}</button>)}</div></Dialog>}
    {c.projectDialog && <ProjectDialog root={c.settings?.project_workspace_root}
      project={c.projectDialog.kind === 'edit' ? c.projectDialog.project : undefined}
      confirm={c.confirm} onClose={() => c.setProjectDialog(null)} onSave={c.saveProject}/>}
    {c.themePreview&&<ThemePreview candidate={c.themePreview} close={()=>c.setThemePreview(null)} changed={async()=>{const value=await call('themes.preview');c.setThemeCandidate(value.preview);}}/>}
    {open&&<Dialog title="界面恢复与诊断" onClose={()=>setOpen(false)}><p>恢复将停用自定义界面插件，并改为启动时打开聊天首页。我的应用、历史版本、聊天和草稿都会保留。</p>{c.creationOpen&&c.current?.meta.creation_session&&<button className="secondary" onClick={()=>void c.exitCreation().then(()=>setOpen(false)).catch(reason=>error(reason.message))}>退出创造模式</button>}{apps.active&&<button className="secondary" onClick={()=>void apps.back().then(()=>setOpen(false)).catch(reason=>error(reason.message))}>仅返回 Cowork</button>}<div className="button-row"><button className="secondary" onClick={()=>void call('app.logs')}>查看诊断日志</button><button className="primary" disabled={registry.switching} onClick={()=>void apps.recover().then(()=>{setFailure('');setOpen(false);}).catch(reason=>error(reason.message))}>恢复内置界面</button></div>{registry.inventory.plugins.filter(plugin=>!plugin.builtin&&plugin.enabled).map(plugin=><div className="recovery-plugin" key={plugin.id}><span>{plugin.name}</span><button className="secondary" onClick={()=>void registry.disable(plugin.id,saves).catch(reason=>error(reason.message))}>停用</button></div>)}</Dialog>}
    {pluginPreview&&!(c.creationOpen&&c.current?.meta.creation_session&&registry.inventory.modes?.some(item=>item.mode==='creation'&&item.enabled))&&<div className="modal-backdrop"><div className="modal preview-modal"><div className="section-heading"><div><h2>{pluginPreview.name}</h2><p>v{pluginPreview.version} · 独立预览使用示例内容</p></div><button className="icon-button" disabled={registry.switching} aria-label="取消预览" onClick={()=>void closePreview()}><X size={18}/></button></div>
      <label>预览区域 <select value={index} disabled={registry.switching} onChange={event=>setIndex(Number(event.target.value))}>{pluginPreview.contributes.map((extension,i)=><option key={extension.id} value={i}>{extension.title||extension.target} · {extension.kind}</option>)}</select></label>
      <div className="preview-frame">{pluginPreview.contributes[0].kind === 'toolbar' ?
        <CandidateView plugin={pluginPreview} extension={pluginPreview.contributes[0]} mode={c.theme}/> :
        <PluginFrame key={`${pluginPreview.hash}/${index}`} plugin={pluginPreview} extension={pluginPreview.contributes[index]||pluginPreview.contributes[0]} scope={{extensionId:pluginPreview.contributes[index]?.id||'preview'}} mode="preview"/>}</div>
      <div className="button-row"><button className="secondary" disabled={registry.switching} onClick={()=>void closePreview()}>取消</button>{isWorkbenchApp(pluginPreview)&&<button className="secondary" disabled={registry.switching} onClick={()=>void apps.save(pluginPreview,{}).then(()=>{setPluginPreview(null);setIndex(0);setNotice('已保存到我的应用。');}).catch(reason=>error(reason.message))}>保存为应用</button>}<button className="primary" disabled={registry.switching} onClick={()=>{const cid=c.selectedId.current;void (isWorkbenchApp(pluginPreview)?apps.save(pluginPreview,{open:true}):registry.apply(pluginPreview,saves)).then(()=>{host.set(host.sessionKey('pluginPreview',cid),null);setIndex(0);}).catch(reason=>error(reason.message));}}>{registry.switching?'正在加载候选界面…':isWorkbenchApp(pluginPreview)?'保存并打开':'应用这个版本'}</button></div>
    </div></div>}
  </>;
}

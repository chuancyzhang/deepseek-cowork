import {BrandLabel} from '../branding';
import {useEffect, useState} from 'react';
import {LoaderCircle, X} from 'lucide-react';
import {useHost, useHostField} from '../host/context';
import {receiveUpdate, type FooterUpdate, type UpdateState} from '../host/updates';
import {rpc} from '../managementApi';

const sources:Record<string,string>={github:'GitHub',public:'公共更新源',enterprise:'企业中心',local:'本地安装包',test:'企业测试包'};
const installLabel=(state:UpdateState)=>state.reinstall?'重启并重新安装':'重启并更新';
const install=()=>rpc('settings.action',{page:'update',action:'update.install'});

export const updateLabels:Record<FooterUpdate,string> = {
  ready:'更新已就绪', download:'正在下载更新', validate:'正在校验更新包', preparing:'正在准备安装',
  cancelling:'正在取消准备', committing:'正在保存并退出应用', failed:'更新准备失败',
  installFailed:'安装准备失败', cleanupFailed:'取消准备失败', recovery:'上次更新尚未完成',
};

function useUpdateActions() {
  const host=useHost();
  const [failure,setFailure]=useState(''),[requesting,setRequesting]=useState(false);
  async function action(method:string,params?:Record<string,unknown>) {
    setRequesting(true);setFailure('');
    if(method==='updates.check')host.set('updates:manualCheck',true);
    try {
      if(method==='update.install') await install();
      else receiveUpdate(host,await rpc<UpdateState>(method,params));
    } catch(error) {
      if(method==='updates.check')host.set('updates:manualCheck',false);
      setFailure((error as Error).message);
    } finally {setRequesting(false);}
  }
  return {action,failure,requesting,setFailure};
}

export function UpdateMenuContent({state,kind,onDetails}:{
  state:UpdateState;kind:FooterUpdate;onDetails:()=>void;
}) {
  const {action,failure,requesting}=useUpdateActions();
  const progress=kind==='download'||kind==='validate';
  const title=kind==='ready'?state.version+(state.test_id?' · 测试包 '+state.test_id:'')+' 已就绪':updateLabels[kind];
  const reason=kind==='recovery'?state.recovery_message:kind==='failed'?(state.error || state.message):
    kind==='installFailed'||kind==='cleanupFailed'?state.install?.error:'';
  const button=(label:string,method:string,primary=false)=><button role="menuitem" className={primary?'primary':undefined}
    disabled={requesting} onClick={()=>void action(method)}>{label}</button>;
  return <>
    <div className="update-menu-heading"><strong role="status">{title}</strong>
      {kind==='ready'&&<button role="menuitem" className="icon-button" aria-label="本次运行隐藏此版本提醒" title="本次运行隐藏此版本提醒"
        disabled={requesting} onClick={()=>void action('updates.dismiss',{identity:state.identity})}><X size={14}/></button>}</div>
    {progress&&<>{(state.version||state.percent>=0)&&<p>{[state.version,state.percent>=0?state.percent+'%':''].filter(Boolean).join(' · ')}</p>}
      <progress aria-label={title} max={100} value={state.percent>=0?state.percent:undefined}/>
      {button(kind==='download'?'取消下载':'取消校验','updates.cancel')}</>}
    {reason&&<p>{reason}</p>}
    {kind==='ready'&&button(installLabel(state),'update.install',true)}
    {kind==='preparing'&&state.can_cancel_install&&button('取消准备','updates.cancel')}
    {kind==='cleanupFailed'&&button('重试取消','updates.cancel')}
    {kind==='installFailed'&&state.can_install&&button('重试安装','update.install',true)}
    {kind==='failed'&&state.source!=='local'&&state.source!=='test'&&button('重新检查更新','updates.check')}
    <button role="menuitem" onClick={onDetails}>{kind==='recovery'?'查看恢复步骤':'更新详情'}</button>
    {failure&&<p role="alert">{failure}</p>}
  </>;
}

export default function Updates() {
  const [state]=useHostField<UpdateState|null>('updates',null);
  const {action,failure,requesting,setFailure}=useUpdateActions();
  const [showLink,setShowLink]=useState(false),[link,setLink]=useState('');
  useEffect(()=>{
    if(state?.ready&&state.source==='test'){setLink('');setShowLink(false);}
  },[state?.ready,state?.source,state?.identity]);
  if(!state)return <div className="loading"><LoaderCircle className="spin"/>正在读取更新状态…<button onClick={()=>void action('updates.get')}>重试</button>{failure&&<p role="alert">{failure}</p>}</div>;
  if(state.recovery_message)return <div className="update-settings"><section className="settings-section">
    <h3>上次更新尚未完成</h3><p role="status">{state.recovery_message}</p>
    {!!state.interrupted_ids?.length&&<button className="primary" disabled={requesting}
      onClick={()=>void action('updates.end_interrupted',{ids:state.interrupted_ids})}>我已重新解压完整包，结束旧更新</button>}
    {failure&&<p className="inline-error" role="alert">{failure}</p>}
  </section></div>;
  const packageInfo=state.package_kind&&state.package_size?
    (state.package_kind==='incremental'?'增量更新':'完整包')+' · '+(state.package_size/1000000).toLocaleString('zh-CN',{maximumFractionDigits:2})+' MB':'';
  const installing=['planning','installing'].includes(state.phase);
  const preparing=!!state.install&&['preparing','ready','cancelling','cleanup_failed'].includes(state.install.phase);
  return <div className="update-settings">
    <section className="settings-section"><h3><BrandLabel/></h3><p className="muted">当前版本 {state.current_version}</p>
      <div className="button-row"><button className={state.ready||showLink?'secondary':'primary'} disabled={requesting||state.busy||installing} onClick={()=>void action('updates.check')}>检查更新</button>
        <button className="secondary" disabled={requesting||installing||!state.packaged} onClick={async()=>{try{const path=await rpc('dialog.choose',{kind:'update'});if(path)await action('updates.local',{path});}catch(error){setFailure((error as Error).message);}}}>选择本地安装包</button>
        {state.enterprise&&state.packaged&&<button className="secondary" aria-expanded={showLink} disabled={requesting||installing||state.busy}
          onClick={()=>setShowLink(!showLink)}>使用测试链接</button>}
        {(state.can_cancel_install||state.busy&&!installing||state.install?.phase==='cleanup_failed')&&<button className="secondary" disabled={requesting} onClick={()=>void action('updates.cancel')}>取消准备</button>}</div>
      {showLink&&state.enterprise&&state.packaged&&<form className="button-row" style={{marginTop:12}} onSubmit={event=>{
        event.preventDefault();
        if(link.trim()&&!requesting&&!state.busy&&!installing)void action('updates.test_link',{url:link.trim()});
      }}>
        <input autoFocus autoComplete="off" spellCheck={false} aria-label="企业测试链接" placeholder="粘贴企业测试链接"
          style={{flex:'1 1 240px',minWidth:0}} value={link} disabled={requesting||installing||state.busy} onChange={event=>setLink(event.target.value)}/>
        <button type="submit" className={state.ready?'secondary':'primary'} disabled={!link.trim()||requesting||state.busy||installing}>下载安装包</button>
      </form>}
      {!state.packaged&&<p className="muted">开发运行可以检查版本，请在完整 Windows 安装包中进行更新。</p>}
    </section>
    <section className="settings-section" aria-live="polite">
      {state.version&&<h3>{state.version}{state.reinstall?' · 重新安装当前版本':''}</h3>}
      {state.source&&<p className="muted">来源：{sources[state.source]||state.source}{state.test_id&&' · '+state.test_id}</p>}
      {packageInfo&&<p className="muted">{packageInfo}</p>}
      <p role="status">{preparing?(state.install?.error||'正在准备安装，可取消并继续使用当前版本。'):state.message}</p>
      {(state.busy||preparing)&&<progress aria-label="更新准备进度" max={100} value={state.percent>=0?state.percent:undefined}/>}
      {state.last_install_result?.error&&<div className="inline-error" role="alert"><p>{state.last_install_result.error}</p></div>}
      {state.notes&&<div className="update-notes">{state.notes}</div>}
      {state.ready&&<><button className="primary" disabled={!state.can_install||requesting} onClick={()=>void action('update.install')}>{installLabel(state)}</button>
        {state.source==='local'&&<p className="muted">{state.local_manifest_verified?'已核对配套清单，并校验本次需要安装的文件。':'已校验本次需要安装的文件。此包未附配套清单，未验证发布者身份。'}</p>}</>}
      {(failure||state.error)&&<div className="inline-error" role="alert"><p>{failure||(state.source==='test'?'当前版本未变更，可通过「使用测试链接」重试。':'可重新检查更新或选择本地安装包，原有内容已保留。')}</p>
        {state.offer_full&&<button className="secondary" disabled={requesting||state.busy}
          onClick={()=>void action('updates.check',{full:true})}>下载完整安装包</button>}
        {state.error&&<details><summary>错误详情</summary><pre>{state.error}</pre></details>}</div>}
    </section>
  </div>;
}

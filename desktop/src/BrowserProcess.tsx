import {createContext,useContext,useEffect,useState} from 'react';
import {AppWindow,ArrowUpRight,ChevronRight,CircleAlert,Clock3,Download,FileSearch,Globe,Keyboard,LoaderCircle,MousePointer2,PanelRightOpen,ScanSearch,ScrollText,Upload,Scan} from 'lucide-react';
import {useDisclosure} from './host/context';
import type {BrowserGroup,BrowserStep} from './browserActivity';

export const BrowserNavigation=createContext<{visible:string; open:(cid:string,tab:string)=>void}|null>(null);

const icons:Record<string,typeof Globe>={
  browser_open:Globe,browser_navigate:Globe,browser_read:FileSearch,browser_observe:ScanSearch,browser_wait:Clock3,
  scroll:ScrollText,scroll_into_view:ScrollText,fill:Keyboard,type:Keyboard,key:Keyboard,download:Download,upload:Upload,
};

// Use only a screenshot already recorded for this conversation and tab.
function LastPreview({cid,path,open}:{cid:string;path:string;open:()=>void}) {
  const [url,setUrl]=useState('');
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    let current=true,grant='';
    const release=()=>void window.cowork.call('file.release_preview',{url:grant})
      .catch(error=>console.warn('browser_preview.release_failed',cid,error.message));
    void window.cowork.call('file.open',{conversation_id:cid,path,transient:true}).then(result=>{
      grant=result.payload?.url;
      if(!grant)throw Error('预览不可用');
      if(current)setUrl(grant);
      else release();
    }).catch(error=>{if(current){setFailed(true);console.warn('browser_preview.open_failed',cid,error.message)}});
    return ()=>{current=false;if(grant)release()};
  },[cid,path]);
  if(failed)return <small>上次预览不可用</small>;
  return url?<button className="browser-last-preview" onClick={open} title="上次预览，点击查看网页">
    <img src={url} loading="lazy" alt="上次预览" onError={()=>setFailed(true)}/>
  </button>:null;
}

export function BrowserProcess({cid,group,running,details,summaryOnly=false}:{cid:string;group:BrowserGroup;running:boolean;details:(step:BrowserStep)=>void;summaryOnly?:boolean}) {
  const nav=useContext(BrowserNavigation);
  const {steps,tab,run,closed}=group;
  const last=steps[steps.length-1];
  const [expanded,toggle]=useDisclosure<boolean>('browser:'+JSON.stringify([cid,run,tab,steps[0].id]),running);
  const canOpen=!!(nav&&tab&&group.latest&&!closed&&nav.visible!=='workbench:'+tab);
  const open=()=>nav?.open(cid,tab);
  const preview=canOpen&&running&&expanded&&steps.findLast(step=>step.image)?.image;
  const jump=canOpen&&<button className="icon-button" title="查看网页" aria-label="查看网页" onClick={open}><PanelRightOpen size={14}/></button>;
  const issue=last.issue&&<button className="browser-step error-text" title="查看操作详情" onClick={()=>details(last)}><CircleAlert size={14}/>{last.title} · {last.issue}</button>;
  if(summaryOnly)return <div className="browser-process-heading">{issue}{jump}</div>;
  return <div className="process-step browser-process" data-reading-key={'tool:'+steps[0].id}>
    <AppWindow className="timeline-node" size={14} aria-hidden="true"/>
    <div className="browser-process-heading">
      <button className="process-tool" aria-expanded={expanded} onClick={()=>toggle(!expanded)}>
        {last.running?'正在使用浏览器':'已使用浏览器'}<ChevronRight size={13} className={expanded?'rotated':''}/>
      </button>
      {jump}
    </div>
    {expanded?<div className="browser-steps">{steps.map(step=>{
      const Icon=step.running?LoaderCircle:step.waiting?Clock3:step.issue?CircleAlert:icons[step.action]||MousePointer2;
      return <div key={step.id} data-reading-key={'browser:'+step.id}>
        <button className="browser-step" aria-busy={step.running} onClick={()=>details(step)} title={step.title+' · 查看详情'}>
          <Icon size={14} className={step.running?'spin':step.issue?'error-text':''} aria-hidden="true"/>
          <span>{step.title}</span>
          {step.note&&<span className="browser-reposition" title={step.note}><Scan size={13} aria-label={step.note}/></span>}
          <ArrowUpRight size={13} aria-label="详情"/>
        </button>
        {step.issue&&<p className="process-tool-error error-text">{step.issue}</p>}
      </div>
    })}</div>:issue}
    {preview&&<LastPreview key={cid+':'+preview} cid={cid} path={preview} open={open}/>}
  </div>;
}

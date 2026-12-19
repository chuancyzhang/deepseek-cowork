import {lazy,Suspense,useEffect,useState} from 'react';
import {Download,LoaderCircle,RefreshCw} from 'lucide-react';
import type {TeamFile} from '../types';
import {operation,rpc} from '../managementApi';

const Reader=lazy(()=>import('./Library').then(module=>({default:module.LibraryPreview})));

export async function downloadTeamFile(file:TeamFile){
  const path=await rpc('dialog.save',{name:file.name});
  if(path)await operation('team.download',{...file,path});
}

export default function TeamPreview({file}:{file:TeamFile}){
  const [data,show]=useState<any>(),[error,fail]=useState(''),[attempt,retry]=useState(0);
  const [status,progress]=useState('正在读取资料…'),[saving,save]=useState(false);
  const [downloadError,downloadFailure]=useState('');
  useEffect(()=>{
    const controller=new AbortController(),signal=controller.signal;
    let timer:number;
    const check=async()=>{
      try{
        const obj=await operation('team.object',{space_id:file.space_id,project_key:file.project_key,kind:'asset',id:file.asset_id},undefined,signal);
        if(signal.aborted)return;
        if(obj.state!=='active')throw Error('资料已删除，原文不可用。');
        timer=window.setTimeout(check,15000);
      }catch(reason){if(!signal.aborted){show(undefined);fail((reason as Error).message);}}
    };
    show(undefined);fail('');
    void operation('team.preview',file,j=>progress(j.message),signal).then(result=>{
      if(!signal.aborted){show(result);timer=window.setTimeout(check,15000);}
    }).catch(reason=>{if(!signal.aborted)fail(reason.message);});
    return ()=>{controller.abort();clearTimeout(timer);};
  },[file.space_id,file.project_key,file.asset_id,file.revision_id,attempt]);
  return <div className="team-preview library-hub">
    {error?<div className="team-preview-state" role="alert">
      <p>{error}</p>
      <div className="button-row"><button className="secondary" onClick={()=>retry(n=>n+1)}><RefreshCw size={14}/>重试</button>
        {!error.includes('已删除')&&<button className="secondary" disabled={saving} onClick={()=>{save(true);downloadFailure('');
          void downloadTeamFile(file).catch(e=>downloadFailure(e.message)).finally(()=>save(false));}}><Download size={14}/>下载</button>}</div>
      {downloadError&&<p>{downloadError}</p>}
    </div>:!data?<div className="team-preview-state" role="status"><LoaderCircle size={17} className="spin"/> {status}</div>:
      <div className="library-document-content"><Suspense fallback={<p role="status">正在打开阅读器…</p>}>
        <Reader key={file.revision_id} name={file.name} data={data} scope={'team:'+file.project_key+':'+file.revision_id} page={file.page}/>
      </Suspense></div>}
  </div>;
}

import {useEffect,useState} from 'react';
import {operation} from '../managementApi';

const size=50;
type Page<T>={key:string;items:T[];more:boolean;failure?:string;legacy?:boolean};

export function useTeamPage<T>(space:string|undefined,tab:string,revision?:number,options:Record<string,unknown>={}){
  const [page,setPage]=useState<Page<T>>();
  const [cursor,setCursor]=useState({scope:'',index:0});
  const [attempt,retry]=useState(0);
  const scope=JSON.stringify([space,tab,options]);
  const index=cursor.scope===scope?cursor.index:0;
  const key=JSON.stringify([scope,index,revision,attempt]);
  useEffect(()=>{
    if(!space)return;
    const ctrl=new AbortController();
    const shares=['methods','shares','skill','mcp'].includes(tab);
    const content_type=tab==='methods'?'method':tab==='shares'?'result':tab;
    const filters={offset:index*size,limit:size,...(shares?{content_type}:{}),...(shares||tab==='assets'?{state:'active'}:{}),...options};
    operation('team.collection',{space_id:space,collection:shares?'shares':tab,filters},undefined,ctrl.signal)
      .then(result=>{
        if(ctrl.signal.aborted)return;
        const legacy=shares&&result.content_type!==content_type;
        if(legacy&&tab==='methods')throw Error('请先升级团队服务，再查看和分享做法。原有内容仍可在「成果」中查看。');
        setPage({key,items:result.items,more:!!result.has_more&&result.items.length>0,legacy});
      }).catch(e=>{if(!ctrl.signal.aborted)setPage({key,items:[],more:false,failure:e.message});});
    return ()=>ctrl.abort();
  },[space,key,index,tab]);
  const current=page?.key===key?page:undefined;
  return {items:current?.items||[],loading:!!space&&!current,failure:current?.failure,legacy:current?.legacy,
    index,more:!!current?.more,move:(index:number)=>setCursor({scope,index}),
    refresh:()=>{setCursor({scope,index:0});retry(n=>n+1);}};
}

export function TeamPager({page,disabled,onChange}:{page:ReturnType<typeof useTeamPage>;disabled:boolean;onChange:()=>void}){
  if(!page.index&&!page.more)return null;
  const go=(index:number)=>{onChange();page.move(index);};
  return <div className="studio-row">
    <button className="secondary" disabled={disabled||!page.index||page.loading} onClick={()=>go(page.index-1)}>上一页</button>
    <span>第 {page.index+1} 页</span>
    <button className="secondary" disabled={disabled||!page.more||page.loading} onClick={()=>go(page.index+1)}>下一页</button>
  </div>;
}

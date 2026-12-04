import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {ArrowLeft, ChevronRight} from 'lucide-react';
import {useHost, useHostField} from '../host/context';
import {rpc} from '../managementApi';
import {ErrorState} from '../Management';

type RunRecord = {
  id:string; favorite_id:string; favorite_name:string; session_id:string; status:string;
  delivery_status:string; delivery_error:string; error:string; summary:string; issue:boolean;
  waiting_for_input?:boolean; started_at:number; scheduled_at:number; created_at:number;
};
type Task = {id:string; schedule?:{schedule_summary:string}};
const execution:Record<string,string> = {completed:'已完成', running:'正在运行', interrupted:'已中断',
  error:'未完成', skipped:'已跳过', missed:'已错过'};
const delivery:Record<string,string> = {failed:'发送失败', partial:'部分发送', blocked:'暂不能发送',
  unknown:'发送结果未确认', pending:'等待发送', sending:'正在发送', retry_wait:'等待重试'};
const timestamp = (row:RunRecord) => new Date((row.started_at || row.scheduled_at || row.created_at) * 1000);
const normal = (r:RunRecord) => r.status === 'completed' && (!r.delivery_status || r.delivery_status === 'completed');

export default function RunHistory({openConversation}:{openConversation:(id:string, fromHistory?:boolean)=>void}) {
  const host = useHost();
  const [,setTab] = useHostField('management:tab:favorites','favorites');
  const [task, setTask] = useHostField('history:task','');
  const [issue, setIssue] = useHostField('history:issue',false);
  const [expanded,setExpanded] = useHostField<Record<string,boolean>>('history:expanded',{});
  const [records,setRecords] = useState<RunRecord[]|null>(null);
  const [tasks,setTasks] = useState<Task[]>([]);
  const [failure,setFailure] = useState('');
  const [pages,setPages] = useHostField('history:pages:'+task+':'+issue,1);
  const [hasMore,setHasMore] = useState(false);
  const [retry,setRetry] = useState(0);
  const root = useRef<HTMLElement>(null);
  const restore = useRef(true);
  useEffect(()=>{
    let active=true, request=0;
    setRecords(null);setFailure('');restore.current=true;
    async function load() {
      const id=++request;
      try {
        const rows:RunRecord[]=[];
        let count=0;
        for(let page=0;page<pages;page++){
          const batch=await rpc<RunRecord[]>('favorites.history',{task_id:task,result_filter:issue?'issue':'all',limit:200,offset:page*200});
          if(!active || id!==request)return;
          rows.push(...batch);count=batch.length;
          if(count<200)break;
        }
        setRecords([...new Map(rows.map(row=>[row.id,row])).values()]);
        setHasMore(count===200);setFailure('');
      } catch(error){if(active && id===request)setFailure((error as Error).message);}
    }
    void load();
    void rpc<Task[]>('favorites.list').then(items=>{if(active)setTasks(items);}).catch(error=>{if(active)setFailure(error.message);});
    const off=window.cowork.onEvents(events=>{if(events.some(e=>e.event==='schedule_changed'))void load();});
    return ()=>{active=false;off();};
  },[issue,task,retry,pages]);
  const positionKey='history:scroll:'+task+':'+issue;
  useLayoutEffect(()=>{
    const scroll=root.current?.closest('.management-content');
    if(scroll && records && restore.current){scroll.scrollTop=host.get(positionKey,0);restore.current=false;}
  },[host,records,positionKey]);

  function show(row:RunRecord) {
    host.set(positionKey,root.current?.closest('.management-content')?.scrollTop || 0);
    openConversation(row.session_id,true);
  }
  function rowView(row:RunRecord) {
    const state=row.waiting_for_input?'等待输入或批准':execution[row.status] || row.status;
    const sending=delivery[row.delivery_status];
    const label=sending && row.status==='completed'?sending:[state,sending].filter(Boolean).join(' · ');
    const detail=[row.error || (row.issue && row.summary),row.delivery_error].filter(Boolean).join(' · ');
    const content=<><time dateTime={timestamp(row).toISOString()}>{timestamp(row).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</time>
      <span className={row.issue?'error-text':''}>{label}</span><small>{detail}</small>{row.session_id && <ChevronRight size={14}/>}</>;
    return row.session_id?<button className="run-record" key={row.id} onClick={()=>show(row)}>{content}</button>
      :<div className="run-record" key={row.id}>{content}</div>;
  }
  const dates=new Map<string,Map<string,RunRecord[]>>();
  for(const row of records || []){
    const date=timestamp(row).toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric'});
    const groups=dates.get(date) || new Map<string,RunRecord[]>();
    const rows=groups.get(row.favorite_id) || [];
    rows.push(row);groups.set(row.favorite_id,rows);dates.set(date,groups);
  }
  return <section ref={root} className="run-history">
    <header><button className="icon-button" aria-label="返回常用任务" title="返回常用任务" onClick={()=>setTab('favorites')}><ArrowLeft size={16}/></button><h2>运行记录</h2>{task && <button className="text-link" onClick={()=>setTask('')}>全部任务</button>}
      <div className="segmented">{(['全部','仅异常'] as const).map((label,i)=><button key={label} className={issue===!!i?'selected':''}
        aria-pressed={issue===!!i} onClick={()=>setIssue(!!i)}>{label}</button>)}</div></header>
    {failure?<ErrorState message={failure} retry={()=>setRetry(n=>n+1)}/>:records===null?<p className="muted">正在读取运行记录…</p>
      :!records.length?<p className="muted">{issue?'暂无异常记录':'暂无运行记录'}</p>:null}
    {[...dates].map(([day,groups])=><section key={day}><h3>{day}</h3>
      {[...groups].map(([id,rows])=>{
        const key=day+':'+id, cadence=tasks.find(t=>t.id===id)?.schedule?.schedule_summary;
        let start=rows.length;
        while(start>3 && normal(rows[start-1]))start--;
        return <section className="run-task" key={id}><header><h4>{rows[0].favorite_name}</h4><small>{cadence}</small></header>
          {(expanded[key]?rows:rows.slice(0,start)).map(rowView)}
          {start<rows.length && <button className="text-link" aria-expanded={!!expanded[key]} onClick={()=>setExpanded(prev=>({...prev,[key]:!prev[key]}))}>
            {expanded[key]?'收起更早记录':'更早 '+(rows.length-start)+' 条已完成'}</button>}
        </section>;
      })}</section>)}
    {records && hasMore && <button className="text-link" onClick={()=>{
      host.set(positionKey,root.current?.closest('.management-content')?.scrollTop || 0);setPages(n=>n+1);
    }}>更早的记录</button>}
  </section>;
}

import {useEffect,useRef,useState} from 'react';
import {operation} from '../managementApi';
import {useHostField} from '../host/context';
import {useStudioModel} from '../studio';
import type {Team} from './expertMethod';

type Result={status:'正在试算'|'已停止'|'已完成'|'失败'|'需要重试';text?:string;error?:string};
export function TeamTrial({id,team}:{id:string;team:Team}){
  const model=useStudioModel();
  const scope='team:trial:'+JSON.stringify([id,team,model.route.conversation_id,model.route.model_id]);
  return <TrialSession key={scope} scope={scope} team={team} {...model}/>;
}

function TrialSession({scope:key,team,route,label}:{scope:string;team:Team}&ReturnType<typeof useStudioModel>){
  const n=team.roles.length;
  const [sample,setSample]=useHostField(key+':sample','');
  const [notes,setNotes]=useHostField<Record<number,string>>(key+':notes',{});
  const [rows,show]=useHostField<Record<number,Result>>(key+':rows',{});
  const state=useRef(rows);
  const pending=useRef(new Map<number,AbortController>());
  const [all,setAll]=useState(false);
  const live=useRef(true);
  const sequential=team.order==='sequential';
  const ready=(i:number)=>state.current[i]?.status==='已完成';
  function set(next:Record<number,Result>){state.current=next;show(next);}
  function invalidate(i:number,changed?:Result){
    const next={...state.current};
    if(changed)next[i]=changed;
    for(let j=changed?i+1:i;j<=n;j++){
      if(next[j]&&(sequential||j===i||j===n))next[j]={...next[j],status:'需要重试'};
    }
    set(next);
  }
  useEffect(()=>{
    live.current=true;
    return ()=>{
      live.current=false;
      const next={...state.current};
      for(const [i,ctrl] of pending.current){ctrl.abort();next[i]={...next[i],status:'已停止'};}
      if(pending.current.size)set(next);
    };
  },[]);
  async function run(i:number){
    const prior=i===n||sequential?team.roles.slice(0,i):[];
    if(!live.current||!sample.trim()||pending.current.has(i)||!prior.every((_,j)=>ready(j)))return false;
    const ctrl=new AbortController();pending.current.set(i,ctrl);
    invalidate(i,{text:state.current[i]?.text,status:'正在试算'});
    try{
      const prompt=[team.goal,i===n?'汇总各成员的结果，列出分歧和仍待确认的事项。':
        team.roles[i].name+'的职责是'+team.roles[i].duty,notes[i]].filter(Boolean).join('\n');
      const material=[sample,...prior.map((r,j)=>r.name+'的结果\n'+state.current[j].text)].join('\n\n');
      const result=await operation('studio.trial',{sample:material,prompt,...route},undefined,ctrl.signal);
      if(!live.current||ctrl.signal.aborted)return false;
      invalidate(i,{status:'已完成',text:result.after});return true;
    }catch(error){
      if(live.current)invalidate(i,{text:state.current[i]?.text,status:ctrl.signal.aborted?'已停止':'失败',
        error:ctrl.signal.aborted?undefined:(error as Error).message});
      return false;
    }finally{pending.current.delete(i);}
  }
  async function runTeam(){
    if(pending.current.size||all)return;
    setAll(true);
    try{
      if(sequential){
        for(let i=0;i<n;i++)if(!await run(i))return;
      }else{
        const indexes=team.roles.map((_,i)=>i);
        while(indexes.length&&live.current){
          const ok=await Promise.all(indexes.splice(0,4).map(run));
          if(!ok.every(Boolean))return;
        }
      }
      if(live.current)await run(n);
    }finally{if(live.current)setAll(false);}
  }
  const running=Object.values(rows).some(r=>r.status==='正在试算');
  return <section className="studio-panel" aria-label="团队试用">
    <p>{sequential?'依次交接，前一步的结果会交给后续成员。':'成员各自试算，全部完成后汇总。'} 使用「{label}」和下方样例，不调用工具。离开试用会停止未完成的步骤。</p>
    <label>试用资料<textarea rows={4} value={sample} disabled={running||all}
      onChange={e=>{setSample(e.target.value);set({});}} placeholder="贴一段要处理的文字或数据"/></label>
    <div className="studio-row"><button className="primary" disabled={running||all||!sample.trim()} onClick={()=>void runTeam()}>按分工试用</button>
      {running&&<button className="secondary" onClick={()=>pending.current.forEach(ctrl=>ctrl.abort())}>全部停止</button>}</div>
    {[...team.roles,{name:'汇总',duty:'整理结果和分歧'}].map((role,i)=>{
      const row=rows[i], active=row?.status==='正在试算';
      const waiting=(sequential||i===n)&&team.roles.slice(0,i).some((_,j)=>!ready(j));
      return <article className="studio-tip" key={i}>
        <strong>{role.name} · {row?.status||(waiting?'等待前一步':'未试用')}</strong>
        <p>{role.duty}</p>
        {row?.text&&<p className="preserve-lines">{row.status!=='已完成'?'上次结果 · ':''}{row.text}</p>}
        {row?.error&&<p role="alert">{row.error}</p>}
        <div className="studio-row">
          <input value={notes[i]||''} aria-label={'给'+role.name+'补充要求'} placeholder="补充要求后重试" disabled={running||all}
            onChange={e=>{setNotes({...notes,[i]:e.target.value});invalidate(i);}}/>
          {active?<button className="secondary" onClick={()=>pending.current.get(i)?.abort()}>停止这一步</button>:
            <button className="secondary" disabled={waiting||all||running||!sample.trim()} onClick={()=>void run(i)}>{row?'重试这一步':'试算这一步'}</button>}
        </div>
      </article>;
    })}
  </section>;
}

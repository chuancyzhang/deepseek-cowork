import {useEffect,useRef,useState} from 'react';
import {useWorkbench} from '../../host/Host';
import {messageText} from '../../runtime';
import {operation,rpc} from '../../managementApi';
import {BoardView} from '../../ProjectBoard';
import {useStudioScope,useStudioShelf} from '../../studio';
import {boardChanges,boardIssues,type Board,type Filter,type Grid,type Study} from '../../board';
import {emptyPlan,noteVersion,type DesignPlan} from './designPlan';
import type {WorkspaceView} from '../../Workspace';

export function useDesignLab(tab:string,visit:(tab:string)=>void){
  const c=useWorkbench(),cid=c.current!.id;
  const {scope,name,originError}=useStudioScope();
  const shelf=useStudioShelf<Board>('boards',scope);
  const board=shelf.value[0];
  const plan=c.workspaceView.creationPlan||emptyPlan;
  const {study,studyChoice,studyFilter,studyFile}=plan;
  const [source,setGrid]=useState<(Grid & {path:string})>();
  const grid=source?.path===studyFile?source:undefined;
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [compare,setCompare]=useState(false);
  const [retry,reload]=useState(0);
  const abort=useRef<AbortController|null>(null);
  const latest=()=>c.host.get<WorkspaceView>(c.host.sessionKey('workspaceView',cid)).creationPlan||emptyPlan;
  const change=(patch:Partial<DesignPlan>)=>{
    if(c.selectedId.current===cid)c.changeWorkspace({creationPlan:{...latest(),...patch}});
  };
  const visible=c.messages.filter(m=>['user','assistant'].includes(m.role)&&!m.live&&!m.tool_calls?.length&&
    !m.meta?.ui_hidden&&!m.meta?.context_hidden&&!m.meta?.hidden);
  const answer=[...visible].reverse().find(m=>m.role==='assistant');
  const turn=answer?.id;
  const seen=useRef(turn);
  const observed=useRef(false);
  const selected=studyChoice||[0];
  const views=study?.options.filter((_,i)=>selected.includes(i))||[];
  const data=studyFile?grid:study&&{columns:study.columns,rows:study.rows,name:'示例资料'};
  const valid=study&&data&&JSON.stringify(study.columns)===JSON.stringify(data.columns);
  const filter:Filter=studyFilter||{column:views[0]?.field||study?.columns[0]||'',op:'has',value:''};
  const issues=boardIssues(views,filter);
  const compatible=valid&&board?.title&&JSON.stringify(board.columns)===JSON.stringify(data.columns);
  const changes=compatible&&data?boardChanges(data,board.filter,filter):[];
  const ignored=plan.ignored||[];
  const tips=Array.from(new Set([...(plan.outline?.advice||study?.advice||[]),...issues])).filter(t=>!ignored.includes(t));
  const outline=plan.outline||study;
  useEffect(()=>()=>abort.current?.abort(),[cid]);

  useEffect(()=>{
    setGrid(undefined);
    if(!studyFile)return;
    const ctrl=new AbortController();
    operation('studio.table',{path:studyFile},undefined,ctrl.signal).then(value=>{if(!ctrl.signal.aborted)setGrid({...value,path:studyFile});})
      .catch(e=>{if(!ctrl.signal.aborted)setError(e.message);});
    return ()=>ctrl.abort();
  },[studyFile,cid,retry]);

  async function perform(label:string,action:(signal:AbortSignal)=>Promise<void>){
    if(abort.current)return;
    const ctrl=abort.current=new AbortController();
    setStatus(label);setError('');setBusy(true);
    try{await action(ctrl.signal);}
    catch(e){if(!ctrl.signal.aborted)setError((e as Error).message);}
    finally{abort.current=null;setBusy(false);setStatus('');}
  }
  function generate(notesOnly=false){
    return perform('正在整理目标、疑问和方案…',async signal=>{
      const messages=visible
        .slice(-10).map(m=>[m.role,messageText(m.meta?.display_content||m.content).slice(0,1250)]);
      if(!plan.goal.trim()&&!messages.length&&!plan.rules.length)throw Error('先写下想解决的问题，或在设计对话里说说想法。');
      const brief=JSON.stringify({目标:plan.goal,要求:plan.rules.map(r=>[r.state,r.text]),
        设计对话:messages,当前视图:board?.options,已放下的建议:ignored});
      const result:Study=await operation('studio.plan',{brief,notes_only:notesOnly,columns:grid?.columns||[],conversation_id:cid,model_id:c.current?.meta.selected_model_id||c.settings?.selected_model_id},undefined,signal);
      if(signal.aborted||c.selectedId.current!==cid)return;
      const current=latest();
      if(current.studyFile!==studyFile||current.goal!==plan.goal||JSON.stringify(current.rules)!==JSON.stringify(plan.rules))
        throw Error('想法或表格已变化，请按最新内容重新生成。');
      const {goal,rules,questions,advice}=result;
      const newRules=[...new Set([...rules,...questions])].filter(text=>!current.rules.some(r=>r.text===text)&&!current.ignored?.includes(text));
      change({outline:{goal,rules,questions,advice},studyTurn:turn,
        rules:[...current.rules,...newRules.map(text=>({text,state:'pending' as const,id:crypto.randomUUID()}))],
        ...(!notesOnly?{study:result,studyChoice:[0],studyFilter:undefined,
          ...(current.study?{versions:[noteVersion(current),...current.versions||[]]}:{})}:{})});
      setCompare(false);
    });
  }
  // Never trigger during replay, ordinary conversation or a partially streamed turn.
  useEffect(()=>{
    if(c.active){observed.current=true;return;}
    if(c.loading||!turn)return;
    const previous=seen.current;
    if(previous===turn)return;
    seen.current=turn;
    const fresh=observed.current;
    observed.current=false;
    if(fresh&&plan.autoStudy&&turn!==plan.studyTurn&&c.current?.meta.creation_session&&!busy)void generate(true);
  },[turn,c.active,c.loading,plan.autoStudy]);

  async function choose(){
    try{
      const path=await rpc<string|null>('dialog.choose',{kind:'board'});
      if(path&&c.selectedId.current===cid){setError('');change({studyFile:path});}
    }catch(e){setError((e as Error).message);}
  }
  function load(item:Board){
    const draft=latest();
    change({...(draft.goal||draft.study?{versions:[noteVersion(draft),...draft.versions||[]]}:{}),
      goal:item.goal||item.title,studyFile:item.file,studyChoice:item.options.map((_,i)=>i),studyFilter:item.filter,
      study:{columns:item.columns,options:item.options,rows:item.sample||[],goal:item.title,advice:[],rules:[],questions:[]}});
    visit('options');
  }
  async function pin(remove=false){
    if(!remove&&(!study||!valid||!views.length||issues.length))return;
    if(await c.confirm(remove?'收起首页看板？':'应用到「'+name+'」首页？',
      remove?'可在版本中恢复，源文件不会改变。':(studyFile?'以后打开时会重新读取所选表格的第一张表。':'当前使用示例资料。')+
      '旧版可以找回，不修改源文件或定时安排。',['取消',remove?'收起':'应用看板'])!==1||c.selectedId.current!==cid)return;
    if(!remove&&studyFile&&grid){
      try{
        const currentGrid=await operation('studio.table',{path:studyFile});
        if(c.selectedId.current!==cid)return;
        const current=latest();
        if(current.studyFile!==studyFile||JSON.stringify([current.study,current.studyFilter,current.studyChoice])!==
          JSON.stringify([study,studyFilter,studyChoice])){
          setError('方案已变化，请核对最新内容后再应用。');return;
        }
        if(JSON.stringify(currentGrid.rows)!==JSON.stringify(grid.rows)||JSON.stringify(currentGrid.columns)!==JSON.stringify(grid.columns)){
          setGrid({...currentGrid,path:studyFile});
          setError('源表已更新，已重新读取。请再次核对后应用。');return;
        }
      }catch(e){setError((e as Error).message);return;}
    }
    const item:Board=remove?{title:'',options:[],columns:[],at:Date.now()}:
      {title:views.map(v=>v.title).join(' · '),goal:plan.goal,options:views,columns:study!.columns,filter,
        ...(studyFile?{file:studyFile}:{sample:study!.rows}),at:Date.now()};
    try{await shelf.save([item,...shelf.value]);c.setNotice(remove?'看板已收起。':'已应用到「'+name+'」首页。');setCompare(false);}
    catch(e){setError((e as Error).message);}
  }
  const common=<>
    {busy&&<div className="studio-row" role="status">{status}<button className="secondary" onClick={()=>abort.current?.abort()}>停止</button></div>}
    {(error||shelf.failure||originError)&&<p className="error-text" role="alert">{error||shelf.failure||originError} <button className="text-link" onClick={()=>{shelf.refresh();reload(n=>n+1);setError('');}}>重新读取</button></p>}
  </>;
  let content;
  if(tab==='idea')content=<>
    {turn&&<div className="studio-row">
      <button className="secondary" disabled={busy||c.active} onClick={()=>void generate(true)}>从设计对话提炼</button>
      <small>只用最近 10 条，提炼后由你确认。</small>
    </div>}
    {outline&&outline.goal!==plan.goal&&<div className="studio-tip">AI 理解的目标 · {outline.goal}
      <button className="text-link" onClick={()=>change({goal:outline.goal})}>采用目标</button></div>}
    {study&&<button className="text-link" onClick={()=>visit('options')}>继续编辑看板</button>}
  </>;
  if(tab==='options')content=<>
    <label>希望解决什么问题<textarea rows={2} value={plan.goal} disabled={busy}
      placeholder="例如，我想每天早上快速知道该联系哪些客户。" onChange={e=>change({goal:e.target.value})}/></label>
    <div className="studio-row">
      <button className="secondary" disabled={busy} onClick={()=>void choose()}>选择表格</button>
      {studyFile&&<button className="text-link" disabled={busy} onClick={()=>{change({studyFile:undefined});setError('');}}>移除表格</button>}
      {board?.title&&<button className="text-link" disabled={busy} onClick={()=>load(board)}>调整当前看板</button>}
    </div>
    <small>{grid?grid.name+' · '+grid.rows.length+' 条，第一张表。仅把列名交给模型。':studyFile?'等待读取表格。':'暂用示例，可选择 CSV、TSV 或 XLSX。'} 生成会参考本次设计对话和笔记。</small>
    <button className={valid?'secondary':'primary'} disabled={busy||c.active||!!studyFile&&!grid} onClick={()=>void generate()}>{study?'重新生成三种方案':'生成三种可操作方案'}</button>
    {study&&<>
      <div className="study-choices">{study.options.map((v,i)=><label key={i}>
        <input type="checkbox" checked={selected.includes(i)} onChange={()=>change({studyChoice:selected.includes(i)?selected.filter(n=>n!==i):[...selected,i]})}/>
        <span><strong>{v.title}</strong><br/>{v.why}<br/><small>取舍 · {v.cost}</small></span>
      </label>)}</div>
      {valid&&data?<><div className="studio-row">
        <select aria-label="按哪一列筛选" value={filter.column} onChange={e=>change({studyFilter:{...filter,column:e.target.value}})}>
          {data.columns.map(col=><option key={col}>{col}</option>)}</select>
        <select aria-label="筛选方式" value={filter.op} onChange={e=>change({studyFilter:{...filter,op:e.target.value as Filter['op']}})}>
          <option value="has">包含</option><option value="eq">等于</option><option value="gt">大于</option><option value="lt">小于</option></select>
        <input aria-label="筛选值" value={filter.value} placeholder="筛选值，可留空" onChange={e=>change({studyFilter:{...filter,value:e.target.value}})}/>
      </div>
      {!views.length?<p>选一个方向，或勾选多个组合试用。</p>:<BoardView grid={data} views={views} filter={filter}/>}
      {compatible&&<><button className="text-link" onClick={()=>setCompare(!compare)}>{compare?'收起原版':'用同一批资料对照原版'}</button>
        {compare&&<><BoardView grid={data} views={board.options} filter={board.filter}/><p>筛选变化影响 {changes.length} 条</p>
          {changes.slice(0,20).map(({row,change},i)=><small key={i}>{change} · {row.slice(0,3).join(' / ')}</small>)}</>}</>}
      {issues.map(issue=><p role="alert" key={issue}>{issue}</p>)}
      <div className="studio-row">
        <button className="secondary" disabled={!views.length} onClick={()=>{
          const existing=plan.directions||[];
          const ideas=views.map(v=>v.title+' · '+v.why);
          change({directions:[...existing.map(d=>ideas.includes(d.text)?{...d,selected:true}:d),
            ...ideas.filter(text=>!existing.some(d=>d.text===text)).map(text=>({id:crypto.randomUUID(),text,selected:true}))]});
          visit('idea');
        }}>加入想法</button>
        <button className="primary" disabled={!scope||!shelf.ready||!views.length||!!issues.length} onClick={()=>void pin()}>应用到{name}首页</button>
      </div>
      {!scope&&<small>{originError||'未找到来源项目，请从原项目重新进入。'}</small>}</>:<p>当前数据与方案列名不同，请重新生成或换回原表。</p>}
    </>}
  </>;
  if(tab==='versions'&&shelf.value.length)content=<><h3>{name} · 看板</h3>
    {board?.title&&<button className="text-link" onClick={()=>void pin(true)}>从首页收起</button>}
    {shelf.value.map((item,i)=>item.title&&<button key={item.at+'-'+(shelf.value.length-i)} className="secondary" onClick={()=>load(item)}>
      {item.title} · {new Date(item.at).toLocaleString()} · 查看</button>)}</>;
  return {content:<>{common}{content}</>,busy,error,tips,ignore:(tip:string)=>change({ignored:[...ignored,tip]}),generate};
}

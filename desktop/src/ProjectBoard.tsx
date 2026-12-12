import {useEffect,useState} from 'react';
import {ArrowUpDown, RefreshCw, SlidersHorizontal} from 'lucide-react';
import {availableRows, type Board, type Grid, type View, type Filter} from './board';
import {useWorkbench} from './host/Host';
import {operation} from './managementApi';
import {useStudioShelf} from './studio';
import './studio.css';

export function BoardView({grid,views,filter}:{grid:Grid;views:View[];filter?:Filter}){
  const [query,search]=useState('');
  const [order,setOrder]=useState<{index:number;reverse:boolean}>();
  const [limit,setLimit]=useState(8);
  const [group,drill]=useState<{field:string;value:string}>();
  const groupIndex=group?grid.columns.indexOf(group.field):-1;
  useEffect(()=>{drill(undefined);search('');setOrder(undefined);setLimit(8);},[grid.name,grid.columns,filter?.column,filter?.op,filter?.value]);
  const rows=availableRows(grid,filter).filter(row=>!group||groupIndex<0||row[groupIndex]===group.value).filter(row=>!query.trim()||row.some(v=>v.toLowerCase().includes(query.toLowerCase().trim())));
  const sort=(index:number)=>setOrder({index,reverse:order?.index===index&&!order.reverse});
  return <div className="board-view">
    <div className="studio-row"><input type="search" aria-label="查找表格" placeholder="查找这份资料" value={query} onChange={e=>{search(e.target.value);setLimit(8);}}/>
      {group&&<button className="secondary" type="button" onClick={()=>drill(undefined)}>{group.field} · {group.value||'未填写'} ×</button>}
      <small>{grid.name} · {rows.length} / {grid.rows.length} 条</small></div>
    {!rows.length&&<p>没有符合条件的记录。请检查筛选条件和搜索词。</p>}
    {rows.length>0&&views.map((view,n)=>{
      const index=grid.columns.indexOf(view.field);
      if(index<0)return <p key={n} role="alert">缺少「{view.field}」列，请核对数据源。</p>;
      const col=order&&order.index<grid.columns.length?order.index:index;
      const ordered=rows.slice().sort((a,b)=>a[col].localeCompare(b[col],'zh-CN',{numeric:true})*(order?.reverse?-1:1));
      const summary=new Map<string,number>();
      if(view.kind==='summary')for(const row of ordered)summary.set(row[index],(summary.get(row[index])||0)+1);
      return <section key={n}>
        <strong>{view.title}</strong>
        {view.kind==='summary'?<div className="board-stat">{[...summary.entries()].slice(0,limit).map(([key,count])=>
          <button key={key} onClick={()=>{drill({field:view.field,value:key});setLimit(8);}} type="button"><span>{key||'未填写'}</span><strong>{count} 条</strong></button>)}</div>
          :view.kind==='cards'?ordered.slice(0,limit).map((row,i)=><details key={i+row[index]}>
            <summary>{row[index]||'未填写'} · {row[index===0?1:0]}</summary>
            {grid.columns.map((name,x)=><p key={name}>{name}　{row[x]}</p>)}</details>)
          :<div className="board-table"><table><thead><tr>{grid.columns.map((name,x)=><th key={x}>
            <button type="button" onClick={()=>sort(x)}>{name}<ArrowUpDown size={12}/></button>
          </th>)}</tr></thead><tbody>{ordered.slice(0,limit).map((row,i)=><tr key={i}>
            {row.map((cell,x)=><td key={x}>{cell}</td>)}</tr>)}</tbody></table></div>}
      </section>;
    })}
    {group&&views.every(v=>v.kind==='summary')&&rows.slice(0,limit).map((row,i)=><details key={i}>
      <summary>{row[0]||'记录 '+(i+1)}</summary>{grid.columns.map((name,x)=><p key={name}>{name}　{row[x]}</p>)}
    </details>)}
    {rows.length>limit&&<button type="button" className="text-link" onClick={()=>setLimit(limit+30)}>查看更多</button>}
  </div>;
}

export function ProjectBoard({scope}:{scope:string}){
  const shelf=useStudioShelf<Board>( 'boards',scope);
  const c=useWorkbench();
  const [grid,setGrid]=useState<Grid>();
  const [failure,setFailure]=useState('');
  const [attempt,refresh]=useState(0);
  const board=shelf.value[0];
  useEffect(()=>{
    setGrid(undefined);setFailure('');
    if(!board?.file)return;
    const ctrl=new AbortController();
    operation('studio.table',{path:board.file},undefined,ctrl.signal).then(value=>{
      if(JSON.stringify(value.columns)!==JSON.stringify(board.columns))throw Error('源表列名已变化，请在「改这里」重新选择或生成。');
      if(!ctrl.signal.aborted)setGrid(value);
    }).catch(error=>{if(!ctrl.signal.aborted)setFailure(error.message);});
    return ()=>ctrl.abort();
  },[board,attempt]);
  if(shelf.failure)return <p role="alert">{shelf.failure} <button onClick={shelf.refresh}>重试</button></p>;
  if(!board?.title)return null;
  return <div className="project-board">
    <div className="studio-row"><strong>{board.title}</strong>
      <button type="button" className="text-link" onClick={()=>void c.enterCreation('options').catch(e=>c.error(e.message))}>
        <SlidersHorizontal size={14}/>改这里</button>
      {board.file&&<button className="icon-button" title="重新读取表格" onClick={()=>refresh(n=>n+1)}><RefreshCw size={14}/></button>}</div>
    {failure?<p role="alert">{failure}</p>:board.file&&!grid?<p role="status">正在读取表格…</p>:
      <BoardView grid={grid||{name:'示例资料',columns:board.columns,rows:board.sample||[]}} views={board.options} filter={board.filter}/>}
  </div>;
}

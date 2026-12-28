import {useEffect, useRef, useState, type ReactNode} from 'react';
import {
  AreaChart, Blocks, BookOpen, BriefcaseBusiness, Building2, ChartColumnIncreasing, Check,
  ChevronRight, CircleAlert, Database, FileCode2, FileText, Globe, Grid2X2,
  Images, List, LockKeyhole, Monitor, MousePointer2, Network, NotebookPen, PackageOpen,
  Pencil, Plug, Plus, Puzzle, Search, Send, SlidersHorizontal, Sparkles, Upload, Wrench, type LucideIcon,
} from 'lucide-react';
import {useWorkbench} from '../host/Host';
import {useHostField} from '../host/context';
import {Empty, PageToolbar} from '../Management';
import {skillMatches, skillScenes} from '../skills';
import type {EnterpriseCapability} from '../enterpriseCapabilities';
import './tools.css';

const identity: Record<string,[LucideIcon,string,string?]> = {
  'eastmoney-miaoxiang':[AreaChart,'orange','查行情、看研报、选股'],
  'financial-data-akshare':[ChartColumnIncreasing,'jade','查股票、基金和指数'],
  'web-search':[Globe,'blue','查找网页和新闻'],
  'computer-use':[Monitor,'violet','操作软件、批量填表'],
  'feishu-docs':[Send,'sky','查找和编辑团队文档'],
  'dingtalk-docs':[FileText,'blue','管理钉钉在线文档'],
  'tencent-docs':[NotebookPen,'blue','编辑文档和表格'],
  'browser-automation':[MousePointer2,'sky','操作独立浏览器窗口'],
  'knowledge-library':[BookOpen,'orange','检索和引用资料库内容'],
  'multimedia':[Images,'violet','制作图片和视频'],
  'skillhub':[PackageOpen,'jade','搜索并安装社区技能'],
  'wecom-unified':[BriefcaseBusiness,'blue'],
  'airflow':[Network,'jade'],
  'weknora':[Database,'sky'],
  'wind-aifinmarket':[AreaChart,'orange'],
  'mysteel-data':[ChartColumnIncreasing,'violet'],
  'superset-mcp':[Database,'jade'],
  'showdoc-mcp':[NotebookPen,'sky'],
};
const common = ['eastmoney-miaoxiang','financial-data-akshare','web-search'];

export function AddMenu({children,label='添加'}:{children:ReactNode;label?:string}) {
  const [show,setShow]=useState(false);
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!show)return;
    const outside=(event:Event)=>{if(!root.current?.contains(event.target as Node))setShow(false);};
    document.addEventListener('pointerdown',outside);
    return ()=>document.removeEventListener('pointerdown',outside);
  },[show]);
  return <div ref={root} className="tools-add" onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))setShow(false);}}
    onKeyDown={event=>{if(event.key==='Escape'){setShow(false);root.current?.querySelector('button')?.focus();}}}>
    <button className="primary" aria-expanded={show} onClick={()=>setShow(!show)}><Plus size={16}/>{label}</button>
    {show&&<div className="tool-options" onClick={()=>setShow(false)}>{children}</div>}
  </div>;
}

export function ToolSwitch({name,enabled,disabled,change}:{name:string;enabled:boolean;disabled:boolean;change:()=>void}){
  const label=(enabled?'停用':'启用')+name;
  return <button type="button" role="switch" aria-checked={enabled} aria-label={label} title={label}
    className={'toggle tool-switch'+(enabled?' on':'')} disabled={disabled} onClick={change}><span/></button>;
}

export function enterpriseTool(item:EnterpriseCapability){
  return {name:item.name,description:item.description,enterprise:item,provider:item.kind,tool_id:item.selection_key,
    connection:item.kind==='mcp',enabled:item.enabled!==false,locked:item.policy==='required',
    needs_setup:item.available===false,issue:item.reason};
}

type Props={
  items:any[]; busy:boolean; filter:string; setFilter:(value:string)=>void; query:string; setQuery:(value:string)=>void;
  connections:boolean; open:(item:any)=>void; toggle:(item:any)=>void; hub:()=>void;
  upload:()=>void; kits:()=>void; account:()=>void; signedOut:boolean; refresh:()=>void;
  feedback:ReactNode;
};

export default function ToolCatalog(props:Props){
  const {items,query,setQuery,filter,setFilter,connections,open,toggle,busy}=props;
  const c=useWorkbench();
  const [view,setView]=useHostField('tools:view','grid');
  const [state,setState]=useHostField('tools:state:'+(connections?'connections':'all'),'all');
  const enterprise=items.filter(item=>item.enterprise);
  const visible=items.filter(item=>{
    if(connections&&!item.connection)return false;
    if(filter==='builtin')return item.locked&&!item.enterprise;
    if(item.locked&&!item.enterprise&&!query.trim())return false;
    if(!filter)return true;
    if(filter==='local')return item.editable;
    if(filter==='mcp')return item.provider==='mcp';
    if(filter==='enterprise')return item.enterprise;
    if(filter==='hub')return item.origin?.source==='skillhub';
    return item.presentation?.category===filter;
  }).filter(item=>skillMatches(item,query)&&(state==='all'||(state==='enabled'?item.enabled:item.needs_setup)));
  const featured=!connections&&!filter&&!query.trim()&&state==='all'&&view==='grid'
    ? common.map(name=>visible.find(item=>!item.enterprise&&item.name===name)).filter(Boolean) : [];
  const others=visible.filter(item=>!featured.includes(item));
  function extensions(source:string){
    c.host.set('extensions:source',source); void c.openSettings('extensions');
  }
  function group(rows:any[],title?:string){
    if(!rows.length)return null;
    return <section className="tool-group">{title&&<h3>{title}</h3>}
      <div className={'tool-cards'+(view==='list'||connections?' tool-rows':'')}>
      {rows.map(item=>{
        const title=item.presentation?.short_name||item.display_name||item.name;
        const [Icon,tone,caption]=!item.enterprise&&identity[item.name]||[item.provider==='mcp'?Plug:item.editable?FileCode2:Sparkles,item.enterprise?'sky':'violet'];
        const sub=item.issue||caption||item.presentation?.summary||item.user_description||item.description;
        const readonly=item.locked||item.platform_unavailable;
        return <article className="tool-tile" key={item.tool_id}>
          <button className="tool-open" aria-label={'查看'+title} onClick={()=>open(item)}>
            <span className={'tool-icon '+tone}><Icon size={23} strokeWidth={2}/></span>
            <span className="tool-copy"><strong>{item.enterprise&&<Building2 size={14} aria-label="企业下发"/>}
              <span>{title}</span>{item.editable?<Pencil size={13}/>:<ChevronRight size={14}/>}</strong>
              <small title={sub}>{sub}</small></span>
          </button>
          <div className="tool-control">
            {item.needs_setup&&<button className="tool-alert" title={item.issue||'完成连接'} aria-label={title+'需要处理'} onClick={()=>open(item)}><CircleAlert size={16}/></button>}
            {readonly?<button className="tool-locked" title={item.platform_unavailable||(item.enterprise?'由企业统一管理':'内置技能 · 只读')} onClick={()=>open(item)}><LockKeyhole size={16}/></button>
              : <ToolSwitch name={title} enabled={!!item.enabled} disabled={busy} change={()=>toggle(item)}/>}
          </div>
        </article>;
      })}</div></section>;
  }
  const reset=()=>{setFilter('');setState('all');setQuery('');};
  return <div className="tool-catalog">
    <PageToolbar title={connections?'管理连接':'工具'}>
      <div className="page-search"><Search size={16}/><input type="search" aria-label="搜索工具" placeholder={connections?'搜索连接':'搜索名称或想完成的事'} value={query} onChange={e=>setQuery(e.target.value)}/></div>
      <AddMenu><button onClick={props.hub}><PackageOpen/>浏览 SkillHub</button>
        <button disabled={busy} onClick={props.upload}><Upload/>导入技能</button>
        <button onClick={()=>open({provider:'mcp'})}><Plug/>接入 MCP 服务</button>
        <hr/><button onClick={()=>extensions('cowork')}><Puzzle/>Cowork 插件</button>
        <button onClick={()=>extensions('dsh')}><Blocks/>DSH 插件</button>
        <button onClick={props.kits}><Wrench/>管理组合</button>
      </AddMenu>
    </PageToolbar>
    <div className="tool-filters">
      <div className="segmented">{[['all','全部'],['enabled','已启用'],['attention','需要处理']].map(([id,label])=>
        <button key={id} aria-pressed={state===id} className={state===id?'selected':''} onClick={()=>setState(id)}>{label}</button>)}</div>
      <div className="tool-actions">
        {!connections&&<button aria-pressed={filter==='builtin'} onClick={()=>{setFilter(filter==='builtin'?'':'builtin');setState('all');}}><LockKeyhole size={14}/>内置技能</button>}
        <label className={'tool-filter'+(filter&&filter!=='builtin'?' active':'')} title="按来源和任务筛选">
          <SlidersHorizontal size={16}/>{filter&&filter!=='builtin'&&<Check size={12}/>}
          <select aria-label="按来源和任务筛选" value={filter==='builtin'?'':filter} onChange={event=>setFilter(event.target.value)}>
            <option value="">全部来源</option><option value="enterprise">企业下发</option><option value="mcp">MCP 服务</option>
            <option value="local">可编辑技能</option><option value="hub">来自 SkillHub</option>
            <optgroup label="任务">{skillScenes.map(([id,label])=><option key={id} value={id}>{label}</option>)}</optgroup>
          </select>
        </label>
        {!connections&&<button onClick={()=>setView(view==='list'?'grid':'list')}>{view==='list'?<Grid2X2 size={15}/>:<List size={16}/>}{view==='list'?'卡片':'列表'}</button>}
      </div>
    </div>
    {filter&&filter!=='builtin'&&<button className="tool-clear" onClick={()=>setFilter('')}>{({enterprise:'企业下发',mcp:'MCP 服务',local:'可编辑技能',hub:'来自 SkillHub'} as Record<string,string>)[filter]||skillScenes.find(([id])=>id===filter)?.[1]} ×</button>}
    {props.feedback}
    {filter==='enterprise'&&!enterprise.length&&props.signedOut?<Empty icon={Building2} title="登录企业账号" detail="登录后可查看企业下发的工具。"><button className="primary" onClick={props.account}>打开企业账号</button></Empty>
      : !visible.length&&!busy?<Empty icon={Search} title="没有匹配的工具" detail=""><button className="secondary" onClick={reset}>清除筛选</button></Empty>
      : <>{group(featured,'常用')}{group(others,featured.length?'更多工具':undefined)}</>}
    <footer>{filter==='enterprise'?<button onClick={props.refresh}>刷新企业目录</button>:<button onClick={props.hub}><PackageOpen size={15}/>去 SkillHub 查找更多<ChevronRight size={14}/></button>}</footer>
  </div>;
}

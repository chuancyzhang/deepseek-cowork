import type {Message, RuntimeEvent} from './types';
import {objectValue} from './subagents.ts';
import {browserTitle} from './browserActivity.ts';

export type ParallelSubcallProgress = {index:number; name:string; status:string; duration:number; preview:string; preview_truncated?:boolean; error?:string};
export type SubcallProgress = Record<number, ParallelSubcallProgress>;
export type ParallelProgress = ReadonlyMap<string, SubcallProgress>;
export const toolStatuses:Record<string,string> = {ok:'已完成',completed:'已完成',error:'失败',failed:'失败',partial_error:'部分失败',denied:'已拒绝',cancelled:'已停止',unknown:'结果未确认',pending:'等待结果'};
export const parallelProgressKey = (runId:string,callId:string) => JSON.stringify([runId,callId]);
export const toolRunId = (message:Message,timingId?:string,activeRun?:string) => timingId || activeRun || message.meta?.request_id || message.meta?.turn_id || message.meta?.ui_turn_id || '';

export function parallelSubcallProgress(events:RuntimeEvent[]):ParallelProgress {
  const calls = new Map<string,SubcallProgress>();
  for (const event of events) {
    const data=event.data;
    if(event.type!=='observability' || data?.type!=='parallel_tool_subcall')continue;
    const key=parallelProgressKey(event.run_id || data.run_id,data.tool_call_id);
    const progress=calls.get(key) || {};
    progress[data.index]=data;
    calls.set(key,progress);
  }
  return calls;
}

export function parallelOutputText(value:any):string {
  if(typeof value==='string') {
    if(/^[\s]*[\[{]/.test(value)) {try{return parallelOutputText(JSON.parse(value));}catch{/* Plain text keeps its literal escapes. */}}
    return value;
  }
  if(Array.isArray(value))return value.map(parallelOutputText).filter(Boolean).join('\n');
  if(value && typeof value==='object') {
    for(const field of ['output_preview','content','stdout','text','matches','message','items']) {
      if(value[field])return parallelOutputText(value[field]);
    }
    if(Array.isArray(value.content_parts))return value.content_parts.filter((part:any)=>part.type==='text').map((part:any)=>part.text || '').join('\n');
    if(value.path)return value.path;
    return JSON.stringify(value,null,2);
  }
  return value == null ? '' : String(value);
}

export function parallelPreview(value:any) {
  const text=parallelOutputText(value).replace(/\r\n?/g,'\n').trim();
  const lines=text.split('\n').slice(0,8).join('\n');
  const preview=new TextDecoder().decode(new TextEncoder().encode(lines).slice(0,1024),{stream:true});
  return {text:preview,truncated:preview!==text};
}

export const historyTools = new Map([
  ['history_search',{title:'搜索聊天记录',kind:'search'}],
  ['history_read',{title:'查阅聊天',kind:'history'}],
]);
const actions:Record<string,{title:string;kind:string}> = {
  text_file_read:{title:'读取文件',kind:'file'},read_file:{title:'读取文件',kind:'file'},document_read:{title:'读取文档',kind:'file'},
  document_render:{title:'渲染文档',kind:'document'},
  workspace_list_files:{title:'查看目录',kind:'folder'},grep:{title:'搜索内容',kind:'search'},glob:{title:'查找文件',kind:'search'},
  view_image:{title:'查看图片',kind:'image'},
};
export type ParallelToolRow = {
  index:number;name:string;args:any;title:string;kind:string;target:string;paths:string[];
  status:string;state:string;failed:boolean;duration?:number;preview:string;truncated:boolean;error:string;
  hasResult:boolean;result:any;images:{path:string;name:string}[];
};

export function parallelToolRows(argumentsValue:any,resultValue:any,progress:SubcallProgress={},running=false):ParallelToolRow[] {
  const args=objectValue(argumentsValue),result=objectValue(resultValue);
  const calls=Array.isArray(args.calls)?args.calls:[];
  const results=new Map<number,any>((Array.isArray(result.results)?result.results:[]).map((item:any,index:number)=>[item.index ?? index,item]));
  const indices=[...new Set([...calls.map((_:any,index:number)=>index),...results.keys(),...Object.keys(progress).map(Number)])].sort((a,b)=>a-b);
  return indices.map(index=>{
    const call=calls[index] || {},final=results.get(index),live=progress[index],name=final?.name || live?.name || call.name || '工具调用';
    const parameters=objectValue(call.args),browser=browserTitle(name,parameters);
    const action=browser?{title:browser,kind:'browser'}:historyTools.get(name) || actions[name] || {title:name,kind:'tool'};
    const paths=[...new Set(['path','file_path','filename','file'].flatMap(key=>typeof parameters[key]==='string'?[parameters[key]]:[]))];
    const images=(final?.result?.content_parts || []).filter((part:any)=>part.type==='input_image' && typeof part.path==='string')
      .map((part:any)=>({path:part.path,name:part.name || part.path.split(/[\\/]/).pop()}));
    const status=final ? final.status || (final.error?'error':'ok') : live?.status || (running?'pending':'unknown');
    const preview=final?parallelPreview(final.result):{text:live?.preview || '',truncated:Boolean(live?.preview_truncated)};
    return {index,name,args:parameters,title:action.title,kind:action.kind,
      target:String(parameters.skill_name || parameters.pattern || parameters.query || paths[0] || ''),paths,
      status,state:toolStatuses[status] || status,failed:['error','failed','denied','partial_error'].includes(status),
      duration:final ? final.duration : live?.duration,preview:preview.text,truncated:preview.truncated,
      error:parallelOutputText(final ? final.error : live?.error),hasResult:Boolean(final),result:final?.result ?? final,images};
  });
}

export function parallelToolTitle(rows:ParallelToolRow[]) {
  if(!rows.length)return '并行查询';
  if(rows.every(row=>row.kind==='document'))return `同时渲染 ${rows.length} 个文档`;
  if(rows.every(row=>row.kind==='file'))return `同时读取 ${rows.length} 个文件`;
  if(rows.every(row=>row.kind==='image'))return `同时查看 ${rows.length} 张图片`;
  return `同时执行 ${rows.length} 项查询`;
}

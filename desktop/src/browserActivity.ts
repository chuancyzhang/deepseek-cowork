import type {Message,RuntimeEvent} from './types';
import {messageText,toolErrorText} from './runtime.ts';
import {objectValue} from './subagents.ts';

const actions: Record<string,string> = {
  click:'点击', double_click:'双击', click_at:'点击指定位置', hover:'指向', check:'勾选',
  fill:'填写', type:'输入', select:'选择', key:'按键', scroll:'滚动网页', scroll_into_view:'滚动到',
  drag:'拖动', drag_at:'拖动指定位置', dialog:'处理网页对话框', batch:'批量操作', resolve_unknown:'核实上次操作',
};
const tools: Record<string,string> = {
  browser_observe:'查看网页', browser_navigate:'访问网页', browser_wait:'等待网页响应',
  browser_read:'读取网页', browser_open:'打开网页', browser_close:'关闭网页', browser_file:'处理网页文件', browser_action:'操作网页',
};
const concise=(value:unknown)=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,60):'';
export function browserTitle(name:string,args:any,elementName='') {
  if(!Object.hasOwn(tools,name)||name==='browser_open'&&args.kind!=='web')return '';
  const target=args.target||args.condition?.target;
  // Never echo typed text, form values, URL queries or selectors into the chat.
  const label=concise(target?.name)||concise(target?.label)||concise(target?.text)||concise(elementName);
  const subject=label?'「'+label+'」':'';
  if(name==='browser_action'){
    const verb=args.action==='check'&&args.checked===false?'取消勾选':Object.hasOwn(actions,args.action)?actions[args.action]:'操作网页';
    return verb+subject;
  }
  if(name==='browser_file'){
    const file=typeof args.path==='string'?concise(args.path.split(/[\\/]/).pop()):'';
    if(args.operation==='download')return file?'下载「'+file+'」':'下载文件'+subject;
    if(args.operation==='upload')return '上传文件'+subject;
  }
  if(name==='browser_read'&&args.mode==='table')return '读取表格'+subject;
  if(name==='browser_wait'&&subject)return '等待'+subject;
  if(name==='browser_open'||name==='browser_navigate'){
    if(args.navigation==='reload')return '刷新网页';
    if(args.navigation==='back')return '返回上一页';
    if(args.navigation==='forward')return '前进到下一页';
    try {const host=new URL(args.url).hostname;if(host)return tools[name]+' '+host;} catch {/* Local file or partial invocation. */}
  }
  return tools[name]+subject;
}

export type BrowserStep = {
  id:string; message:Message; title:string; action:string; issue:string; waiting:boolean;
  running:boolean; note:string; image?:string;
};
export type BrowserGroup = {run:string; tab:string; steps:BrowserStep[]; closed:boolean; latest:boolean};

// Keep original message anchors and tool ids. A null entry belongs to the first
// call's disclosure. Text, other tools and a change of tab end a group.
export function browserGroups(messages:Message[],results:Map<string|undefined,Message>,running:boolean,defaultRun:string,interactive?:Set<string|undefined>) {
  const rows=new Map<string,BrowserGroup|null>();
  const observed=new Map<string,any>();
  const latest=new Map<string,BrowserGroup>();
  const calls=new Set(messages.flatMap(m=>(m.tool_calls||[]).map(t=>t.id)));
  let group:BrowserGroup|undefined;
  for(const message of messages){
    if(message.role!=='tool'&&(message.reasoning_content||messageText(message.content)||message.role!=='assistant'))group=undefined;
    const orphan=message.role==='tool'&&message.tool_call_id&&!calls.has(message.tool_call_id);
    for(const call of orphan?[{id:message.tool_call_id,name:message.meta?.tool_name}]:(message.tool_calls||[])){
      const result=results.get(call.id);
      const name=call.function?.name||call.name||result?.meta?.tool_name;
      if(!call.id||interactive?.has(call.id)||!Object.hasOwn(tools,name)){group=undefined;continue;}
      const args=objectValue(call.function?.arguments??call.arguments??call.args);
      const data=objectValue(result?.result_obj??result?.content);
      const run=message.meta?.request_id||message.meta?.turn_id||message.meta?.ui_turn_id||defaultRun;
      const tab=String(data.tab?.id||data.tab_id||args.tab_id||data.observation?.tab_id||'');
      const key=JSON.stringify([run,tab]);
      if(name==='browser_close'&&!latest.has(key)){group=undefined;continue;}
      const before=observed.get(key);
      const ref=args.target?.element_id||args.element_id;
      const element=ref&&before?.page_version===args.page_version&&Array.isArray(before?.elements)
        ?before.elements.find((e:any)=>e.id===ref):undefined;
      const title=browserTitle(name,args,element?.name);
      if(!title){group=undefined;continue;}
      if(tab&&(data.observation||data.page_version))observed.set(key,data.observation||data);
      if(!group||!tab||tab!==group.tab||group.run!==run||group.closed){
        const prior=latest.get(key);
        if(prior)prior.latest=false;
        group={run,tab,steps:[],closed:false,latest:true};
        latest.set(key,group);
        rows.set(call.id,group);
      }else rows.set(call.id,null);
      const last=data.status==='incomplete'&&Array.isArray(data.results)?data.results.at(-1):data;
      const waiting=!!data.unresolved_action||data.effect_state==='unknown'||data.status==='unknown'||
        (data.status==='incomplete'&&last?.executed===true)||(!result&&!running);
      const failed=result?.meta?.failed||data.ok===false||data.error||['failed','error','denied','incomplete'].includes(data.status);
      const reason=toolErrorText(data.error||last?.error||data.message).slice(0,220);
      const issue=waiting?(reason&&/核对|核实|重复/.test(reason)?reason:[reason,'请先核对网页或文件，避免重复提交。'].filter(Boolean).join(' ')):
        failed?reason||'操作未完成，请查看详情。':
        data.dialog?'网页正在等待处理对话框。':
        data.value_matches===null||data.value_matches===false?concise(data.note)||'请核对网页中的实际值。':'';
      const note=issue?'':data.preparation?.scrolled?'已滚动到目标并重新核对位置。':
        data.preparation?.moved?'目标位置发生变化，已等到它稳定。':'';
      const image=Array.isArray(data.content_parts)?data.content_parts.find((part:any)=>part?.type==='input_image'&&typeof part.path==='string')?.path:undefined;
      group.steps.push({id:call.id,message,title,action:name==='browser_action'?args.action:name==='browser_file'?args.operation:name,
        issue,waiting,running:!result&&running,note,image});
      group.closed=name==='browser_close'&&!!result&&!failed;
    }
  }
  return rows;
}

// Only show an in-flight action belonging to this parent run. The child journal
// remains the source of the complete history and the result of each operation.
export function activeBrowserTasks(events:RuntimeEvent[],run?:string) {
  const current=new Map<string,string>();
  for(const event of events) {
    const data=event.data;
    if(!run||event.type!=='agent_state'||event.run_id!==run||!data?.agent_id)continue;
    if(data.event_type==='tool_call'){
      const title=browserTitle(data.tool_name,objectValue(data.tool_args));
      if(title){current.set(data.agent_id,title);continue;}
    }
    if(data.event_type==='tool_call'||data.event_type==='tool_result'||data.runtime_status!=='running')
      current.delete(data.agent_id);
  }
  return current;
}

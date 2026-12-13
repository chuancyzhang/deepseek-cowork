import {exportMethod,exportTask,importMethod,importTask} from './expertMethod.ts';
import type {Board,View} from '../board';

export type Part={kind:'skill'|'expert'|'mcp';key:string;name:string};
export type Kit={id:string;name:string;parts:Part[]};
export type Component=Pick<Part,'name'|'kind'>;
export type SharedApp={kind:'app';name:string;version:string;hash:string;sha256:string;permissions:string[];count:number};
export type Shared=
  | SharedApp
  | {kind:'task';name:string;prompt:string;requires_files?:boolean}
  | {kind:'expert';name:string;instructions:string}
  | {kind:'kit';name:string;parts:Component[]}
  | {kind:'board';name:string;columns:string[];options:View[]};
export const names={app:'工作台应用',task:'常用任务',expert:'专家或团队',kit:'能力组合',board:'看板'};
const invalid=()=>Error('做法不完整或格式不受支持，未更改本机内容。');
function field(value:unknown){
  if(typeof value!=='string'||!value.trim()||value.length>500)throw invalid();
  return value.trim();
}
export function shareBoard(board:Board):Shared{
  return {kind:'board',name:board.title,columns:board.columns,options:board.options};
}
// Only export public descriptions. Bindings, file paths, sample rows and filters stay local.
export function encodeShare(value:Shared){
  let payload:unknown;
  if(value.kind==='app'){
    if(!/^[a-f0-9]{64}$/.test(value.hash)||!/^[a-f0-9]{64}$/.test(value.sha256)||!/^\d+\.\d+\.\d+$/.test(value.version)
      ||!Number.isInteger(value.count)||value.count<1||value.count>512||!Array.isArray(value.permissions)||value.permissions.length>32||
      value.permissions.some(p=>typeof p!=='string'||!/^[a-z.]{1,64}$/.test(p))||field(value.name).length>80)throw invalid();
    payload={name:field(value.name),hash:field(value.hash),sha256:field(value.sha256),version:field(value.version),
      count:value.count,permissions:value.permissions};
  }else if(value.kind==='task')payload=JSON.parse(exportTask(value));
  else if(value.kind==='expert')payload=JSON.parse(exportMethod(value));
  else if(value.kind==='kit'){
    if(!Array.isArray(value.parts)||!value.parts.length||value.parts.length>100||
      value.parts.filter(p=>p.kind==='expert').length>1)throw invalid();
    payload={name:field(value.name),parts:value.parts.map(p=>{
      if(!['skill','expert','mcp'].includes(p.kind))throw invalid();
      return {name:field(p.name),kind:p.kind};
    })};
  }else if(value.kind==='board'){
    if(!Array.isArray(value.columns)||!value.columns.length||value.columns.length>80||
      !Array.isArray(value.options)||!value.options.length||value.options.length>3)throw invalid();
    const columns=value.columns.map(field);
    if(new Set(columns).size!==columns.length)throw invalid();
    payload={name:field(value.name),columns,options:value.options.map(o=>{
      if(!['list','cards','summary'].includes(o.kind)||!columns.includes(o.field))throw invalid();
      return {field:o.field,kind:o.kind,title:field(o.title),why:field(o.why),cost:field(o.cost)};
    })};
  }else throw invalid();
  const body=JSON.stringify({format:'cowork.shared.v1',kind:value.kind,payload});
  if(body.length>190000)throw invalid();
  if(value.kind==='kit'||value.kind==='board')exportMethod({name:value.name,instructions:body});
  return body;
}
function sameFields(a:unknown,b:unknown):boolean{
  if(a===b)return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  return Object.keys(a).length===Object.keys(b).length&&Object.entries(a).every(([k,v])=>
    Object.prototype.hasOwnProperty.call(b,k)&&sameFields(v,(b as Record<string,unknown>)[k]));
}
export function decodeShare(body:string):Shared{
  try{
    if(typeof body!=='string'||body.length>200000)throw invalid();
    const parsed=JSON.parse(body);
    const {format,kind,payload}=parsed;
    if(format!=='cowork.shared.v1'||!['task','expert','kit','board','app'].includes(kind))throw invalid();
    const result:Shared=kind==='task'?{kind,...importTask(JSON.stringify(payload))}:
      kind==='expert'?{kind,...importMethod(JSON.stringify(payload))}:{...payload,kind};
    // Keep the export allowlist, but ignore transport whitespace and key order.
    if(!sameFields(parsed,JSON.parse(encodeShare(result))))throw invalid();
    return result;
  }catch{throw invalid();}
}
const permissionLabels:Record<string,string>={
  backend:'运行本机代码，可联网并读写文件',
  'document.read':'读取文档','document.edit':'修改文档','conversations.read':'读取聊天','conversations.write':'管理聊天',
  'runs.control':'发送和停止任务','drafts.read':'读取草稿','drafts.write':'修改草稿','files.read':'读取文件','files.write':'写入文件',
  'management.read':'读取管理信息','management.write':'修改设置和配置',navigation:'页面导航',theme:'主题',dialogs:'文件选择和对话框',desktop:'控制工作区'
};
export function describe(value:Shared){
  switch(value.kind){
    case 'app':return [value.name+' · v'+value.version,value.count+' 个应用文件 · '+value.hash.slice(0,12),
      '声明的权限',...value.permissions.map(p=>'· '+(permissionLabels[p]||p))].join('\n');
    case 'task':return [value.name,value.requires_files?'每次提供新文件':'按做法准备资料',value.prompt].join('\n');
    case 'expert':return [value.name,'接收后自行配置技能并启用',value.instructions].join('\n');
    case 'kit':return [value.name,'请在本机对应每一项能力',...value.parts.map(p=>({skill:'技能',mcp:'连接器',expert:'专家'})[p.kind]+' · '+p.name)].join('\n');
    case 'board':return [value.name,'自备表格，列名和顺序应为 '+value.columns.join('、'),
      ...value.options.map(o=>[o.title,({list:'明细',cards:'卡片',summary:'汇总'})[o.kind],o.field,o.why,o.cost].join(' · '))].join('\n');
  }
}
export function shareDiff(a:Shared,b:Shared){
  const before=describe(a).split('\n'),after=describe(b).split('\n');
  if(a.kind===b.kind&&before.join('\n')===after.join('\n'))return '说明一致。';
  const old=new Set(before),next=new Set(after);
  const changes=[...before.filter(t=>!next.has(t)).map(t=>'− '+t),...after.filter(t=>!old.has(t)).map(t=>'＋ '+t)];
  if(a.kind!==b.kind)changes.unshift(names[a.kind]+' → '+names[b.kind]);
  return changes.join('\n')||'顺序或重复次数有变化，请对照两版全文。';
}

import { Activity, Cpu, Puzzle, BookOpen, Boxes, Folder, KeyRound, MessageSquare, Palette, Plug, Settings2 } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

type Page = { id: string; label: string; icon: LucideIcon; aliases?: string; fields?: [string,string,string?][] };
export type DiagnosticTab = 'jobs' | 'logs';
export type SettingTarget = { page: string; anchor?: string; subTab?: DiagnosticTab };
export const sections: {label:string; pages:Page[]}[] = [
  {label:'日常',pages:[
    {id:'appearance',label:'外观与阅读',icon:Palette,fields:[
      ['mode','明暗模式','深色 浅色 跟随系统 主题'],['font_scale','字号缩放','大小 放大'],['density','界面密度','紧凑 留白'],
      ['font_family','界面字体'],['mono_font_family','代码字体'],['creation','主题与工作台设计','创造模式 配色 导入主题']]},
    {id:'preferences',label:'回答偏好',icon:MessageSquare,fields:[['soul','回答个性与偏好','语气 风格']]},
    {id:'memory',label:'长期记忆',icon:BookOpen,fields:[['summary','记忆摘要','全局记忆 项目摘要'],['memory.generate','从历史更新']]}
  ]},
  {label:'模型与连接',pages:[
    {id:'engine',label:'执行引擎',icon:Cpu,aliases:'DeepSeek Harness DSH Cowork 插件',fields:[['execution_engine','执行引擎']]},
    {id:'models',label:'模型与服务',icon:Boxes,aliases:'服务商 默认模型',fields:[['api_key','填写 API Key','apikey 密钥'],['account','账号登录']]},
    {id:'connections',label:'管理连接',icon:Plug,aliases:'工具 API Key MCP 服务 令牌 凭据'},
    {id:'extensions',label:'扩展管理',icon:Puzzle,aliases:'Cowork 插件 DSH 插件'},
    {id:'im',label:'消息连接',icon:Plug,aliases:'渠道 飞书 企微 企业微信 钉钉 QQ 微信'}
  ]},
  {label:'数据与安全',pages:[
    {id:'storage',label:'文件与存储',icon:Folder,fields:[['default_workspace','默认工作区','工作目录 文件夹'],['chat_workspace_root','独立聊天目录','工作目录'],['history_dir','聊天记录与记忆目录'],['data_dir','应用数据目录']]},
    {id:'variables',label:'常用文本',icon:KeyRound,fields:[['add_variable','添加文本','插入变量 凭据']]},
  ]},
  {label:'系统维护',pages:[
    {id:'diagnostics',label:'诊断与日志',icon:Activity},
    {id:'update',label:'更新与关于',icon:Settings2,aliases:'版本 检查更新'}
  ]}
];
export function resolveSettingsRoute(id:string, last:DiagnosticTab): SettingTarget {
  if (id==='jobs' || id==='logs') return {page:'diagnostics',subTab:id};
  if (id==='diagnostics') return {page:id,subTab:last};
  return {page:sections.some(s=>s.pages.some(p=>p.id===id)) ? id : 'appearance'};
}
type Result = SettingTarget & {label:string; path:string; terms:string};
const index: Result[] = sections.flatMap(section => section.pages.flatMap(page => {
  const path = section.label+' › '+page.label;
  return [{page:page.id,label:page.label,path:section.label,terms:page.aliases || ''},
    ...(page.fields || []).map(([anchor,label,aliases])=>({page:page.id,anchor,label,path,terms:aliases || ''}))];
}));
index.push(
  {page:'enterprise',label:'企业账号',path:'账号与设置',terms:'企业登录 授权'},
  {page:'diagnostics',subTab:'jobs',label:'后台操作',path:'系统维护 › 诊断与日志',terms:'任务 进度 失败 取消'},
  {page:'diagnostics',subTab:'logs',label:'运行日志',path:'系统维护 › 诊断与日志',terms:'查询 排错'},
  {page:'diagnostics',subTab:'logs',anchor:'logs.export',label:'导出日志',path:'系统维护 › 诊断与日志 › 运行日志',terms:'诊断记录'}
);
export function searchSettings(query:string) {
  const key=query.trim().toLocaleLowerCase();
  if (!key) return [];
  if (sections.some(section => section.label === key)) return index.filter(item => item.path === key);
  const words = key.split(/\s+/);
  return index.filter(item => {
    const text = [item.label,item.terms,item.path].join(' ').toLocaleLowerCase();
    return words.every(word => text.includes(word));
  });
}

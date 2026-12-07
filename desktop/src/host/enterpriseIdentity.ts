import type {Model} from '../types';

export function brandedModel(model: Model, brandName?: string): Model {
  if (!brandName || !model.id.startsWith('enterprise:')) return model;
  const channel = brandName + ' · 企业';
  return {...model, channel_display_name:channel, label:channel + ' / ' + (model.display_name || model.model_name)};
}

export type EnterpriseStatus = {
  generation?: string;
  connection?: {platform_name:string; platform_url:string};
  connection_source?: string;
  previous_connection?: {platform_name:string; platform_url:string};
  member?: {name?:string; display_name?:string; username?:string};
  expires_at?:number; connection_error?:string;
  chat_audit_sync?: {pending?:number; failed?:number};
};

export function enterpriseIdentity(state: EnterpriseStatus | null, statusFailure: string, signedIn: boolean, packageBrandName?: string) {
  const base = {
    title:'账号与设置', detail:'', heading:'本地使用', subtitle:'个人数据保存在本机', action:'企业账号',
    initial:'', switching:false, warning:false, authorized:false, showLogout:false, unconnected:false,
  };
  if (statusFailure || state?.connection_error) return {...base, heading:'账号状态暂不可用', subtitle:''};
  if (!state) return {...base, heading:'正在读取企业账号', subtitle:''};
  if (state.previous_connection) return {
    ...base, heading:'企业连接待切换', detail:'企业连接待切换', subtitle:'安装包企业与本机记录不同',
    action:'处理企业连接', switching:true, warning:true,
  };
  const company = packageBrandName ?? state.connection?.platform_name?.trim();
  if (state.member) {
    const {name, display_name, username} = state.member;
    const label = [name, display_name, username].map(value=>value?.replace(/^[\s\p{Cf}]+|[\s\p{Cf}]+$/gu,'')).find(Boolean);
    const title = label || '企业成员';
    return {
      ...base, title, heading:title, detail:signedIn ? company || '' : '登录已过期',
      subtitle:[company, signedIn ? '已登录' : '授权已过期'].filter(Boolean).join(' · '),
      action:signedIn ? '企业账号' : '重新登录企业账号', initial:label ? Array.from(label)[0].toLocaleUpperCase() : '',
      authorized:signedIn, warning:!signedIn, showLogout:true,
    };
  }
  if (state.connection) return {
    ...base, heading:company || '企业账号', detail:['未登录',company].filter(Boolean).join(' · '),
    subtitle:'尚未登录企业账号', action:'登录企业账号',
  };
  return {...base, unconnected:true};
}

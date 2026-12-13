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
  member?: {id?:string; member_id?:string; name?:string; display_name?:string; username?:string};
  expires_at?:number; connection_error?:string;
  protection?: {features:string[]; categories:string[]; events:{timestamp:number;message:string;counts?:Record<string,number>}[]};
  chat_audit_sync?: {pending?:number; failed?:number};
};

export function enterpriseIdentity(state: EnterpriseStatus | null, statusFailure: string, signedIn: boolean, packageBrandName?: string) {
  const base = {
    title:'本地使用', detail:'', heading:'本地使用', subtitle:'', action:'连接企业',
    initial:'', switching:false, warning:false, authorized:false, showLogout:false, unconnected:false,
  };
  if (statusFailure || state?.connection_error) return {...base, title:'账号状态暂不可用', heading:'账号状态暂不可用', action:'企业账号'};
  if (!state) return {...base, title:'正在读取企业账号', heading:'正在读取企业账号', action:'企业账号'};
  const company = packageBrandName ?? state.connection?.platform_name?.trim();
  if (state.previous_connection) return {
    ...base, title:company || '企业账号', heading:company || '企业账号', detail:'待切换',
    action:'切换企业', switching:true, warning:true,
  };
  if (state.member) {
    const {name, display_name, username} = state.member;
    const label = [name, display_name, username].map(value=>value?.replace(/^[\s\p{Cf}]+|[\s\p{Cf}]+$/gu,'')).find(Boolean);
    const title = label || '企业成员';
    return {
      ...base, title, heading:title, detail:signedIn ? company || '' : '已过期',
      subtitle:company || '',
      action:signedIn ? '企业账号' : '重新登录', initial:label ? Array.from(label)[0].toLocaleUpperCase() : '',
      authorized:signedIn, warning:!signedIn, showLogout:true,
    };
  }
  if (state.connection) return {
    ...base, title:company || '企业账号', heading:company || '企业账号', detail:'未登录', action:'登录',
  };
  return {...base, unconnected:true};
}

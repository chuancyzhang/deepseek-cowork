import type {HostStore} from './host/store';
import {conversationAt} from './host/conversations';
import {isActive} from './runtime';
import {emptyWorkspace, type WorkspaceView} from './Workspace';

export type SideTab = {id:string; title:string; sourceId?:string; answerId?:string; created?:boolean; closed?:boolean};

/** Workspace placement belongs to the owner even when a request finishes after navigation. */
export function updateSideTabs(host:HostStore, owner:string, update:(view:WorkspaceView)=>Partial<WorkspaceView>) {
  const key=host.sessionKey('workspaceView',owner);
  const view=host.get<WorkspaceView>(key,emptyWorkspace);
  host.set(key,{...view,...update(view)});
}

export function showSideTab(host:HostStore, owner:string, tab:SideTab) {
  updateSideTabs(host,owner,view=>{
    const tabs=view.sideTabs || [];
    const existing=tabs.find(item=>item.id===tab.id);
    return {sideTabs:[...tabs.filter(item=>item.id!==tab.id),{...tab,...existing,closed:false}],
      selected:'side:'+tab.id,newOpen:false};
  });
  host.set(host.sessionKey('workspaceOpen',owner),true);
}

export function newSideTab(host:HostStore, owner:string, answerId?:string) {
  const chat=conversationAt(host,owner);
  const firstRun=!answerId && chat && !chat.has_more && !chat.has_newer &&
    (!chat.messages?.length || chat.run && isActive(chat.run.status) &&
      chat.messages.find(m=>m.role==='user')?.id===chat.run.message_id);
  showSideTab(host,owner,{id:crypto.randomUUID().replaceAll('-',''),sourceId:firstRun?undefined:owner,answerId,title:'新侧边聊天'});
}

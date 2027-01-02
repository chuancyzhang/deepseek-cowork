import type {Conversation,HostEvent,Run,RuntimeEvent,MediaTask} from '../types';
import type {HostStore,Update} from './store';
import {mergeEvents,isActive} from '../runtime.ts';
import {mergeReviews,type ReviewSummary} from '../reviews.ts';
import type {WorkspaceView} from '../Workspace';

export function presentOpenedBrowser(store:HostStore,event:HostEvent,initial:()=>WorkspaceView) {
  const cid=event.conversation_id;
  if(event.event!=='browser_opened' || !cid || !event.run_id || !event.data?.tab_id || event.data.agent_id)return false;
  const run=store.get<Record<string,Run>>('runs',{})[cid];
  if(run && run.id!==event.run_id)return false;
  const owner=event.owner_conversation_id||cid;
  const key=store.sessionKey('workspaceView',owner),view=store.get<WorkspaceView>(key,initial);
  const childRunKey=store.sessionKey('browserPresentedRun',cid);
  if((owner===cid?view.browserPresentedRun:store.get(childRunKey,''))===event.run_id)return false;
  const show=owner===store.get('navigation:selected','') && store.get('navigation:route','chat')==='chat'
    && !view.browserPresentationSuppressed && (owner===cid?view.selected==='new':view.selected==='side:'+cid&&store.get(store.sessionKey('workspaceOpen',owner),false));
  if(owner!==cid)store.set(childRunKey,event.run_id);
  if(show||owner===cid)store.set(key,{...view,...(owner===cid?{browserPresentedRun:event.run_id}:{}),...(show?{selected:'workbench:'+event.data.tab_id}:{})});
  if(show)store.set(store.sessionKey('workspaceOpen',owner),true);
  return show;
}

export function mergeMediaTasks(previous:MediaTask[], incoming:MediaTask[]) {
  const merged = new Map(previous.map(item => [item.id, item]));
  let changed = false;
  for (const item of incoming) {
    const prior = merged.get(item.id);
    const newer = item.revision != null ? prior?.revision == null || item.revision > prior.revision
      : prior?.revision == null && item.updated_at > (prior?.updated_at ?? 0);
    if (!prior || newer) {
      merged.set(item.id, item);
      changed = true;
    }
  }
  return changed ? [...merged.values()].sort((a,b) => a.created_at - b.created_at) : previous;
}

export function receiveMediaTasks(store:HostStore, cid:string, tasks:MediaTask[]) {
  store.set<MediaTask[]>(store.sessionKey('media_tasks', cid), previous =>
    mergeMediaTasks(previous || [], tasks.filter(task => task.conversation_id === cid)));
}

/** Backend snapshots and durable increments enter the same host projection. */
export function receiveRun(store:HostStore,run:Run|null,id:string) {
  const previous=store.get<Record<string,Run>>('runs',{})[id];
  if(run && previous && (run.id===previous.id ? (run.updated_at||0)<(previous.updated_at||0) : (run.created_at||0)<(previous.created_at||0)))return;
  if(!run&&previous)return; // A snapshot without a run cannot erase a later accepted run.
  if(run)store.set<Record<string,Run>>('runs',value=>({...value,[id]:run}));
}
export function conversationAt(store:HostStore,id:string):Conversation|null {
  const value=store.get<Conversation|null>(store.sessionKey('current',id),null);
  return value?{...value,run:store.get<Record<string,Run>>('runs',{})[id]||null,reviews:store.get<ReviewSummary[]>(store.sessionKey('reviews',id),[]),media_tasks:store.get<MediaTask[]>(store.sessionKey('media_tasks',id),[])}:null;
}
export function receiveConversation(store:HostStore,id:string,update:Update<Conversation|null>) {
  const previous=conversationAt(store,id),value=typeof update==='function'?update(previous):update;
  if(!value){store.set(store.sessionKey('current',id),null);return;}
  if(value.run===null&&!isActive(previous?.run?.status))store.set<Record<string,Run>>('runs',runs=>Object.fromEntries(Object.entries(runs).filter(([key])=>key!==id)));
  if('run' in value)receiveRun(store,value.run||null,id);
  const {run,reviews,media_tasks,...body}=value;
  if(media_tasks)receiveMediaTasks(store,id,media_tasks);
  if(reviews)store.set<ReviewSummary[]>(store.sessionKey('reviews',id),previous=>mergeReviews(previous||[],reviews));
  store.set(store.sessionKey('current',id),body);
}
export function receiveEvents(store:HostStore,batch:HostEvent[]) {
  const grouped=new Map<string,RuntimeEvent[]>();
  for(const event of batch){
    const id=event.conversation_id;if(!id)continue;
    if(event.run)receiveRun(store,event.run,id);
    if(event.event==='media_task' && event.data?.id)receiveMediaTasks(store,id,[event.data]);
    if(event.event==='review_changed' && event.data?.id)store.set<ReviewSummary[]>(store.sessionKey('reviews',id),previous=>mergeReviews(previous||[],[event.data]));
    if(event.event!=='runtime')continue;
    if(!grouped.has(id))grouped.set(id,[]);grouped.get(id)!.push(event.data);
    const key=store.sessionKey('interaction',id);
    if(event.data.type==='interaction_request')store.set(key,event.data.data);
    if(event.data.type==='interaction_finished')store.set<any>(key,(previous:any)=>previous?.request_id===event.data.data?.request_id?null:previous);
  }
  for (const [id,events] of grouped) {
    const selected=store.get<string>('navigation:selected','');
    const detached=store.get<Conversation|null>(store.sessionKey('current',id),null)?.has_newer;
    store.set<RuntimeEvent[]>(store.sessionKey('events',id),previous=>{
      const merged=mergeEvents(previous || [],events);
      if (store.get(store.sessionKey('sideReading',id),false) || id===selected && (!detached || store.get(store.sessionKey('windowReads',id),0))) return merged;
      // Reopening reads the durable run. Keep recent activity and pending controls for the overview.
      if (merged.length<=128) return merged;
      const tail=merged.slice(-96);
      const pending=store.get<any>(store.sessionKey('interaction',id),null);
      const request=pending && merged.findLast(e=>e.type==='interaction_request' && e.data?.request_id===pending.request_id);
      return request && !tail.includes(request) ? [request,...tail] : tail;
    });
  }
}

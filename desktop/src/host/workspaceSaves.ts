import type {WorkspaceView} from '../Workspace';

type Tab = {path:string; name:string; untitled:boolean; text:string; saved:string; fingerprint:string};
type Snapshot = {
  editors:Tab[]; workspace:WorkspaceView; activeFile:string; workspaceOpen:boolean;
  creationOpen:boolean; creationTab:string; creationScope:string; readingAnchor:unknown; scrollTop:number;
};

/** Only unrecoverable contents need an optimistic write. Paths to clean files
 * can be reopened from disk. Side tabs own the keys for unsent side chats. */
export function splitWorkspace({editors, workspace, ...display}:Snapshot) {
  const {creationPlan, reviewEdits, sideTabs=[], task, agents, ...panels} = workspace;
  const {drafts:taskDrafts, ...taskView} = task;
  const {drafts:agentDrafts, ...agentView} = agents || {};
  const work = {
    editors:editors.filter(item=>item.untitled || item.text!==item.saved),
    workspace:{creationPlan,reviewEdits,
      // Created side chats can be rediscovered. Only unsent chats need
      // durable links to their local input, independent of tab visibility.
      sideTabs:sideTabs.filter(tab=>!tab.created).map(({id,title,sourceId,answerId})=>({id,title,sourceId,answerId})),
      task:taskDrafts && {drafts:taskDrafts}, agents:agentDrafts && {drafts:agentDrafts}},
  };
  const layout = {...display,openFiles:editors.map(item=>item.path),
    workspace:{...panels,sideTabs,task:taskView,agents:agents && agentView}};
  return {work, layout};
}

type Work = ReturnType<typeof splitWorkspace>['work'];
type Layout = ReturnType<typeof splitWorkspace>['layout'];
type Call = (method:string, params:unknown)=>Promise<{revision:number}>;

// An editor flush or a panel remount may rebuild unchanged plain JSON data.
const sameValue=(a:unknown,b:unknown)=>a===b || JSON.stringify(a)===JSON.stringify(b);

function sameWork(a:Work,b:Work) {
  const x=a.workspace,y=b.workspace;
  return sameValue(x.creationPlan,y.creationPlan) && sameValue(x.reviewEdits,y.reviewEdits) &&
    sameValue(x.sideTabs,y.sideTabs) &&
    sameValue(x.task?.drafts,y.task?.drafts) && sameValue(x.agents?.drafts,y.agents?.drafts) &&
    a.editors.length===b.editors.length && a.editors.every((item,i)=>{
      const next=b.editors[i];
      return item.path===next.path && item.name===next.name && item.untitled===next.untitled &&
        item.text===next.text && item.saved===next.saved && item.fingerprint===next.fingerprint;
    });
}

export function stateLog(stage:string, id:string, details:Record<string,unknown>={}) {
  console.info('conversation_state '+JSON.stringify({stage,conversation_id:id,...details}));
}

/** A session exists only after its editors are restored. Serialize capture as
 * well as persistence, so an older, slower editor export cannot win. */
export class WorkspaceSaves {
  private sessions=new Map<string,{revision?:number; saved:Work; queue:Promise<void>}>();
  private layouts=new Map<string,{pending?:Layout; running?:Promise<void>; saved?:string}>();
  private call:Call;
  private warn:(id:string)=>void;
  constructor(call:Call,warn:(id:string)=>void) {this.call=call;this.warn=warn;}

  ready(id:string) {return this.sessions.has(id);}
  opening(id:string) {this.sessions.delete(id);}
  restore(id:string,revision:number|undefined,snapshot:Snapshot) {
    this.sessions.set(id,{revision,saved:splitWorkspace(snapshot).work,queue:Promise.resolve()});
  }
  ids() {return this.sessions.keys();}

  save(id:string, capture:()=>Promise<Snapshot>) {
    const session=this.sessions.get(id);
    if(!session)return Promise.resolve(); // The opening state is read-only.
    const save=async()=>{
      if(session!==this.sessions.get(id))return;
      const {work,layout}=splitWorkspace(await capture());
      if(session!==this.sessions.get(id))return;
      if(!sameWork(session.saved,work)) {
        const revision=session.revision;
        if(revision===undefined || !Number.isInteger(revision) || revision< -1)
          throw Error('工作区尚未取得保存版本，编辑仍保留。请先复制或另存，再重新打开聊天。');
        stateLog('work_save',id,{revision});
        const receipt=await this.call('view.save',{conversation_id:id,revision,value:work});
        if(receipt.revision!==revision+1)throw Error('工作区修改尚未确认保存，请保留当前编辑并核对。');
        session.revision=receipt.revision;
        session.saved=work;
        stateLog('work_saved',id,{revision:receipt.revision});
      }
      this.remember(id,layout);
    };
    session.queue=session.queue.then(save,save).catch(failure=>{
      stateLog('work_failed',id,{revision:session.revision,reason:failure.name});
      throw failure;
    });
    return session.queue;
  }

  // Only the newest queued layout matters. A slow or failed write must never
  // hold up navigation, edits or a different conversation.
  private remember(id:string, layout:Layout) {
    const state=this.layouts.get(id) || {};
    this.layouts.set(id,state);
    state.pending=layout;
    if(state.running)return;
    const drain=async()=>{
      while(state.pending) {
        const value=state.pending;
        state.pending=undefined;
        const key=JSON.stringify(value);
        if(key===state.saved)continue;
        try {
          await this.call('view.layout',{conversation_id:id,value});
          state.saved=key;
        } catch(failure) {
          stateLog('layout_failed',id,{reason:(failure as Error).name});
          this.warn(id);
        }
      }
    };
    state.running=drain().finally(()=>{
      state.running=undefined;
      if(state.pending)this.remember(id,state.pending);
    });
  }
}

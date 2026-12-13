import {useSyncExternalStore} from 'react';
import {useWorkbench} from '../host/Host';
import {useHostField} from '../host/context';
import {conversationAt} from '../host/conversations';
import {appScope,pathKey,projectLayoutPath,chatWorkspace,appChatMatches,projectPaths} from '../projects';
import type {Conversation,Plugin,ProjectRecord} from '../types';
import {appDesign,type AppVersion,type SavedApp} from './registry';

const call=<T,>(method:string,params?:unknown)=>window.cowork.call<T>(method,params);
export type SaveApp={target?:SavedApp;teamSource?:string;name?:string;designId?:string;open?:boolean};
export type AppPreview={version:AppVersion;app?:SavedApp;name:string};
type DialogState={kind:'link';app:SavedApp;project?:ProjectRecord}|{kind:'project';project:ProjectRecord}|{app:SavedApp;kind:'rename'|'versions'|'copy'}|null;

export function useApps(){
  const c=useWorkbench(),{registry,host,selectedId,saves}=c;
  useSyncExternalStore(registry.subscribe,registry.snapshot);
  const [working,setWorking]=useHostField('apps:busy',false);
  const [dialog,setDialog]=useHostField<DialogState>('apps:dialog',null);
  const {apps=[],startup='home',lastApp,arranged}=registry.inventory;
  const list=[...apps].sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||(arranged?0:(b.openedAt||0)-(a.openedAt||0)));
  const active=apps.find(a=>a.id===registry.activeApp?.id);
  const activeProject=registry.activeProject;
  const projectKey=(project:ProjectRecord)=>pathKey(projectLayoutPath(project));
  const designKey=(path?:string)=>{
    if(!path)return undefined;
    const project=c.settings?.projects.find(p=>projectPaths(p).some(folder=>pathKey(folder)===pathKey(path)));
    return project?projectKey(project):pathKey(path);
  };
  const defaultApp=(project:ProjectRecord)=>list.find(app=>app.id===registry.inventory.projectApps?.[projectKey(project)]);
  const linked=(project:ProjectRecord)=>{
    const key=projectKey(project),ids=registry.inventory.projectLinks?.[key]||[];
    return list.filter(app=>ids.includes(app.id)||app.id===registry.inventory.projectApps?.[key]);
  };
  const [page,setPage]=useHostField<ProjectRecord|null>('navigation:project',null);
  const pageProject=page&&(c.settings?.projects.find(p=>projectKey(p)===projectKey(page))||page);
  const busy=registry.switching||working||c.loading;
  async function run(action:()=>Promise<unknown>){
    if(host.get('apps:busy',false)||registry.switching)return;
    setWorking(true);
    try{await action();}
    catch(error){c.error((error as Error).message);}
    finally{setWorking(false);}
  }
  const change=registry.appChange.bind(registry);
  const preview=(version:AppVersion,app?:SavedApp)=>call<Plugin>('plugins.apps_preview',{id:app?.id,hash:version.hash,source:version.source});
  async function discard(plugin:Plugin){
    await call('plugins.discard',{token:plugin.token});
  }
  function origin(){
    const id=selectedId.current;
    if(registry.activeApp)return host.get('apps:return','');
    const meta=conversationAt(host,id)?.meta;
    return meta?.creation_session ? host.get<string|undefined>(host.sessionKey('designReturn',id))??meta.creation_source_id??'' : id;
  }
  async function switchTo(id:string){
    await c.switchConversation(id,undefined,false,true,true);
    if(selectedId.current!==id||id&&!conversationAt(host,id))throw new Error('聊天已切换，请重新打开应用。');
  }
  async function activate(app:SavedApp,plugin:Plugin,project?:ProjectRecord,requested?:string){
    const home=origin(),old=selectedId.current,scope=appScope(project);
    const previous=registry.activeApp?{id:registry.activeApp.id,chatId:old,scope:appScope(activeProject)}:undefined;
    const last=scope?app.projectChats?.[scope]:app.chatId;
    let chatId=requested||(previous?.id===app.id&&previous.scope===scope?old:last);
    if(chatId){
      const location=await call<{archived:boolean;in_project?:boolean;independent?:boolean;workbench_app_id?:string}>('conversation.location',{conversation_id:chatId,project_path:project?.path});
      if(location.archived||(project?!location.in_project:!location.independent||
        (location.workbench_app_id?location.workbench_app_id!==app.id:chatId!==app.chatId))){
        if(requested)throw Error('这段对话已不在当前位置，请重新选择。');
        chatId=undefined;
      }
    }
    // Do not call newConversation: its normal behavior carries the current draft.
    if(!chatId)chatId=(await call<{id:string}>('conversation.create',{project_path:project?.path,workbench_app_id:app.id})).id;
    if(selectedId.current!==old)throw new Error('聊天已切换，请重新打开应用。');
    try{
      await switchTo(chatId);
      if(!appChatMatches(conversationAt(host,chatId)!,project,app.id,app.chatId))throw Error('对话位置已更改，请重新打开。');
      await change('open',app.id,{hash:plugin.hash,chatId,previous,scope,project:project&&projectKey(project)});
      registry.activeProject=project;
      host.set('apps:return',home);
      registry.activeApp={...plugin,id:app.id,name:app.name,token:undefined};
      registry.changed();
      void c.refreshList().catch(reason=>c.error(reason.message));
      if(!requested&&last&&chatId!==last&&previous?.id!==app.id)c.setNotice('上次的聊天已归档或移走，已打开新聊天。');
    }catch(reason){
      if(selectedId.current===chatId&&old!==chatId)await switchTo(old);
      throw reason;
    }
  }
  async function open(app:SavedApp,project?:ProjectRecord,requested?:string){
    if((!requested&&app.id===active?.id&&appScope(project)===appScope(activeProject))||!await c.leaveManagement.current())return;
    if(project?.archived||project?.hidden)throw Error('请先恢复这个项目。');
    if(project&&!linked(project).some(item=>item.id===app.id)){
      setDialog({kind:'link',app,project});return;
    }
    const from=selectedId.current;
    let plugin:Plugin|undefined;
    try{
      plugin=await preview(app.versions[0],app);
      const selected=plugin;
      await registry.apply(selected,saves,async()=>{
        if(selectedId.current!==from)throw new Error('聊天已切换，请重新打开应用。');
        await activate(app,selected,project,requested);
      });
    }catch(reason){
      console.error('workbench_open_failed',app.id,(reason as Error).name);
      if(!project)await change('failed',app.id,{hash:app.versions[0].hash});
      throw new Error('未能打开「'+app.name+'」。'+(reason as Error).message+' 可在「能力 → 应用」重试或找回旧版。');
    }finally{if(plugin)await discard(plugin);}
  }
  async function restoreChat(){
    const home=host.get('apps:return','');
    try{await switchTo(home);}
    catch(reason){
      await switchTo('');
      c.error('无法回到原聊天，已返回首页。'+(reason as Error).message);
    }
  }
  async function back(){
    if(!registry.activeApp)return;
    const id=registry.activeApp.id;
    await registry.leaveApp(saves,async()=>{
      await change('leave',id,{chatId:selectedId.current,scope:appScope(activeProject)});
      await restoreChat();
    });
  }
  async function newChat(project?:ProjectRecord,app?:SavedApp,reuse?:string){
    if(!await c.leaveManagement.current())return;
    const from=selectedId.current;
    const id=reuse||(await call<Conversation>('conversation.create',{project_path:project?.path,workbench_app_id:app?.id})).id;
    if(from!==selectedId.current)throw Error('聊天已切换，请重新选择。');
    await c.switchConversation(id);
    if(selectedId.current!==id)return;
    await c.refreshList();
    requestAnimationFrame(()=>c.composer.current?.focus());
  }
  async function scopedChats(project?:ProjectRecord,app?:SavedApp){
    const rows=await call<Conversation[]>('conversation.scope_list',{project_path:project?.path,include_previous:true,include_designs:!!project,
      workbench_app_id:app?.id,legacy_id:app?.chatId,include_empty:true});
    // Like the sidebar, count unsent drafts in the local journal without exporting them to plugins.
    return c.draftSummaries(rows);
  }
  async function showProject(project:ProjectRecord){
    if(project.archived||project.hidden)throw Error('请先恢复这个项目。');
    await back();
    if(!linked(project).length){
      const from=selectedId.current;
      await c.saveDraft();
      const rows=await scopedChats(project);
      if(from!==selectedId.current)return;
      if(!rows.some(row=>row.has_content!==false)){
        const blank=rows.find(row=>!row.meta.creation_session&&!row.meta.workbench_app_id&&chatWorkspace(row)===pathKey(project.path)
          &&(row.meta.workspace_roots||[chatWorkspace(row)]).map(pathKey).join('\n')===(project.workspace_roots||[project.path]).map(pathKey).join('\n')
          &&!c.runningConversations.has(row.id)&&!c.drafts.recovery(row.id)?.pending);
        return newChat(project,undefined,blank?.id);
      }
    }
    if(!await c.goRoute('project'))return;
    setPage({path:project.path,name:project.name,previous_paths:project.previous_paths,workspace_roots:project.workspace_roots});
  }
  async function enterProject(project:ProjectRecord){
    const app=defaultApp(project);
    if(app)return open(app,project);
    return showProject(project);
  }
  async function selectChat(row:Conversation,project?:ProjectRecord){
    if(row.meta.creation_session){
      const from=selectedId.current;
      await c.switchConversation(row.id);
      if(selectedId.current!==row.id||!conversationAt(host,row.id)?.meta.creation_session)return;
      if(row.meta.creation_app_id&&from&&from!==row.id)host.set(host.sessionKey('designReturn',row.id),from);
      c.setCreationOpen(true);c.setCreationTab('design');
      host.set(host.sessionKey('creationLayout',row.id),'split');
      return;
    }
    const path=chatWorkspace(row);
    const owner=project||c.settings?.projects.find(p=>pathKey(p.path)===path);
    const app=(owner?linked(owner):list).find(a=>a.id===row.meta.workbench_app_id);
    if(app&&appChatMatches(row,owner,app.id,app.chatId))return open(app,owner,row.id);
    return c.switchConversation(row.id);
  }
  async function recover(){
    await registry.recover(saves,selectedId.current,registry.activeApp?restoreChat:undefined);
  }
  async function manage(){
    await back();
    if(await c.goRoute('capabilities'))host.set('management:tab:capabilities','apps');
  }
  async function design(app?:SavedApp,project=activeProject){
    const key=project&&projectKey(project);
    const editingFrom=active&&active.id===app?.id?selectedId.current:undefined;
    await back();
    if(!await c.leaveManagement.current())return;
    const source=await c.ensureConversation();
    await c.saveDraft(source);await c.saveView(source);
    let id=app&&appDesign(app,key)?.id;
    if(id){
      const location=await call<{archived:boolean;creation_session?:boolean;design_project?:string}>('conversation.location',{conversation_id:id});
      if(location.archived||!location.creation_session||designKey(location.design_project)!==key)id=undefined;
    }
    if(!id){
      const session=await call<{conversation_id:string}>('creation.prepare',{
        conversation_id:editingFrom||source,new_design:true,app_id:app?.id,app_hash:app?.versions[0].hash,
        project_path:project?.path,design_project:key,
      });
      id=session.conversation_id;
      if(app)await registry.refresh();
    }
    if(selectedId.current!==source)return;
    host.set(host.sessionKey('designReturn',id),source);
    host.set(host.sessionKey('creationLayout',id),null);
    await switchTo(id);
    c.setCreationOpen(true);c.setCreationTab('design');c.setCreationScope('整个界面');
    await c.saveView(id);await c.refreshList();
  }
  async function save(plugin:Plugin,options:SaveApp){
    const {target,name,designId}=options;
    const designProject=designId?designKey(conversationAt(host,designId)?.meta.workbench_project_path):undefined;
    const from=selectedId.current;
    let saved:SavedApp|undefined;
    try{
      await registry.apply(plugin,saves,async()=>{
        if(from!==selectedId.current)throw new Error('聊天已切换，请返回原设计重试。');
        saved=await call<SavedApp>('plugins.apps_save',{token:plugin.token,id:target?.id,baseHash:target?.versions[0].hash,name,designId,designProject,teamSource:options.teamSource});
        const items=registry.inventory.apps||[];
        registry.updateLibrary({apps:target?items.map(app=>app.id===target.id?saved!:app):
          [saved,...items.map(a=>designId&&a.designId===designId?{...a,designId:undefined}:a)]});
        if(options.open)await activate(saved,plugin,activeProject);
      });
    }catch(reason){
      if(!saved)throw reason;
      await change('failed',saved.id);
      throw new Error('应用已保存，但未能打开。可在「我的应用」重试。'+(reason as Error).message);
    }
  }
  async function copy(app:SavedApp,name:string){
    const plugin=await preview(app.versions[0],app);
    try{await save(plugin,{name});}finally{await discard(plugin);}
  }
  async function remove(app:SavedApp){
    if(await c.confirm('删除「'+app.name+'」？','从我的应用中移除它和 '+app.versions.length+' 个版本，并清除后台授权与凭据。聊天、项目、业务文件和设计源文件保留。'+
      (startup===app.id?'启动时将回到聊天首页。':''),['取消','删除'])!==1)return;
    await change('delete',app.id);
  }
  return {active,activeProject,projectKey,designKey,defaultApp,linked,newChat,scopedChats,showProject,enterProject,pageProject,selectChat,list,busy,startup,lastApp,run,change,open,back,recover,manage,design,save,preview,discard,copy,remove,dialog,setDialog};
}

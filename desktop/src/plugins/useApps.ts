import {useSyncExternalStore} from 'react';
import {useWorkbench} from '../host/Host';
import {useHostField} from '../host/context';
import {conversationAt} from '../host/conversations';
import type {Plugin} from '../types';
import type {AppVersion,SavedApp} from './registry';

const call=<T,>(method:string,params?:unknown)=>window.cowork.call<T>(method,params);
export type SaveApp={target?:SavedApp;name?:string;designId?:string;open?:boolean};
export type AppPreview={version:AppVersion;app?:SavedApp;name:string};
type DialogState={app:SavedApp;kind:'rename'|'versions'|'copy'}|null;

export function useApps(){
  const c=useWorkbench(),{registry,host,selectedId,saves}=c;
  useSyncExternalStore(registry.subscribe,registry.snapshot);
  const [working,setWorking]=useHostField('apps:busy',false);
  const [dialog,setDialog]=useHostField<DialogState>('apps:dialog',null);
  const {apps=[],startup='home',lastApp,arranged}=registry.inventory;
  const list=[...apps].sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||(arranged?0:(b.openedAt||0)-(a.openedAt||0)));
  const active=apps.find(a=>a.id===registry.activeApp?.id);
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
  async function activate(app:SavedApp,plugin:Plugin){
    const home=origin(),old=selectedId.current;
    const previous=registry.activeApp?{id:registry.activeApp.id,chatId:old}:undefined;
    let chatId=previous?.id===app.id?old:app.chatId;
    if(chatId){
      const location=await call<{archived:boolean}>('conversation.location',{conversation_id:chatId});
      if(location.archived)chatId=undefined;
    }
    // Do not call newConversation: its normal behavior carries the current draft.
    if(!chatId)chatId=(await call<{id:string}>('conversation.create',{})).id;
    if(selectedId.current!==old)throw new Error('聊天已切换，请重新打开应用。');
    try{
      await switchTo(chatId);
      await change('open',app.id,{hash:plugin.hash,chatId,previous});
      host.set('apps:return',home);
      registry.activeApp={...plugin,id:app.id,name:app.name,token:undefined};
      registry.changed();
      if(app.chatId&&chatId!==app.chatId&&previous?.id!==app.id)c.setNotice('上次使用的聊天已归档，已打开新聊天。');
    }catch(reason){
      if(selectedId.current===chatId&&old!==chatId)await switchTo(old);
      throw reason;
    }
  }
  async function open(app:SavedApp){
    if(app.id===active?.id||!await c.leaveManagement.current())return;
    const from=selectedId.current;
    let plugin:Plugin|undefined;
    try{
      plugin=await preview(app.versions[0],app);
      const selected=plugin;
      await registry.apply(selected,saves,async()=>{
        if(selectedId.current!==from)throw new Error('聊天已切换，请重新打开应用。');
        await activate(app,selected);
      });
    }catch(reason){
      console.error('workbench_open_failed',app.id,(reason as Error).name);
      await change('failed',app.id);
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
      await change('leave',id,{chatId:selectedId.current});
      await restoreChat();
    });
  }
  async function recover(){
    await registry.recover(saves,selectedId.current,registry.activeApp?restoreChat:undefined);
  }
  async function manage(){
    await back();
    if(await c.goRoute('capabilities'))host.set('management:tab:capabilities','apps');
  }
  async function design(app?:SavedApp){
    await back();
    if(!await c.leaveManagement.current())return;
    const source=await c.ensureConversation();
    await c.saveDraft(source);await c.saveView(source);
    let id=app?.designId;
    if(id){
      const location=await call<{archived:boolean}>('conversation.location',{conversation_id:id});
      if(location.archived)id=undefined;
    }
    if(!id){
      const session=await call<{conversation_id:string}>('creation.prepare',{
        conversation_id:source,new_design:true,app_id:app?.id,app_hash:app?.versions[0].hash,
      });
      id=session.conversation_id;
      if(app)await registry.refresh();
    }
    if(selectedId.current!==source)return;
    host.set(host.sessionKey('designReturn',id),source);
    await switchTo(id);
    c.setCreationOpen(true);c.setCreationTab('design');c.setCreationScope('整个界面');
    await c.saveView(id);await c.refreshList();
  }
  async function save(plugin:Plugin,options:SaveApp){
    const {target,name,designId}=options;
    const from=selectedId.current;
    let saved:SavedApp|undefined;
    try{
      await registry.apply(plugin,saves,async()=>{
        if(from!==selectedId.current)throw new Error('聊天已切换，请返回原设计重试。');
        saved=await call<SavedApp>('plugins.apps_save',{token:plugin.token,id:target?.id,baseHash:target?.versions[0].hash,name,designId});
        const items=registry.inventory.apps||[];
        registry.updateLibrary({apps:target?items.map(app=>app.id===target.id?saved!:app):
          [saved,...items.map(a=>designId&&a.designId===designId?{...a,designId:undefined}:a)]});
        if(options.open)await activate(saved,plugin);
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
    if(await c.confirm('删除「'+app.name+'」？','从我的应用中移除它和 '+app.versions.length+' 个版本。聊天、项目、业务文件和设计源文件保留。'+
      (startup===app.id?'启动时将回到聊天首页。':''),['取消','删除'])!==1)return;
    await change('delete',app.id);
  }
  return {active,list,busy,startup,lastApp,run,change,open,back,recover,manage,design,save,preview,discard,copy,remove,dialog,setDialog};
}

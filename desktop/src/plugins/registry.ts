import {appScope} from '../projects.ts';
import type {Extension,Plugin,ModePlugin,ProjectRecord} from '../types';
import type {SaveCoordinator} from '../host/saveCoordinator';
export type Contribution={plugin:Plugin;extension:Extension};
export type AppVersion={hash:string;source:string;version:string;savedAt:number};
export type SavedApp={id:string;name:string;versions:AppVersion[];pinned?:boolean;failure?:string;openedAt?:number;chatId?:string;projectChats?:Record<string,string>;teamSource?:string;designId?:string;designHash?:string;
  projectDesigns?:Record<string,{id:string;hash:string}>};
export function appDesign(app:SavedApp,projectKey?:string){
  return projectKey?app.projectDesigns?.[projectKey]:app.designId?{id:app.designId,hash:app.designHash||app.versions[0].hash}:undefined;
}
export type AppLayout='focus'|'split'|'float';
export type AppLibrary={apps:SavedApp[];startup:string;lastApp?:string;lastProject?:string;projectApps?:Record<string,string>;
  projectLinks?:Record<string,string[]>;workspaceLayouts?:Record<string,AppLayout[]>;arranged?:boolean};
export type Inventory={plugins:Plugin[];selected:Record<string,string[]>;catalog?:Plugin[];modes?:ModePlugin[]}&Partial<AppLibrary>;
export const isWorkbenchApp=(plugin:Plugin)=>!plugin.builtin&&plugin.contributes.some(e=>e.kind==='workbench'&&e.target==='main');
type Candidate={plugin:Plugin;ready:Set<string>;expected:Set<string>;failure:string};
const call=<T=any>(method:string,params?:unknown)=>window.cowork.call<T>(method,params);

/** Selection and readiness belong to the host, independently of the active layout. */
export class PluginRegistry {
  inventory:Inventory={plugins:[],selected:{}};
  candidate:Candidate|null=null;
  version=0;
  recoveryEpoch=0;
  listeners=new Set<()=>void>();
  pending=new Set<Promise<unknown>>();
  switching=false;
  activeApp:Plugin|null=null;
  activeProject?:ProjectRecord;
  private refreshId=0;
  changed() {this.version++; for(const listener of this.listeners) listener();}
  subscribe=(listener:()=>void)=>{this.listeners.add(listener);return ()=>{this.listeners.delete(listener);};};
  snapshot=()=>this.version;
  async refresh(){
    const id=++this.refreshId,inventory=await call<Inventory>('plugins.inventory');
    if(id===this.refreshId){this.inventory=inventory;this.changed();}
  }
  updateLibrary(library:Partial<AppLibrary>){
    this.refreshId++;
    this.inventory={...this.inventory,...library};
    this.changed();
  }
  async appChange(action:string,id:string,fields:Record<string,unknown>={}){
    this.updateLibrary(await call<AppLibrary>('plugins.apps_change',{action,id,...fields}));
  }
  async enableMode(id:string,enabled:boolean){
    this.inventory={...this.inventory,modes:await call<ModePlugin[]>('modes.enable',{id,enabled})};this.changed();
  }
  resolve(kind:Extension['kind'],target:string):Contribution[] {
    if(this.activeApp&&kind==='workbench'&&target==='main')return this.contributions(this.activeApp,kind,target);
    const refs=this.inventory.selected[`${kind}:${target}`]||this.inventory.selected[`${kind}:*`]||[];
    return refs.flatMap(ref=>this.inventory.plugins.flatMap(plugin=>plugin.contributes.filter(extension=>`${plugin.id}/${extension.id}`===ref).map(extension=>({plugin,extension}))));
  }
  contributions(plugin:Plugin,kind:Extension['kind'],target:string) {
    return plugin.contributes.filter(extension=>extension.kind===kind && [target,'*'].includes(extension.target)).map(extension=>({plugin,extension}));
  }
  ready(key:string,hash:string){if(this.candidate?.plugin.hash===hash){this.candidate.ready.add(key);this.changed();}}
  failed(message:string,hash:string){if(this.candidate?.plugin.hash===hash){this.candidate.failure=message;this.changed();}}
  expect(key:string,hash:string){if(this.candidate?.plugin.hash===hash)this.candidate.expected.add(key);}
  track<T>(operation:Promise<T>):Promise<T>{this.pending.add(operation);void operation.finally(()=>this.pending.delete(operation)).catch(()=>{});return operation;}
  async apply(plugin:Plugin,saves:SaveCoordinator,commitApp?:()=>Promise<void>) {
    if(this.switching)throw new Error('另一个界面正在切换，请稍候。');
    if(!plugin.token)throw new Error('请先预览候选版本。');
    this.switching=true;this.changed();
    try {
      await Promise.all([...this.pending]);await saves.preserve('plugin');
      // Application previews already hold the verified snapshot. Write files only on save.
      const staged=commitApp?plugin:await call<Plugin>('plugins.stage',{token:plugin.token});
      if (staged.contributes.some(extension=>extension.kind!=='toolbar')) {
        this.candidate={plugin:staged,ready:new Set(),expected:new Set(),failure:''};this.changed();
        // Slots and offscreen probes register before readiness is evaluated.
        await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
        await new Promise<void>((resolve,reject)=>{
          const check=()=>{
            const candidate=this.candidate;
            if(candidate?.failure){finish(new Error(candidate.failure));return;}
            if(candidate?.expected.size && [...candidate.expected].every(key=>candidate.ready.has(key)))finish();
          };
          const finish=(error?:Error)=>{clearTimeout(timer);unsubscribe();error?reject(error):resolve();};
          const timer=setTimeout(()=>finish(new Error('候选界面未能就绪，当前界面和编辑内容已保留。')),15000);
          const unsubscribe=this.subscribe(check);check();
        });
      }
      await saves.preserve('plugin');
      if(commitApp){await commitApp();return;}
      await call('plugins.install',{token:plugin.token});
      await this.refresh();
    } finally {this.candidate=null;this.switching=false;this.changed();}
  }
  async leaveApp(saves:SaveCoordinator,leave:()=>Promise<void>){
    if(this.switching)throw new Error('另一个界面正在切换，请稍候。');
    this.switching=true;this.changed();
    try{
      await Promise.all([...this.pending]);await saves.preserve('plugin');
      await leave();
      this.activeApp=null;this.activeProject=undefined;
    }finally{this.switching=false;this.changed();}
  }
  private async changeSelection(method:string,params:unknown,saves:SaveCoordinator,restoreChat?:()=>Promise<void>){
    if(this.switching)throw new Error('另一个界面正在切换，请稍候。');
    this.switching=true;this.changed();
    try{
      await Promise.all([...this.pending]);await saves.preserve('plugin');
      this.refreshId++;
      this.inventory={...await call<Inventory>(method,params),modes:this.inventory.modes};
      if(method==='plugins.recover'){
        this.recoveryEpoch++;this.activeApp=null;this.activeProject=undefined;
        await restoreChat?.();
      }
    }finally{this.switching=false;this.changed();}
  }
  async recover(saves:SaveCoordinator,chatId?:string,restoreChat?:()=>Promise<void>){
    await this.changeSelection('plugins.recover',{appId:this.activeApp?.id,chatId,scope:appScope(this.activeProject)},saves,restoreChat);
  }
  async disable(id:string,saves:SaveCoordinator){await this.changeSelection('plugins.disable',{id},saves);}
  command(id:string){
    for(const plugin of this.inventory.plugins.filter(plugin=>plugin.enabled)){
      const extension=plugin.contributes.find(item=>item.kind==='command'&&item.command===id);
      if(extension)return {plugin,extension};
    }
    throw new Error('此命令不存在或所属插件已停用。');
  }
}

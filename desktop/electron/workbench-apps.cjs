const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const digest = bytes=>crypto.createHash('sha256').update(bytes).digest('hex');

const isApp = manifest => manifest.contributes?.some(e => e.kind === 'workbench' && e.target === 'main');
const validSource = id => typeof id === 'string' && /^[a-z][a-z0-9.-]{1,80}$/.test(id);
const validHash = hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash);
const revision = (pkg, savedAt = Date.now()) => ({
  source:pkg.manifest.id, hash:pkg.hash, version:pkg.manifest.version, savedAt,
});
function findApp(state, id) {
  const app = state.apps.find(a => a.id === id);
  if (!app) throw new Error('应用已不在列表中，请重新打开应用管理。');
  return app;
}
function nameOf(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 80) throw new Error('请填写 1 到 80 个字的应用名称。');
  return value.trim();
}

// Project keys use the original project folder, which survives renames and directory changes.
function rememberDesign(state,app,designId,project) {
  if(project && (typeof project!=='string'||!path.isAbsolute(project)))throw Error('设计所属项目无效。');
  for(const other of state.apps){
    if(other.designId===designId){delete other.designId;delete other.designHash;}
    for(const [key,entry] of Object.entries(other.projectDesigns||{})){
      if(entry.id===designId)delete other.projectDesigns[key];
    }
  }
  const hash=app.versions[0].hash;
  if(project){
    app.projectDesigns??={};
    app.projectDesigns[project]={id:designId,hash};
  }else{
    app.designId=designId;
    app.designHash=hash;
  }
}

function rememberChat(app, chatId, scope) {
  if (!chatId) return;
  if (scope) {
    if (typeof scope !== 'string' || !scope.startsWith('[')) throw new Error('无法识别项目文件夹。');
    app.projectChats ??= {};
    app.projectChats[scope] = chatId;
  } else app.chatId = chatId;
}

// Installed packages are immutable. Multiple named apps can reference the same
// snapshot without sharing their navigation, draft, design or version history.
class WorkbenchApps {
  constructor(host) { this.host = host; this.transfers = new Map(); }

  // Only the saved snapshot supplies executable bytes. Never accept code, a
  // filesystem path, a project directory or a backend command from the iframe.
  async backend({app,hash,project='',action,params,secrets},call) {
    const state=await this.host.state(),saved=findApp(state,app),pkg=this.host.packages.get(hash);
    if(!pkg?.manifest.capabilities?.includes('backend')||saved.versions[0].hash!==hash||
      state.lastApp!==app||(state.lastProject||'')!==project||project&&!state.projectLinks?.[project]?.includes(app))
      throw Error('应用或项目已变化，请重新打开应用。');
    const source=new TextDecoder('utf-8',{fatal:true}).decode(pkg.files.get('backend.py'));
    const request={app,hash,project,source};
    if(action==='status')return {...await call('backend.status',request),source};
    if(action==='allow'){
      const names=pkg.manifest.backendSecrets||[];
      if(names.some(k=>typeof secrets?.[k]!=='string'||!secrets[k]||secrets[k].length>8192))
        throw Error('请填写应用所需的凭据。');
      return call('backend.allow',{...request,secrets:names.length?Object.fromEntries(names.map(k=>[k,secrets[k]])):undefined});
    }
    if(action==='disable')return call('backend.disable',request);
    if(action==='run')return call('backend.run',{...request,params});
    throw Error('不支持的应用后台操作。');
  }

  async transfer({id,hash}={}) {
    let bytes,info,filenames;
    if(id){
      const app=findApp(await this.host.state(),id);
      if(app.versions[0].hash!==hash)throw Error('应用已更新，请重新选择版本。');
      const pkg=await this.snapshot(app.versions[0]);
      const files=[...pkg.files].map(([name,content])=>[name,content.toString('base64')]);
      filenames=files.map(([name])=>name);
      bytes=Buffer.from(JSON.stringify({format:'cowork.workbench.v1',files}));
      info={kind:'app',name:app.name,version:pkg.manifest.version,hash:pkg.hash,sha256:digest(bytes),
        permissions:pkg.manifest.capabilities||[],count:files.length};
    }
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cowork-app-'));
    const token=crypto.randomUUID(),file=path.join(dir,'workbench.cowork-app');
    this.transfers.set(token,file);
    try{
      if(bytes)await fs.writeFile(file,bytes,{flag:'wx'});
      return {token,path:file,info,files:filenames};
    }catch(e){await this.release(token);throw e;}
  }

  async release(token) {
    const file=this.transfers.get(token);
    if(!file)return;
    this.transfers.delete(token);
    await fs.rm(file,{force:true});
    await fs.rmdir(path.dirname(file));
  }

  async closeTransfers(){
    for(const token of [...this.transfers.keys()]){
      try{await this.release(token);}
      catch(error){console.warn('workbench_transfer_release_failed',error.code||error.name);}
    }
  }

  async receive({token,info}){
    const file=this.transfers.get(token);
    if(!file||!info||!validHash(info.sha256))throw Error('接收已过期，请重新下载。');
    if((await fs.stat(file)).size>26*1024*1024)throw Error('应用包超过大小限制。');
    const bytes=await fs.readFile(file);
    if(digest(bytes)!==info.sha256)throw Error('下载的应用与发布版本不一致。');
    let data;
    try{data=JSON.parse(bytes.toString('utf8'));}catch{throw Error('应用包已损坏。');}
    if(data?.format!=='cowork.workbench.v1')throw Error('此应用格式不受支持。');
    const pkg=this.host.receivedPackage(data.files);
    if(!isApp(pkg.manifest)||pkg.hash!==info.hash||pkg.files.size!==info.count||pkg.manifest.version!==info.version||
       JSON.stringify(pkg.manifest.capabilities||[])!==JSON.stringify(info.permissions))throw Error('应用内容或权限与发布说明不一致。');
    this.host.packages.set(pkg.hash,pkg);
    console.info('workbench_share_verified',pkg.hash);
    return this.host.previewSnapshot(pkg.hash);
  }

  async snapshot({source, hash}) {
    if (!validSource(source) || !validHash(hash)) throw new Error('应用版本记录无效。');
    const dir = path.join(this.host.root, source, hash);
    const pkg = await this.host.inspect(dir, {cache:false, stayInDirectory:true});
    if (pkg.hash !== hash || pkg.manifest.id !== source || !isApp(pkg.manifest)) {
      throw new Error('应用文件与保存时不一致，请选择历史版本。');
    }
    return pkg;
  }

  // Read old v2 indexes in place. Persist the migration with the next explicit
  // operation. Never interpret an installed workbench as a startup preference.
  async migrate(state) {
    state.apps ??= [];
    // A legacy default was also the project's only explicit link.
    state.projectLinks ??= {};
    for (const [key,id] of Object.entries(state.projectApps || {})) {
      const linked = state.projectLinks[key] ??= [];
      if (!linked.includes(id) && state.apps.some(app=>app.id === id)) linked.push(id);
    }
    const selected = state.selected['workbench:main'] || [];
    for (const [id, item] of Object.entries(state.versions)) {
      if (item.component || !validSource(id) || !validHash(item.active)) continue;
      let pkg;
      try {
        pkg = await this.host.inspect(path.join(this.host.root,id,item.active), {cache:false,stayInDirectory:true});
        if (!isApp(pkg.manifest)) { item.component = true; continue; }
        if (pkg.hash !== item.active || pkg.manifest.id !== id) throw new Error('版本校验失败');
      } catch (error) {
        if (!selected.some(ref=>ref.startsWith(id+'/'))) continue;
        console.warn('workbench_migration_unavailable', id, error.code || error.name);
        pkg = null;
      }
      const versions = [{source:id,hash:item.active,version:pkg?.manifest.version || '',savedAt:0}];
      if (validHash(item.previous) && item.previous !== item.active) {
        versions.push({source:id,hash:item.previous,version:'',savedAt:0});
      }
      state.apps.push({id,name:pkg?.manifest.name || id,versions});
      delete state.versions[id];
      for (const [slot,refs] of Object.entries(state.selected)) {
        state.selected[slot] = refs.filter(ref => !ref.startsWith(id+'/'));
      }
    }
    return state;
  }

  // Only enumerate local remnants when the user asks. Never run a discovered
  // package, or bring back a deliberately removed app automatically.
  async discover() {
    const state = await this.host.state();
    const known = new Set([...state.apps.flatMap(a => a.versions.map(v=>v.hash)), ...state.removedApps || []]);
    const entries = await fs.readdir(this.host.root,{withFileTypes:true}).catch(e=>{
      if (e.code === 'ENOENT') return [];
      throw e;
    });
    const found = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !validSource(entry.name)) continue;
      const dir = path.join(this.host.root, entry.name);
      for (const folder of await fs.readdir(dir,{withFileTypes:true})) {
        if (!folder.isDirectory() || !validHash(folder.name) || known.has(folder.name)) continue;
        try {
          const pkg = await this.host.inspect(path.join(dir,folder.name),{cache:false,stayInDirectory:true});
          if (!isApp(pkg.manifest) || pkg.hash !== folder.name || pkg.manifest.id !== entry.name) continue;
          const stat = await fs.stat(path.join(dir,folder.name,'manifest.json'));
          found.push({...revision(pkg,stat.mtimeMs),name:pkg.manifest.name});
        } catch (error) { console.warn('workbench_discovery_skipped',entry.name, error.code || error.name); }
      }
    }
    return found.sort((a,b)=>b.savedAt-a.savedAt);
  }

  async preview({id,hash,source}) {
    const state = await this.host.state();
    const version = id ? findApp(state,id).versions.find(v => v.hash === hash) : {source,hash};
    if (!version) throw new Error('没有找到该版本。');
    const pkg = await this.snapshot(version);
    this.host.packages.set(pkg.hash,pkg);
    return this.host.previewSnapshot(pkg.hash);
  }

  async seed(id, hash, workspace) {
    const app = findApp(await this.host.state(),id);
    if (app.versions[0].hash !== hash) throw new Error('应用已更新，请重新打开设计。');
    const pkg = await this.snapshot(app.versions[0]);
    const root = path.join(workspace,'interface');
    // Only seed a new design workspace. Never replace work from an earlier edit.
    await fs.mkdir(root);
    for (const [name,bytes] of pkg.files) {
      const dest = path.join(root,name);
      await fs.mkdir(path.dirname(dest),{recursive:true});
      await fs.writeFile(dest,bytes,{flag:'wx'});
    }
  }

  save({token,id,name,baseHash,designId,designProject,teamSource}) {
    return this.host.mutate(async state=>{
      const pkg = this.host.previews.get(token);
      if (!pkg || !isApp(pkg.manifest)) throw new Error('应用预览已过期，请重新预览。');
      const item = id ? findApp(state,id) : null;
      if (item && item.versions[0].hash !== baseHash) throw new Error('应用已更新，请核对新版或另存为新应用。');
      if(teamSource&&(typeof teamSource!=='string'||teamSource.length>2000||item&&item.teamSource!==teamSource))
        throw Error('请选择同一来源的本机副本。');
      const app = item || {id:'app.'+crypto.randomUUID(),name:nameOf(name ?? pkg.manifest.name),versions:[]};
      // A history selection or copy can reuse immutable bytes. In particular,
      // don't rewrite a package that another app is still displaying.
      const stored = revision(pkg);
      try { await this.snapshot(stored); }
      catch(error) {
        if (error.code !== 'ENOENT') throw error;
        await this.host.stage(token);
      }
      if (!item) state.apps.unshift(app);
      if (app.versions[0]?.hash !== pkg.hash) {
        if(!designId){
          // Restoring an older release or installing an update starts from its files.
          delete app.designId;delete app.designHash;delete app.projectDesigns;
        }else if(app.designId)app.designHash??=app.versions[0].hash;
        app.versions = [stored,...app.versions.filter(v=>v.hash!==pkg.hash)];
      }
      if (designId) rememberDesign(state,app,designId,designProject);
      if(teamSource)app.teamSource=teamSource;
      delete app.failure;
      await this.host.writeState(state);
      this.host.discard(token);
      console.info('workbench_saved',app.id,pkg.hash);
      return app;
    });
  }

  change({action,id,name,target,chatId,designId,hash,previous,scope,project,links,layout,makeDefault}) {
    return this.host.mutate(async state=>{
      if (action === 'layout') {
        if (project && !path.isAbsolute(project)) throw new Error('请选择有效的项目。');
        if (!['focus','split','float'].includes(layout)) throw new Error('工作区布局无效。');
        const key = project || findApp(state,id).id;
        state.workspaceLayouts ??= {};
        const old = state.workspaceLayouts[key] || ['focus'];
        if (old[0] !== layout) state.workspaceLayouts[key] = [layout,...old.slice(0,5)];
      } else if (['project','link','unlink'].includes(action)) {
        if (typeof project !== 'string' || !path.isAbsolute(project)) throw new Error('请选择有效的项目。');
        state.projectApps ??= {};
        state.projectLinks ??= {};
        const before = state.projectLinks[project] || [];
        const next = new Set(action === 'project' && links !== undefined ? links.map(key=>findApp(state,key).id) : before);
        if (action === 'unlink') {
          next.delete(id);
        } else if (id) next.add(findApp(state,id).id);
        if (action==='project' || action==='link' && makeDefault) {
          if (id) state.projectApps[project] = id;
          else delete state.projectApps[project];
        }
        if (!next.has(state.projectApps[project])) delete state.projectApps[project];
        if (next.size) state.projectLinks[project] = [...next];
        else delete state.projectLinks[project];
        if (state.lastProject === project && !next.has(state.lastApp)) {
          delete state.lastApp;
          delete state.lastProject;
        }
      } else if (action === 'startup') {
        if (id !== 'home' && id !== 'last') findApp(state,id);
        state.startup = id;
      } else {
        const app = findApp(state,id);
        switch (action) {
          case 'rename': app.name = nameOf(name); break;
          case 'pin': app.pinned = !app.pinned; break;
          case 'move': {
            const to = findApp(state,target);
            state.apps.sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||(state.arranged?0:(b.openedAt||0)-(a.openedAt||0)));
            const index = state.apps.indexOf(to);
            app.pinned = Boolean(to.pinned);
            state.apps.splice(state.apps.indexOf(app),1);
            state.apps.splice(index,0,app);
            state.arranged = true;
            break;
          }
          case 'design':
            if (app.versions[0].hash !== hash) throw new Error('应用已更新，请重新打开设计。');
            if(project&&!state.projectLinks?.[project]?.includes(id))throw Error('应用已不在这个项目中，请重新关联。');
            rememberDesign(state,app,designId,project);
            break;
          case 'open':
            if (app.versions[0].hash !== hash) throw new Error('应用版本已改变，请重新打开。');
            if (previous) rememberChat(findApp(state,previous.id),previous.chatId,previous.scope);
            state.lastApp = id;
            state.lastProject = project;
            rememberChat(app,chatId,scope);
            app.openedAt = Date.now();
            delete app.failure;
            break;
          case 'failed':
            if(hash && app.versions[0].hash !== hash) return this.summary(state);
            app.failure = '上次打开失败，可重试或选择历史版本。';
            if (state.startup === id || state.startup === 'last' && state.lastApp === id) state.startup = 'home';
            break;
          case 'leave': rememberChat(app,chatId,scope); break;
          case 'delete':
            state.apps = state.apps.filter(a=>a!==app);
            state.removedApps = [...new Set([...state.removedApps || [], ...app.versions.map(v=>v.hash)])];
            if (state.startup === id) state.startup = 'home';
            if (state.lastApp === id) { delete state.lastApp; delete state.lastProject; }
            for (const [key, value] of Object.entries(state.projectApps || {})) {
              if (value === id) delete state.projectApps[key];
            }
            for (const [key,ids] of Object.entries(state.projectLinks || {})) {
              state.projectLinks[key]=ids.filter(value=>value!==id);
              if (!state.projectLinks[key].length) delete state.projectLinks[key];
            }
            if (state.workspaceLayouts) delete state.workspaceLayouts[id];
            break;
          default: throw new Error('未知应用操作。');
        }
      }
      await this.host.writeState(state);
      console.info('workbench_changed',action,id);
      return this.summary(state);
    });
  }

  rememberChat(app,chatId,scope) { rememberChat(app,chatId,scope); }

  summary(state) {
    return {apps:state.apps, startup:state.startup || 'home', lastApp:state.lastApp, lastProject:state.lastProject,
      projectApps:state.projectApps || {}, projectLinks:state.projectLinks || {}, workspaceLayouts:state.workspaceLayouts || {}, arranged:state.arranged};
  }
}
module.exports = {WorkbenchApps,isApp};

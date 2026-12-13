import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PluginHost } from '../electron/plugins.cjs';

test('preview snapshot is immutable, installation and rollback preserve versions', async () => {
  const qa = path.resolve('../.tmp/desktop/plugin-tests');
  await fs.mkdir(qa, {recursive:true});
  const root = await fs.mkdtemp(path.join(qa, 'run-'));
  try {
    const host = new PluginHost(path.join(root,'data'), path.resolve('plugins/writing'));
    const base = await host.load('cowork.writing');
    const exported = await host.export('cowork.writing', root);
    const manifestPath = path.join(exported.path, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    manifest.version = '1.0.1';
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    const preview = await host.preview(exported.path);
    await fs.writeFile(path.join(exported.path, 'index.html'), 'changed after preview');
    await host.install(preview.token);
    assert.equal((await host.load('cowork.writing')).hash, preview.hash);
    const reopened = new PluginHost(path.join(root,'data'), path.resolve('plugins/writing'));
    assert.equal((await reopened.load('cowork.writing')).hash, preview.hash);
    await reopened.rollback('cowork.writing');
    assert.equal((await reopened.load('cowork.writing')).hash, base.hash);
    await assert.rejects(() => host.load('../escape'));
  } finally { await fs.rm(root, {recursive:true, force:true}); }
});

test('v2 packages hash local assets, compose panels, reject command collisions and restore builtins',async()=>{
  const qa=path.resolve('../.tmp/desktop/plugin-tests');await fs.mkdir(qa,{recursive:true});const root=await fs.mkdtemp(path.join(qa,'v2-'));
  try{
    const host=new PluginHost(path.join(root,'data'),path.resolve('plugins/writing'));
    const source=path.join(root,'panel');await fs.cp(path.resolve('examples/panel'),source,{recursive:true});
    const preview=await host.preview(source);await host.install(preview.token);
    const initial=await host.inventory();
    assert.deepEqual(initial.selected['panel:tasks'],['cowork.workbench/tasks','example.task-notes/notes']);
    assert.ok(host.asset(preview.hash,'client.js').body.length>0);
    await fs.appendFile(path.join(source,'style.css'),'\nbody{margin:1px}');
    const revised=await host.preview(source);assert.notEqual(revised.hash,preview.hash);await host.install(revised.token);
    assert.equal((await host.load('example.task-notes')).hash,revised.hash);
    const back=await host.rollbackPreview('example.task-notes');assert.equal(back.hash,preview.hash);await host.install(back.token);
    await host.disable('example.task-notes');
    assert.equal((await host.inventory()).catalog.find(item=>item.id==='example.task-notes').enabled,false);
    const reopened=new PluginHost(path.join(root,'data'),path.resolve('plugins/writing'));
    const restored=await reopened.inventory();
    assert.equal(restored.catalog.find(item=>item.id==='example.task-notes').enabled,false);
    assert.ok(!restored.selected['panel:tasks'].includes('example.task-notes/notes'));
    const enabled=await host.enablePreview('example.task-notes');await host.install(enabled.token);
    assert.ok((await host.inventory()).selected['panel:tasks'].includes('example.task-notes/notes'));
    const manifest=JSON.parse(await fs.readFile(path.join(source,'manifest.json'),'utf8'));manifest.id='example.other';
    await fs.writeFile(path.join(source,'manifest.json'),JSON.stringify(manifest));
    const conflict=await host.preview(source);await assert.rejects(host.install(conflict.token),/命令标识冲突/);
    assert.equal((await host.inventory()).plugins.filter(item=>item.enabled&&item.id==='example.other').length,0);
    const recovered=await host.recover();assert.deepEqual(recovered.selected['editor:markdown'],['cowork.writing/writing']);
    assert.deepEqual(recovered.selected['workbench:main'],['cowork.workbench/main']);
  }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('external examples use the published SDK client',async()=>{
  const client=await fs.readFile('sdk/client.js','utf8');
  for(const example of ['workbench','panel'])assert.equal(await fs.readFile(`examples/${example}/client.js`,'utf8'),client);
});

async function appFixture(t){
  const qa=process.env.COWORK_QA_ROOT||path.resolve('../.tmp/desktop/plugin-tests');
  await fs.mkdir(qa,{recursive:true});
  const dir=await fs.mkdtemp(path.join(qa,'apps-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const create=()=>new PluginHost(path.join(dir,'data'),path.resolve('plugins/writing'));
  const src=path.join(dir,'source');
  await fs.cp(path.resolve('examples/workbench'),src,{recursive:true});
  return {host:create(),create,src,dir};
}

test('legacy main workbenches and previous snapshots survive recovery, restart and explicit rediscovery',async t=>{
  const {host,create,src}=await appFixture(t);
  const {id,token,hash}=await host.preview(src);
  await host.stage(token);
  await fs.appendFile(path.join(src,'style.css'),'\nbody{padding:0}');
  const next=await host.preview(src);
  await host.stage(next.token);
  await host.writeState({schemaVersion:2,versions:{[id]:{active:next.hash,previous:hash,enabled:true}},selected:{'workbench:main':[id+'/focus']}});
  const old=await create().inventory();
  assert.deepEqual(old.apps[0].versions.map(v=>v.hash),[next.hash,hash]);
  assert.deepEqual(old.selected['workbench:main'],['cowork.workbench/main']);
  assert.equal(old.startup,'home');
  await host.apps.change({action:'startup',id});
  const recovery=await host.recover();
  assert.equal(recovery.startup,'home');
  assert.deepEqual((await create().inventory()).apps,old.apps);
  assert.equal((await host.apps.preview({id,hash})).hash,hash);
  assert.deepEqual(await host.apps.discover(),[]);
  // A pre-upgrade recovery erased only the registry.
  await host.writeState({schemaVersion:2,versions:{},selected:{}});
  const found=await host.apps.discover();
  assert.equal(found.length,2);
  assert.equal((await host.inventory()).apps.length,0);
  const restored=await host.apps.save({token:(await host.apps.preview(found[0])).token});
  assert.equal((await create().inventory()).apps[0].versions[0].hash,found[0].hash);
  await host.apps.change({action:'delete',id:restored.id});
  assert.equal((await host.apps.discover()).length,1);
});

test('apps with identical source have independent versions, designs, order and startup settings',async t=>{
  const {host,create,src,dir}=await appFixture(t);
  const first=await host.apps.save({token:(await host.preview(src)).token,name:'市场研究',designId:'design-1'});
  const copy=await host.apps.save({token:(await host.preview(src)).token,name:'研究副本'});
  assert.notEqual(first.id,copy.id);
  await host.apps.change({action:'open',id:first.id,chatId:'study',hash:first.versions[0].hash});
  await host.apps.change({action:'startup',id:first.id});
  await host.apps.change({action:'move',id:first.id,target:copy.id});
  await host.apps.change({action:'rename',id:copy.id,name:'客户管理'});
  await host.apps.change({action:'pin',id:copy.id});
  const seed=path.join(dir,'design-copy');await fs.mkdir(seed);
  await host.apps.seed(copy.id,copy.versions[0].hash,seed);
  const exported=await host.export(copy.id,dir);
  assert.equal((await host.inspect(exported.path)).hash,first.versions[0].hash);
  assert.equal((await host.inspect(path.join(seed,'interface'))).hash,first.versions[0].hash);
  await assert.rejects(host.apps.seed(copy.id,copy.versions[0].hash,seed),/EEXIST/);
  await fs.appendFile(path.join(src,'main.js'),'\n// v2');
  const next=await host.preview(src);
  const updated=await host.apps.save({id:first.id,token:next.token,baseHash:first.versions[0].hash,designId:'design-1'});
  const stale=await host.preview(src);
  await assert.rejects(host.apps.save({id:first.id,token:stale.token,baseHash:first.versions[0].hash}),/应用已更新/);
  const state=await create().inventory();
  // The opened app was first in the visible list before being dragged below its copy.
  assert.deepEqual(state.apps.map(a=>a.id),[copy.id,first.id]);
  assert.equal(state.startup,first.id);
  assert.equal(state.lastApp,first.id);
  const [duplicate,original]=state.apps;
  assert.equal(original.chatId,'study');
  assert.equal(duplicate.chatId,undefined);
  assert.equal(duplicate.name,'客户管理');
  assert.equal(duplicate.pinned,true);
  assert.equal(duplicate.designId,undefined);
  assert.deepEqual(duplicate.versions,copy.versions);
  assert.equal(updated.versions.length,2);
  const restore=await host.apps.preview({id:first.id,hash:first.versions[0].hash});
  const back=await host.apps.save({id:first.id,token:restore.token,baseHash:next.hash});
  assert.deepEqual(back.versions.map(v=>v.hash),[first.versions[0].hash,next.hash]);
  assert.equal(back.designId,undefined,'a restored app must not edit a newer draft as its base');
  const remaining=await host.apps.change({action:'delete',id:first.id});
  assert.equal(remaining.startup,'home');
  assert.equal((await host.apps.preview({id:copy.id,hash:copy.versions[0].hash})).hash,copy.versions[0].hash);
});

test('design sessions are distinct per app location and survive edits from other projects',async t=>{
  const {host,src,dir,create}=await appFixture(t);
  const {id,versions}=await host.apps.save({token:(await host.preview(src)).token,designId:'solo'});
  const hash=versions[0].hash,a=path.join(dir,'research'),b=path.join(dir,'content');
  await assert.rejects(host.apps.change({action:'design',id,hash,designId:'bad',project:a}),/关联/);
  for (const [project,designId] of [[a,'first'],[b,'second']]){
    await host.apps.change({action:'link',id,project});
    await host.apps.change({action:'design',id,hash,designId,project});
  }
  await fs.appendFile(path.join(src,'style.css'),'\\nbutton{padding:8px}');
  const updated=await host.apps.save({id,token:(await host.preview(src)).token,baseHash:hash,designId:'first',designProject:a});
  const app=(await create().state()).apps[0];
  assert.equal(app.designId,'solo');
  assert.equal(app.designHash,hash);
  assert.deepEqual(app.projectDesigns,{[a]:{id:'first',hash:updated.versions[0].hash},[b]:{id:'second',hash}});
  await host.apps.change({action:'unlink',project:a,id});
  assert.equal((await create().state()).apps[0].projectDesigns[a].id,'first');
});

test('project applications keep independent chats and remove only the bindings on deletion',async t=>{
  const {host,src,dir,create}=await appFixture(t);
  const {id,versions}=await host.apps.save({token:(await host.preview(src)).token});
  const open={id,action:'open',hash:versions[0].hash};
  await host.apps.change({...open,chatId:'independent'});
  const a=path.join(dir,'sales'),b=path.join(dir,'engineering');
  for(const [project,chatId] of [[a,'one'],[b,'two']]){
    await host.apps.change({action:'project',project,id});
    await host.apps.change({...open,project,chatId,scope:JSON.stringify([project])});
  }
  const state=await create().state();
  assert.deepEqual(state.projectApps,{[a]:id,[b]:id});
  assert.equal(state.apps[0].chatId,'independent');
  assert.deepEqual(state.apps[0].projectChats,{[JSON.stringify([a])]:'one',[JSON.stringify([b])]:'two'});
  assert.equal(state.lastProject,b);
  assert.deepEqual((await host.apps.change({action:'project',project:b})).projectApps,{[a]:id});
  assert.deepEqual((await create().state()).projectLinks,{[a]:[id],[b]:[id]});
  const copy=await host.apps.save({token:(await host.preview(src)).token});
  await host.apps.change({action:'link',id:copy.id,project:a});
  const linked=await create().state();
  assert.equal(linked.projectApps[a],id);
  assert.deepEqual(linked.projectLinks[a],[id,copy.id]);
  await host.apps.change({action:'layout',id,project:a,layout:'float'});
  await host.apps.change({action:'layout',id,layout:'split'});
  const unlinked=await host.apps.change({action:'unlink',id,project:a});
  assert.deepEqual(unlinked.projectApps,{});
  assert.deepEqual(unlinked.projectLinks[a],[copy.id]);
  assert.deepEqual(unlinked.workspaceLayouts,{[a]:['float','focus'],[id]:['split','focus']});
  const removed=await host.apps.change({action:'delete',id});
  assert.deepEqual(removed.projectLinks,{[a]:[copy.id]});
  assert.deepEqual(removed.workspaceLayouts,{[a]:['float','focus']});
});

test('app backend uses saved bytes, not editable files or supplied code, and enforces application scope',async t=>{
  const {host,src,dir}=await appFixture(t);
  const manifest=JSON.parse(await fs.readFile(path.join(src,'manifest.json'),'utf8'));
  const script="def main(params, secrets): return 7";
  await fs.writeFile(path.join(src,'backend.py'),script);
  await assert.rejects(host.preview(src),/backend 权限/);
  manifest.capabilities.push('backend');
  manifest.backendSecrets=['API_KEY'];
  await fs.writeFile(path.join(src,'manifest.json'),JSON.stringify(manifest));
  const {id,versions}=await host.apps.save({token:(await host.preview(src)).token});
  const hash=versions[0].hash;
  await host.apps.change({id,action:'open',hash});
  assert.equal(host.asset(hash,'backend.py'),null);
  await fs.writeFile(path.join(src,'backend.py'),'other code');
  const call=async(method,request)=>({method,request});
  const args={app:id,hash,action:'run',params:{n:2},source:'replacement'};
  const result=await host.apps.backend(args,call);
  assert.deepEqual(result,{method:'backend.run',request:{app:id,hash,project:'',source:script,params:{n:2}}});
  await assert.rejects(host.apps.backend({...args,project:dir},call),/已变化/);
  await assert.rejects(host.apps.backend({...args,action:'allow'},call),/凭据/);
  const next=await host.preview(src);
  await host.apps.save({token:next.token,id,baseHash:hash});
  await assert.rejects(host.apps.backend(args,call),/已变化/);
});

test('shared snapshots exclude chat and project bindings and only update after a verified preview',async t=>{
  const {host,src}=await appFixture(t),recipient=(await appFixture(t)).host;
  const manifest=JSON.parse(await fs.readFile(path.join(src,'manifest.json'),'utf8'));
  manifest.capabilities.push('backend');
  await fs.writeFile(path.join(src,'manifest.json'),JSON.stringify(manifest));
  await fs.writeFile(path.join(src,'backend.py'),'def main(params, secrets): return 1');
  const saved=await host.apps.save({token:(await host.preview(src)).token,designId:'SECRET-DESIGN'});
  const id=saved.id,hash=saved.versions[0].hash;
  await host.apps.change({id,hash,action:'open',chatId:'SECRET-CHAT',scope:'["SECRET-PROJECT"]'});
  const link='team-item';
  async function receive(hash){
    const pack=await host.apps.transfer({id,hash}),temp=await recipient.apps.transfer();
    try{
      const data=await fs.readFile(pack.path);
      assert.doesNotMatch(data.toString(),/SECRET-/);
      await fs.writeFile(temp.path,data);
      const info=pack.info,token=temp.token;
      assert.ok(info.permissions.includes('backend'));
      assert.ok(pack.files.includes('backend.py'));
      await assert.rejects(recipient.apps.receive({token,info:{...info,permissions:[]}}),/不一致/);
      const plugin=await recipient.apps.receive({token,info});
      assert.equal(plugin.hash,hash);
      await fs.appendFile(temp.path,' ');
      await assert.rejects(recipient.apps.receive({token,info}),/不一致/);
      return plugin.token;
    }finally{
      await host.apps.release(pack.token);await recipient.apps.release(temp.token);
      await assert.rejects(fs.stat(temp.path),{code:'ENOENT'});
    }
  }
  const token=await receive(hash);
  assert.equal((await recipient.inventory()).apps.length,0);
  const copy=await recipient.apps.save({token,teamSource:link});
  assert.equal(copy.teamSource,link);
  assert.ok(!copy.chatId&&!copy.projectChats&&!copy.designId);
  await fs.appendFile(path.join(src,'index.html'),'<!-- revised -->');
  const next=await host.preview(src);
  await host.apps.save({token:next.token,id,baseHash:hash});
  const second=await receive(next.hash);
  assert.equal((await recipient.inventory()).apps[0].versions[0].hash,hash);
  const updated=await recipient.apps.save({id:copy.id,baseHash:hash,token:second,teamSource:link});
  assert.deepEqual(updated.versions.map(v=>v.hash),[next.hash,hash]);
  assert.throws(()=>recipient.receivedPackage([['../index.html','']]),/无效/);
  assert.throws(()=>recipient.receivedPackage([['a.html',''],['A.html','']]),/重复/);
});

test('broken workbench does not prevent startup, home recovery or selecting a known-good version',async t=>{
  const {host,create,src}=await appFixture(t);
  const first=await host.apps.save({token:(await host.preview(src)).token});
  await fs.appendFile(path.join(src,'main.js'),'\n// new edition');
  const next=await host.preview(src);
  await host.apps.save({id:first.id,baseHash:first.versions[0].hash,token:next.token});
  await host.apps.change({id:first.id,action:'open',chatId:'study',hash:next.hash});
  await host.apps.change({id:'last',action:'startup'});
  await fs.appendFile(path.join(host.root,next.id,next.hash,'main.js'),'\n// damaged');
  await assert.rejects(host.apps.preview({id:first.id,hash:next.hash}),/不一致/);
  await host.apps.change({id:first.id,action:'failed',hash:next.hash});
  const startup=await create().inventory();
  assert.ok(startup.apps[0].failure);
  assert.equal(startup.startup,'home');
  const after=await host.recover();
  assert.equal(after.apps[0].versions.length,2);
  const preview=await host.apps.preview({id:first.id,hash:first.versions[0].hash});
  await host.apps.save({id:first.id,baseHash:next.hash,token:preview.token});
  const restored=await create().inventory();
  assert.equal(restored.apps[0].failure,undefined);
  assert.equal(restored.apps[0].versions[0].hash,first.versions[0].hash);
  assert.equal(restored.apps[0].chatId,'study');
});

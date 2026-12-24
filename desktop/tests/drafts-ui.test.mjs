import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');

test('real workbench keeps input locally across new chat, switching and reload', {skip:!process.env.COWORK_PYTHON,timeout:90000},async()=>{
  const root=path.resolve(process.env.COWORK_QA_ROOT||path.resolve(desktop,'../.tmp/nov17-draft-path/ui'));await mkdir(root,{recursive:true});const data=await mkdtemp(path.join(root,'case-'));
  const fixture=String.raw`
const {app,screen}=require('electron');
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {Backend}=require(${JSON.stringify(path.join(desktop,'electron/backend.cjs'))});
const original=Backend.prototype.call;let window,backend,saves=0;
let pause,failLayout='',failOpen='',created=0;
let failBootstrap=!process.env.COWORK_INPUT_RESTART,preloads=0,homeRequests=0;
const trace=[],writes=[];
Backend.prototype.call=async function(method,p={}){
  backend=this;
  if(method==='app.bootstrap'&&failBootstrap){
    await this.ready;
    failBootstrap=false;
    throw Error('工作台初始数据读取超时');
  }
  if(method==='skills.preload')preloads++;
  if(method==='favorites.list' && p.include_issues===false)homeRequests++;
  if(method==='draft.save'||method==='draft.get'){saves++;throw Error('输入不应发起后台草稿同步');}
  if(method==='conversation.create')created++;
  if(method==='view.save')writes.push({id:p.conversation_id,revision:p.revision});
  if(method==='view.layout'&&failLayout&&p.conversation_id===failLayout)throw Error('layout unavailable');
  if(method==='conversation.get'&&p.activate&&p.conversation_id===failOpen)throw Error('读取聊天失败');
  const result=await original.call(this,method,p);
  if(pause && pause.method===method && pause.id===p.conversation_id && (method!=='conversation.get'||p.activate)){
    const gate=pause;pause=null;gate.started.resolve();await gate.release.promise;
  }
  return result;
};
app.getVersion=()=>${JSON.stringify(JSON.parse(await (await import('node:fs/promises')).readFile(path.join(desktop,'package.json'),'utf8')).version)};
app.on('browser-window-created',(_e,value)=>window=value);
require(${JSON.stringify(path.join(desktop,'electron/main.cjs'))});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const timer=setTimeout(()=>{console.error('draft UI timeout');app.exit(1);},80000);
app.whenReady().then(async()=>{
  while(!window)await delay(20);
  window.webContents.on('console-message',details=>{
    if(details.message.startsWith('conversation_state '))trace.push(JSON.parse(details.message.slice('conversation_state '.length)));
  });
  const read=code=>window.webContents.executeJavaScript(code);
  const until=async(code)=>{for(let i=0;i<450;i++){try{if(await read(code))return;}catch{}await delay(40);}throw Error('Timed out: '+code+' '+await read('document.body.textContent'));};
  const text=async value=>read('(()=>{const e=document.querySelector(\'textarea[aria-label="消息输入"]\');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,'+JSON.stringify(value)+');e.dispatchEvent(new Event("input",{bubbles:true}));})()');
  const reload=async()=>{await new Promise(resolve=>{window.webContents.once('did-finish-load',resolve);window.webContents.reload();});await until('!!document.querySelector(\'textarea[aria-label="消息输入"]\')');};
  if(!process.env.COWORK_INPUT_RESTART){
    await until('document.querySelector(".host-startup")?.textContent.includes("工作台初始数据读取超时")');
    const socket=backend.socket;
    assert.ok(socket?.writable);
    assert.equal(await read('!!document.querySelector(".new-chat,.composer") || document.body.innerText.includes("尚未配置对话模型")'),false);
    assert.equal(preloads,0);
    if(process.env.COWORK_DRAFT_SCREENSHOTS){
      await fs.mkdir(process.env.COWORK_DRAFT_SCREENSHOTS,{recursive:true});
      await fs.writeFile(path.join(process.env.COWORK_DRAFT_SCREENSHOTS,'startup-failure.png'),(await window.webContents.capturePage()).toPNG());
    }
    await read('document.querySelector(".host-startup button.primary").click()');
    await until('!!document.querySelector(".workbench-home [aria-label=消息输入]")');
    assert.equal(backend.socket,socket,'retry reused the healthy service connection');
    for(let i=0;i<100&&(!preloads||!homeRequests);i++)await delay(30);
    assert.equal(preloads,1);
    assert.ok(homeRequests);
  }
  await until('!!document.querySelector(".new-chat")');
  if(process.env.COWORK_INPUT_RESTART){
    await until('!!document.querySelector(".workbench-home [aria-label=消息输入]")');
    await reload();
    assert.ok(await read('!!document.querySelector(".workbench-home [aria-label=消息输入]")'));
    await read('[...document.querySelectorAll(".history-select")].find(e=>e.textContent.includes("当前未发送")).click()');
    await until('document.querySelector(\'textarea[aria-label="消息输入"]\')?.value.includes("当前未发送")');
    const boot=await original.call(backend,'app.bootstrap',{});
    const restored=await read('JSON.parse(localStorage.getItem('+JSON.stringify('cowork-pending-draft:'+boot.last_conversation)+')).value');
    assert.equal(restored.attachments.length,1);assert.equal(await fs.readFile(restored.attachments[0].path,'utf8'),'input carry fixture');
    assert.equal(saves,0);assert.equal(await read('document.querySelectorAll(".draft-recovery").length'),0);
    console.log('DRAFT_RESTART_OK');clearTimeout(timer);
    await read('window.cowork.call("app.quit")').catch(error=>{if(!String(error).includes('disposed'))throw error;});return;
  }
  await read('document.querySelector(".new-chat").click()');
  await until('!!document.querySelector(".conversation-toolbar") || !!document.querySelector(".composer")');
  await delay(400);
  let bootstrap=await original.call(backend,'app.bootstrap',{});const cid=bootstrap.last_conversation;assert.ok(cid);
  await original.call(backend,'conversation.rename',{conversation_id:cid,title:'已有聊天'});
  await original.call(backend,'draft.save',{conversation_id:cid,value:{text:'旧版后台内容',attachments:[]}});
  await reload();
  await until('document.querySelector("[aria-label=消息输入]")?.value==="旧版后台内容"');
  await until('window.cowork.call("conversation.get",{conversation_id:'+JSON.stringify(cid)+'}).then(c=>c.draft_revision===-1)');
  const content='当前未发送的要求\n保留原有文件，并核对文档中的链接。';
  await text(content);
  const attachment=await original.call(backend,'workspace.attach_data',{conversation_id:cid,name:'材料.txt',base64:Buffer.from('input carry fixture').toString('base64')});
  await read('(()=>{const key='+JSON.stringify('cowork-pending-draft:'+cid)+';const entry=JSON.parse(localStorage.getItem(key));entry.value.attachments=['+JSON.stringify(attachment)+'];localStorage.setItem(key,JSON.stringify(entry));})()');
  await reload();
  await until('document.querySelector(\'textarea[aria-label="消息输入"]\').value.includes("当前未发送")');
  assert.equal(await read('document.querySelectorAll(".draft-recovery").length'),0);
  await read('document.querySelector(".new-chat").click()');await delay(600);
  bootstrap=await original.call(backend,'app.bootstrap',{});const next=bootstrap.last_conversation;assert.notEqual(next,cid);
  assert.equal(await read('document.querySelector(\'textarea[aria-label="消息输入"]\').value'),content);
  let local=await read('JSON.parse(localStorage.getItem('+JSON.stringify('cowork-pending-draft:'+next)+')).value');
  assert.equal(local.attachments.length,1);assert.notEqual(local.attachments[0].path,attachment.path);
  assert.equal(await fs.readFile(local.attachments[0].path,'utf8'),'input carry fixture');
  await original.call(backend,'file.describe',{conversation_id:next,path:local.attachments[0].path});
  assert.equal(await read('JSON.parse(localStorage.getItem('+JSON.stringify('cowork-pending-draft:'+cid)+')).value.text'),'');
  // Clicking new chat on an unsent blank chat keeps the same input and target.
  await read('document.querySelector(".new-chat").click()');await delay(200);
  assert.equal((await original.call(backend,'app.bootstrap',{})).last_conversation,next);
  await read('[...document.querySelectorAll(".history-select")].find(e=>e.textContent.includes("已有聊天")).click()');
  await until('document.querySelector(\'textarea[aria-label="消息输入"]\').value===""');
  await text('原聊天的另一项要求');
  await until('[...document.querySelectorAll(".history-select")].some(e=>e.textContent.includes("当前未发送"))');
  await read('[...document.querySelectorAll(".history-select")].find(e=>e.textContent.includes("当前未发送")).click()');
  await until('document.querySelector(\'textarea[aria-label="消息输入"]\').value.includes("当前未发送")');
  for(let i=0;i<2;i++){
    await reload();await until('document.querySelector(\'textarea[aria-label="消息输入"]\').value.includes("当前未发送")');
    assert.equal(await read('document.querySelectorAll(".draft-recovery").length'),0);
  }
  assert.equal(await read('JSON.parse(localStorage.getItem('+JSON.stringify('cowork-pending-draft:'+cid)+')).value.text'),'原聊天的另一项要求');
  assert.equal(saves,0,'typing, navigation and reload perform no draft RPC');
  // Real renderer, backend and SQLite. Hold individual replies, and issue a
  // real rename to deliver conversation_changed during the opening request.
  const rpc=(method,params)=>original.call(backend,method,params);
  const a=(await rpc('conversation.create',{})).id;
  const file=await rpc('workspace.create',{conversation_id:a,name:'恢复.txt',text:'磁盘正文'});
  const edit={path:file.path,name:file.name,fingerprint:file.fingerprint,text:'未保存的正文',saved:'磁盘正文'};
  const old={editors:[edit],activeFile:file.path,workspaceOpen:true,workspace:{selected:'file:'+file.path}};
  for(let i=-1;i<7;i++)await rpc('view.save',{conversation_id:a,revision:i,value:old});
  const selectA=async()=>{
    const button='[...document.querySelectorAll(".history-select")].find(e=>e.textContent.includes("恢复竞态"))';
    await until('Boolean('+button+')');await read(button+'.click()');
  };
  const waitStage=async(stage)=>{
    for(let i=0;i<250;i++){if(trace.some(e=>e.stage===stage&&e.conversation_id===a))return;await delay(30);}
    throw Error('missing '+stage+' '+JSON.stringify(trace));
  };
  const delayed=async method=>{
    trace.length=0;
    const gate=pause={method,id:a,started:Promise.withResolvers(),release:Promise.withResolvers()};
    await selectA();
    await Promise.race([gate.started.promise,delay(8000).then(()=>{throw Error('missing '+method+' '+JSON.stringify(trace))})]);
    await rpc('conversation.rename',{conversation_id:a,title:'恢复竞态 '+method});
    await waitStage('refresh_deferred');
    return gate.release.resolve;
  };
  const leave=async()=>{
    const count=created;
    await read('document.querySelector(".new-chat").click()');
    await until('!!document.querySelector("[aria-label=消息输入]")&&history.state?.conversationId&&history.state.conversationId!=='+JSON.stringify(a));
    assert.equal(created,count+1);
    assert.equal((await rpc('view.get',{conversation_id:a})).editors[0].text,edit.text);
  };
  await rpc('conversation.rename',{conversation_id:a,title:'恢复竞态'});
  const finishGet=await delayed('conversation.get');
  finishGet();await waitStage('restored');
  await until('!!document.querySelector(".file-toolbar .primary")');
  failLayout=a;await leave();await waitStage('layout_failed');failLayout='';
  failOpen=a;await selectA();await waitStage('open_failed');
  await until('document.querySelector(".loading[role=alert]")?.textContent.includes("读取聊天失败")');
  assert.equal(await read('!!document.querySelector("[aria-label=消息输入]")'),false);
  failOpen='';trace.length=0;
  await read('document.querySelector(".loading[role=alert] button").click()');
  await waitStage('restored');await until('!!document.querySelector(".file-toolbar .primary")');
  await leave();
  const finishFile=await delayed('file.open');
  await leave(); // Must not wait for file.open or write an empty editor list.
  finishFile();
  await selectA();await waitStage('restored');
  await until('!!document.querySelector(".file-toolbar .primary")');
  assert.equal(writes.filter(w=>w.id===a).length,0);
  assert.equal((await rpc('conversation.get',{conversation_id:a})).view_revision,7);
  assert.equal(saves,0);
  if(process.env.COWORK_DRAFT_SCREENSHOTS)await fs.mkdir(process.env.COWORK_DRAFT_SCREENSHOTS,{recursive:true});
  if(process.env.COWORK_DRAFT_SCREENSHOTS)await fs.writeFile(path.join(process.env.COWORK_DRAFT_SCREENSHOTS,'recovered.png'),(await window.webContents.capturePage()).toPNG());
  // A real conflicting edit must still protect both the other writer's
  // contents and this window's input and newly created local page.
  const external={...edit,text:'另一个窗口的编辑'};
  await rpc('view.save',{conversation_id:a,revision:7,value:{...old,editors:[external]}});
  const beforeConflict=created;
  trace.length=0;
  await text('核对后再发送');
  await read('document.querySelector(".workspace-bar > button[title=新标签页]").click()');
  const addPage='[...document.querySelectorAll(".workspace-start button")].find(e=>e.textContent.includes("新建页面"))';
  await until('Boolean('+addPage+')');await read(addPage+'.click()');
  await waitStage('work_failed');
  await read('document.querySelector(".new-chat").click()');
  await waitStage('new_chat_failed');
  await until('document.body.textContent.includes("工作区已有更新")');
  assert.equal(created,beforeConflict);
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'核对后再发送');
  assert.ok(await read('!!document.querySelector("[aria-label=文稿文件名]")'));
  assert.deepEqual([...new Set(writes.filter(w=>w.id===a).map(w=>w.revision))],[7]);
  assert.equal((await rpc('view.get',{conversation_id:a})).editors[0].text,external.text);
  // Discard only the deliberately conflicting empty test page.
  await reload();
  await read('[...document.querySelectorAll(".history-select")].find(e=>e.textContent.includes("当前未发送")).click()');
  await until('document.querySelector("[aria-label=消息输入]")?.value.includes("当前未发送")');
  if(process.env.COWORK_DRAFT_SCREENSHOTS){await fs.mkdir(process.env.COWORK_DRAFT_SCREENSHOTS,{recursive:true});await fs.writeFile(path.join(process.env.COWORK_DRAFT_SCREENSHOTS,'local-input.png'),(await window.webContents.capturePage()).toPNG());}
  window.setSize(1000,800);window.webContents.setZoomFactor(1.25);
  await read('window.cowork.call("settings.theme",{theme:"dark"})');await delay(400);
  assert.ok(await read('document.documentElement.scrollWidth<=innerWidth+1'),'small scaled window has no horizontal overflow');
  assert.equal(await read('document.querySelectorAll(".draft-recovery").length'),0);
  if(process.env.COWORK_DRAFT_SCREENSHOTS)await fs.writeFile(path.join(process.env.COWORK_DRAFT_SCREENSHOTS,'local-input-dark.png'),(await window.webContents.capturePage()).toPNG());
  console.log('DRAFT_UI_OK '+JSON.stringify({scale:screen.getPrimaryDisplay().scaleFactor,zoom:window.webContents.getZoomFactor(),size:window.getSize()}));
  clearTimeout(timer);await read('window.cowork.call("app.quit")').catch(error=>{if(!String(error).includes('disposed'))throw error;});
}).catch(async error=>{clearTimeout(timer);console.error(error);try{await original.call(backend,'app.shutdown',{});}catch{}app.exit(1);});
`;
  const script=path.join(data,'fixture.cjs');await writeFile(script,fixture);
  try{
    const env={...process.env,COWORK_APP_DATA_DIR:data,TEMP:data,TMP:data,APPDATA:data,LOCALAPPDATA:data};delete env.ELECTRON_RUN_AS_NODE;
    for(const restart of [false,true]){
      const child=spawn(require('electron'),[script],{env:{...env,...(restart?{COWORK_INPUT_RESTART:'1'}:{})},windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';
      child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
      const code=await new Promise((resolve,reject)=>{child.on('exit',resolve);child.on('error',reject);});
      assert.equal(code,0,output);assert.match(output,restart?/DRAFT_RESTART_OK/:/DRAFT_UI_OK/);
      console.log(output.match(/DRAFT_(?:UI|RESTART)_OK[^\r\n]*/)?.[0]);
    }
  }finally{await rm(data,{recursive:true,force:true,maxRetries:6,retryDelay:300});}
});

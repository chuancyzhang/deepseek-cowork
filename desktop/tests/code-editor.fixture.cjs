// Real main/preload/renderer and isolated service; hold one receipt to exercise stop during submit.
const electron=require('electron'),Module=require('node:module');
const {app}=electron,fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const originalLoad=Module._load;
const {Backend}=require('../electron/backend.cjs');
const backendCall=Backend.prototype.call;
let releaseReceipt;
Backend.prototype.call=async function(method,params,...rest){
  const result=await backendCall.call(this,method,params,...rest);
  if(method==='conversation.send'&&params?.text==='持续核对')await new Promise(resolve=>{releaseReceipt=resolve});
  return result;
};
const native=['1','hidden'].includes(process.env.COWORK_EDITOR_NATIVE);
app.getVersion=()=>require('../package.json').version;
class HiddenWindow extends electron.BrowserWindow {
  constructor(options){super({...options,show:false,webPreferences:{...options.webPreferences,offscreen:!native,backgroundThrottling:false}});}
  show(){if(process.env.COWORK_EDITOR_NATIVE==='1')super.show();} showInactive(){}
}
Module._load=function(name,...rest){return name==='electron'?{...electron,BrowserWindow:HiddenWindow}:originalLoad.call(this,name,...rest);};
if(!native)app.commandLine.appendSwitch('disable-gpu');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),errors=[];let window;
const deadline=setTimeout(()=>{console.error('EDITOR_TIMEOUT',errors);app.exit(1);},100000);
const read=async code=>{try{return await window.webContents.executeJavaScript(code);}catch(error){throw Error(code+'\n'+error.message);}};
const until=async(code,timeout=12000)=>{const start=Date.now();while(Date.now()-start<timeout){if(await read(`Boolean(${code})`))return;await delay(40);}throw Error('Timed out: '+code+'\n'+await read('document.body.innerText')+'\n'+errors.join('\n'));};
async function openSettings(){
  await read('document.querySelector(".sidebar-utilities > button").click()');
  await until('!!document.querySelector(".account-menu [data-route=settings]")');
  await read('document.querySelector(".account-menu [data-route=settings]").click()');
}
const click=async text=>{const selector=`[...document.querySelectorAll('button')].find(el=>el.textContent.trim()===${JSON.stringify(text)}&&!el.closest('[hidden]'))`;await until(`Boolean(${selector})`);await read(`${selector}.click()`);};
const rpc=(method,params={})=>read(`window.cowork.call(${JSON.stringify(method)},${JSON.stringify(params)})`);
const snapshot=async(name,selector)=>{const target=process.env.COWORK_EDITOR_SCREENSHOTS;if(!target)return;await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');await window.webContents.capturePage();await delay(150);await fs.mkdir(target,{recursive:true});
  const zoom=window.webContents.getZoomFactor();
  const rect=selector?await read(`(()=>{const {left,top,right,bottom}=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();const z=${zoom};return {x:Math.ceil(left*z),y:Math.ceil(top*z),width:Math.floor(right*z)-Math.ceil(left*z),height:Math.floor(bottom*z)-Math.ceil(top*z)};})()`):undefined;
  await fs.writeFile(path.join(target,name+'.png'),(await window.webContents.capturePage(rect)).toPNG());};
const input=async text=>read(`(()=>{const el=document.querySelector('[aria-label="消息输入"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
const key=async(keyCode,modifiers=[])=>{window.webContents.sendInputEvent({type:'keyDown',keyCode,modifiers});window.webContents.sendInputEvent({type:'keyUp',keyCode,modifiers});await delay(80);};
app.once('browser-window-created',(_event,win)=>{
  window=win;win.webContents.on('console-message',details=>{if(details.level==='error')errors.push(details.message);});
  win.webContents.once('did-finish-load',()=>void run().catch(async error=>{console.error(error.stack,errors);await snapshot('failure');try{await rpc('app.quit');}catch{app.exit(1);}process.exitCode=1;}));
});
async function run(){
  console.log('EDITOR_DISPLAY',JSON.stringify({native,visible:window.isVisible(),scaleFactor:electron.screen.getDisplayMatching(window.getBounds()).scaleFactor,bounds:window.getBounds()}));
  await until('Boolean(document.querySelector("[aria-label=消息输入]"))');
  if((await rpc('app.bootstrap')).new_installation){
    await until('!!document.querySelector(".setup-later")');
    await read('document.querySelector(".setup-later").click()');
    await until('!document.querySelector(".model-setup")');
  }
  await input('保留这条原草稿');await read('document.querySelector(".chat-header-tools [aria-label=工作区]").click()');
  await until('Boolean(document.querySelector(".workspace"))');
  assert.equal(await read('document.querySelectorAll(".workspace-bar [aria-label=打开运行详情],.workspace-bar [aria-label=打开子代理]").length'),0);
  await until('document.querySelector(".workspace-start [aria-label=打开子代理]")');
  const toggleTabs='document.querySelector("[aria-label=全部标签页]")';
  const tabSearch='document.querySelector("[aria-label=搜索标签页]")';
  const currentTab='document.querySelector(".navigator-tab[aria-current=page]")';
  const visibleTabs='[...document.querySelectorAll(".workspace-tabs [role=tab]")].filter(tab=>tab.checkVisibility())';
  await until('document.querySelector(".tab-navigator.pinned.left")');
  assert.equal(await read(currentTab+'.textContent'),'新标签页');
  await snapshot('workspace-new','.workspace');
  await click('侧边聊天');
  await until('document.querySelector(".side-source select")');
  await read('document.querySelector("[aria-label=清除继承来源]").click()');
  await until('document.querySelector(".side-source")?.textContent.includes("继承上下文")');
  await read(`(()=>{const el=document.querySelector(".side-composer textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,"独立草稿");el.dispatchEvent(new Event("input",{bubbles:true}));})()`);
  await until('document.querySelector(".workspace-tabs [role=tab] [aria-label=草稿]")');
  await read('document.querySelector("[aria-label=\'关闭 新侧边聊天\']").click()');
  await until('document.querySelector(".closed-side")');
  await read('document.querySelector(".closed-side").click()');
  await until('document.querySelector(".side-composer textarea")?.value==="独立草稿"');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留这条原草稿');
  await read('document.querySelector("[aria-label=\'关闭 新侧边聊天\']").click()');
  const cid=(await rpc('app.bootstrap')).last_conversation,conversation=await rpc('conversation.get',{conversation_id:cid}),workspace=conversation.meta.workspace_dir;
  assert.ok(path.resolve(workspace).startsWith(path.resolve(process.env.COWORK_APP_DATA_DIR)),workspace);
  const contents={'Demo.java':'public class Demo {\r\n    public static void main(String[] args) {\r\n        System.out.println("你好");\r\n    }\r\n}\r\n',
    'demo.py':'def greet(name):\n    return f"你好，{name}"\n', 'demo.ts':'type User = {name: string};\nconst user: User = {name: "Cowork"};\n',
    'demo.js':'const greeting = "你好";\r\n'+Array.from({length:100},(_,i)=>'// 保留代码行 '+i+'\r\n').join(''),
    '说明.md':'# 说明\n\n保留写作预览。','notes.txt':'纯文本，不出现写作工具栏。'};
  for(const [name,text] of Object.entries(contents))await fs.writeFile(path.join(workspace,name),text);
  await read('document.querySelector("[aria-label=工作区文件]").click()');
  await until('document.querySelector(".file-navigator")');
  await until('document.querySelector(".file-navigator.pinned.left") && !document.querySelector(".tab-navigator")');
  for(const [name,language] of [['Demo.java','java'],['demo.py','python'],['demo.ts','typescript'],['demo.js','javascript']]){
    await click(name);await until(`document.querySelector('.code-editor footer')?.textContent.includes(${JSON.stringify(language)})`);
    await until('document.querySelectorAll(".cm-content .cm-line span").length>0');
    assert.equal(await read('document.querySelectorAll(".workspace-content iframe").length'),0);
    assert.equal(await read('document.querySelectorAll(".code-editor-actions").length'),0,'editor actions share the file toolbar');
    assert.ok(await read('Boolean(document.querySelector(".file-toolbar [aria-label=查找替换]"))'));
  }
  await read(toggleTabs+'.click()');
  await until('document.querySelectorAll(".navigator-tab").length===4');
  assert.equal(await read(visibleTabs+'.length'),1);
  await read('document.querySelector(".workspace-bar [title=新标签页]").click()');
  await until(currentTab+'?.textContent==="新标签页"');
  await snapshot('workspace-tabs','.workspace');
  await read('document.querySelector("[title=移到右侧]").click()');
  await until('document.querySelector(".tab-navigator").getBoundingClientRect().left>=document.querySelector(".workspace-content").getBoundingClientRect().right-1');
  await read(tabSearch+'.focus()');
  await window.webContents.insertText('demo.p');
  await until('document.querySelectorAll(".navigator-tab").length===1');
  await key('Enter');
  await until(currentTab+'?.textContent==="demo.py" && document.querySelector(".code-editor footer")?.textContent.includes("python")');
  assert.equal(await read(tabSearch+'.value'),'');
  await snapshot('workspace-tabs-right','.workspace');
  await read('document.querySelector("[title=展开工作区]").click()');
  await read('document.querySelector(".navigator-tab[title=对话]").click()');
  await until('document.querySelector(".conversation").checkVisibility()');
  assert.equal(await read('document.querySelector(".conversation").getBoundingClientRect().right<=document.querySelector(".tab-navigator").getBoundingClientRect().left+1'),true);
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留这条原草稿');
  await read('document.querySelector("[title=恢复分栏]").click()');
  await until(currentTab+'?.textContent==="demo.py"');
  window.setSize(900,720);window.webContents.setZoomFactor(1.25);
  await until('document.querySelector(".workspace").clientWidth<390 && !document.querySelector(".workspace-navigator")');
  await read(toggleTabs+'.click()');
  await until('document.querySelector(".tab-navigator.floating.right")');
  await snapshot('workspace-tabs-narrow','.workspace');
  await read('document.querySelector(".workspace-content").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}))');
  await until('!document.querySelector(".tab-navigator")');
  window.setSize(1400,930);window.webContents.setZoomFactor(1);
  await until('document.querySelector(".tab-navigator.pinned.right")');
  await read('document.querySelector("[title=取消固定标签页导航]").click()');
  await until('document.querySelector(".tab-navigator.floating.right")');
  assert.equal(await read(visibleTabs+'.length'),4);
  await key('Escape');
  await until('!document.querySelector(".tab-navigator") && document.activeElement==='+toggleTabs);
  await read(toggleTabs+'.click()');
  await until('document.activeElement==='+tabSearch);
  await key('Up');
  await until('document.activeElement.matches(".navigator-tab") && document.activeElement.textContent==="demo.js"');
  window.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});
  window.webContents.sendInputEvent({type:'char',keyCode:'\r'});
  window.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});
  await until('!document.querySelector(".tab-navigator") && document.querySelector(".code-editor footer")?.textContent.includes("javascript")');
  await read('document.querySelector("[aria-label=工作区文件]").click()');
  await until('document.querySelector(".file-navigator.floating.right")');
  await read('document.querySelector("[title=固定文件导航]").click()');
  await until('document.querySelector(".file-navigator.pinned.right")');
  await read('document.querySelector("[title=移到左侧]").click()');
  await read('document.querySelector(".cm-content").focus()');await key('End',['control']);await window.webContents.insertText('// 编辑草稿');await delay(100);
  await until('document.querySelector(".code-editor footer")?.textContent.includes("未保存")');
  await read('document.querySelector(".cm-scroller").scrollTop=250');await delay(100);
  await click('demo.py');await until('document.querySelector(".code-editor footer")?.textContent.includes("python")');
  await click('demo.js');await until('document.querySelector(".code-editor footer")?.textContent.includes("javascript")');
  assert.ok(await read('document.querySelector(".cm-scroller").scrollTop>0'));
  await read('document.querySelector(".cm-content").focus()');await key('Z',['control']);
  await until('!document.querySelector(".code-editor footer").textContent.includes("未保存")');
  await key('End',['control']);await window.webContents.insertText('// 保存验证');await key('S',['control']);
  await until('!document.querySelector(".code-editor footer").textContent.includes("未保存")');
  assert.equal(await fs.readFile(path.join(workspace,'demo.js'),'utf8'),contents['demo.js']+'// 保存验证');
  await click('Demo.java');await until('document.querySelector(".code-editor footer")?.textContent.includes("java")');
  await read('document.querySelector("[title=取消固定文件导航]").click()');
  await until('document.querySelector(".file-navigator.floating.left")');
  await read('document.querySelector("[aria-label=工作区文件]").click()');
  await until('!document.querySelector(".file-navigator")');
  await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  await snapshot('code-editor-light');
  await read('document.querySelector("[title=更多文件操作]").click()');
  await until('[...document.querySelectorAll(".file-actions-menu button")].some(button=>button.textContent==="跳转行")');
  await click('自动换行');
  await until('document.querySelector(".cm-lineWrapping")');
  await read('document.querySelector("[title=更多文件操作]").click()');await click('取消自动换行');
  if (!await read('Boolean(document.querySelector(".cm-search"))')) await click('查找替换');
  await until('document.querySelector(".cm-search")');
  await rpc('themes.appearance',{value:{mode:'dark',reading:{}}});
  window.setMinimumSize(0,0);window.setSize(900,720);window.webContents.setZoomFactor(1.25);
  await until('document.documentElement.dataset.theme==="dark"');await delay(200);
  assert.ok(await read('document.querySelector(".code-editor").getBoundingClientRect().right<=innerWidth+1'));
  assert.ok(await read('document.documentElement.scrollWidth<=innerWidth+1'));
  await snapshot('code-editor-dark-scaled');
  window.setSize(1400,930);window.webContents.setZoomFactor(1);await rpc('themes.appearance',{value:{mode:'light',reading:{}}});
  await read('document.querySelector("[aria-label=工作区文件]").click()');await until('document.querySelector(".file-navigator")');
  await click('说明.md');await until('!document.querySelector(".file-navigator") && document.querySelector(".workspace-content iframe")');
  await until('document.querySelector(".file-toolbar [aria-label=编辑文档]")');
  const writer=window.webContents.mainFrame.frames.find(frame=>frame.url.startsWith('cowork-plugin:'));
  assert.equal(await writer.executeJavaScript('getComputedStyle(document.querySelector("header")).display'),'none');
  await snapshot('markdown-preview','.workspace');
  await read('document.querySelector("[aria-label=编辑文档]").click()');
  await until('document.querySelector("[aria-label=预览文档]")');
  await writer.executeJavaScript('(()=>{const input=document.querySelector("#text");input.value+="\\n\\n保留 Markdown 草稿";input.dispatchEvent(new Event("input"));})()');
  await until('document.querySelector(".file-toolbar .primary")?.textContent==="保存"');
  await read('document.querySelector("[aria-label=预览文档]").click()');
  await until('document.querySelector("[aria-label=编辑文档]")');
  await snapshot('markdown-draft','.workspace');
  window.setSize(900,720);window.webContents.setZoomFactor(1.25);await delay(180);
  assert.ok(await read('document.querySelector(".file-toolbar").scrollWidth<=document.querySelector(".file-toolbar").clientWidth+1'));
  await snapshot('markdown-narrow','.workspace');
  await read('document.querySelector("[aria-label=编辑文档]").click()');await until('document.querySelector("[aria-label=预览文档]")');
  assert.ok(await read('document.querySelector(".file-toolbar").scrollWidth<=document.querySelector(".file-toolbar").clientWidth+1'),'Markdown editing actions must fit the same toolbar');
  await read('document.querySelector("[title=更多文件操作]").click()');await click('标题');
  await until('document.querySelector(".file-toolbar .primary")');
  assert.ok((await writer.executeJavaScript('document.querySelector("#text").value')).endsWith('## '),'formatting commands reach the current writing view');
  await snapshot('markdown-edit-narrow','.workspace');
  window.setSize(1400,930);window.webContents.setZoomFactor(1);
  assert.equal(await read('document.querySelectorAll(".code-editor").length'),0);
  await read('document.querySelector("[aria-label=工作区文件]").click()');await until('document.querySelector(".file-navigator")');
  await click('notes.txt');await until('document.querySelector(".code-editor footer")?.textContent.includes("纯文本")');
  await read('document.querySelector("[title=收起工作区]").click()');
  await assert.rejects(rpc('settings.page',{page:'experiments'}),/设置页面不存在/);
  const setField=async(label,value)=>read(`(()=>{const el=document.querySelector('[aria-label="${label}"]');if(el instanceof HTMLInputElement)Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});else el.value=${JSON.stringify(value)};el.dispatchEvent(new Event(el instanceof HTMLInputElement?'input':'change',{bubbles:true}));})()`);
  const openMedia=async()=>{
    await click('能力');
    await until('document.querySelector("[aria-label=查看多媒体]")');
    await read('document.querySelector("[aria-label=查看多媒体]").click()');
    await until('document.querySelector(".media-config-form")');
  };
  await openMedia();
  await until('document.querySelector(".tool-files summary")');
  await read('document.querySelector(".tool-files summary").click()');
  await until('document.querySelector(".skill-file")?.value.includes("multimedia")');
  assert.equal(await read('document.querySelector(".skill-file").readOnly'),true);
  await read('document.querySelector(".tool-files summary").click()');
  assert.equal(await read('document.querySelectorAll(".media-model-select").length'),3);
  assert.equal(await read('document.querySelector(".multimedia-plugin").textContent.includes("音频")'),false);
  assert.equal(await read('document.querySelector(".media-config-actions .primary").disabled'),true);
  await setField('视频生成模型','__add');await setField('模型服务','__new');
  await setField('模型标识','agnes-video-2.5-flash');await setField('服务名称','验证服务');
  await setField('服务地址','https://apihub.agnes-ai.com/v1');await setField('API Key','test-only-no-request');
  await read('document.querySelector(".media-inline-model summary").click()');await setField('接口协议','openai');
  await click('使用此模型');await until('document.querySelector(".inline-error")?.textContent.includes("Agnes")');
  assert.equal(await read('document.querySelector("[aria-label=模型标识]").value'),'agnes-video-2.5-flash');
  assert.equal(await read('JSON.stringify(localStorage).includes("test-only-no-request")'),false);
  assert.equal(Object.keys((await rpc('media.config')).bindings).length,0);
  await read('document.querySelector(".media-inline-model .inline-error").scrollIntoView({block:"center"})');await snapshot('multimedia-repair');
  await setField('接口协议','agnes');await click('使用此模型');await until('!document.querySelector(".media-inline-model")');
  await click('保存并启用');await until('document.querySelector(".media-config-actions .primary")?.textContent.includes("去聊天使用")');
  let media=await rpc('media.config');assert.equal(media.enabled,true);assert.equal(media.bindings.video_generate.model,'agnes-video-2.5-flash');
  const channelId=media.bindings.video_generate.channel_id;
  assert.equal((await rpc('media.tasks',{conversation_id:cid})).length,0);
  await until('!document.querySelector(".media-config-actions .primary").disabled');
  await snapshot('multimedia-config','.multimedia-plugin');
  await setField('视频生成模型','');await click('取消修改');
  await until('document.querySelector("[aria-label=视频生成模型]").value.includes("agnes-video")');
  await setField('视频生成模型','');await rpc('skills.enable',{name:'multimedia',enabled:false});await click('保存并停用');
  await until('document.querySelector(".inline-error")?.textContent.includes("已更新")');
  assert.equal(await read('document.querySelector("[aria-label=视频生成模型]").value'),'');
  await click('读取最新配置并保留编辑');await until('!document.querySelector(".inline-error")');
  assert.equal(await read('document.querySelector("[aria-label=视频生成模型]").value'),'');
  await click('取消修改');await click('保存并启用');await until('document.querySelector(".media-config-actions .primary")?.textContent.includes("去聊天使用")');
  await rpc('themes.appearance',{value:{mode:'dark',reading:{}}});window.setSize(900,720);window.webContents.setZoomFactor(1.25);
  await until('document.documentElement.dataset.theme==="dark"');await delay(250);
  assert.ok(await read('document.documentElement.scrollWidth<=innerWidth+1'));
  assert.ok(await read('document.querySelector(".media-config-actions .primary").getBoundingClientRect().right<=innerWidth+1'));
  await read('document.querySelector(".media-config-actions").scrollIntoView({block:"end"})');await snapshot('multimedia-dark-small');
  window.setSize(1400,930);window.webContents.setZoomFactor(1);await rpc('themes.appearance',{value:{mode:'light',reading:{}}});
  await click('去聊天使用');await until('document.querySelector("[aria-label=消息输入]")');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留这条原草稿');
  for(const model of ['agnes-video-2.5-flash','agnes-image-2.5-flash','my-video-chat-model'])await rpc('settings.save_model',{channel_id:channelId,model_name:model,name:'验证服务',base_url:'https://apihub.agnes-ai.com/v1'});
  const settings=await rpc('settings.get'),chat=settings.models.find(item=>item.model_name==='my-video-chat-model');
  await rpc('settings.select_model',{model_id:chat.id});
  await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  await openSettings();await click('执行引擎');
  await until('document.querySelector("[data-setting-anchor=execution_engine] input:checked")');
  assert.equal(await read('document.querySelector("[data-setting-anchor=execution_engine] input:checked").value'),'cowork');
  assert.deepEqual(await read('[...document.querySelectorAll("[data-setting-anchor=execution_engine] input[type=radio]")].map(option=>option.value)'),['cowork','dsh']);
  await read('document.querySelector("input[value=dsh]").click()');
  assert.equal((await rpc('settings.page',{page:'engine'})).values.execution_engine, 'cowork');
  await click('取消修改');
  await until('document.querySelector("input[value=cowork]").checked');
  await snapshot('execution-engine');
  await click('返回聊天');await until('document.querySelector("[aria-label=消息输入]")');
  await read('document.querySelector(".model-trigger").click()');await until('document.querySelector(".model-menu")');
  assert.ok(await read('document.querySelector(".model-menu .picker-list").textContent.includes("my-video-chat-model")'));
  assert.equal(await read('document.querySelector(".model-menu .picker-list").textContent.includes("agnes-video-2.5-flash")'),false);
  assert.equal(await read('document.querySelectorAll(".model-media-link").length'),0);
  await snapshot('chat-model-picker');await click('管理对话模型');
  await until('document.querySelector(".management-nav [aria-current=page]")?.textContent.includes("模型与服务")');
  await click('返回聊天');await until('document.querySelector("[aria-label=消息输入]")');

  await openMedia();
  const imageChoice=JSON.stringify([channelId,'agnes-image-2.5-flash','agnes']);
  const videoChoices=await read('[...document.querySelector("[aria-label=视频生成模型]").options].map(option=>option.textContent)');
  assert.equal(videoChoices.some(label=>label.includes('agnes-image-2.5-flash')),false);
  await setField('图片生成模型',imageChoice);await click('保存配置');
  await until('document.querySelector(".media-config-actions .primary")?.textContent.includes("去聊天使用")');
  await click('去聊天使用');await until('document.querySelector("[aria-label=消息输入]")');

  // A local provider exercises missing configuration -> skill page -> original task.
  const http=require('node:http');let analyses=0,requests=0;
  const sideStream=Promise.withResolvers();
  const mainStream=Promise.withResolvers();
  const rollout=Promise.withResolvers();
  const server=http.createServer((req,res)=>{if(req.method==='GET'&&req.url==='/v1/models'){
    res.setHeader('Content-Type','application/json');
    return res.end(JSON.stringify({data:['fixture','model-one','model-two','model-three'].map(id=>({id}))}));
  }let raw='';req.on('data',chunk=>raw+=chunk);req.on('end',()=>{
    const body=JSON.parse(raw);requests++;console.log('MEDIA_FIXTURE_REQUEST',body.model,requests);
    // The host can append a submission-time workspace observation as a user-role record.
    const lastUser=body.messages.findLast(message=>message.role==='user'
      && !JSON.stringify(message.content).includes('本条用户消息发送时的右侧工作区快照'));
    const prompt=JSON.stringify(lastUser?.content||'');
    if(prompt.includes('制定灰度发布计划')||prompt.includes('监督主聊天')||prompt.includes('AI 协作消息')){
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n');
      const end=reason=>{chunk({},reason);res.end('data: [DONE]\n\n')};
      const communicate=(id,args)=>{chunk({tool_calls:[{index:0,id,type:'function',function:{name:'conversation_communicate',arguments:JSON.stringify(args)}}]});end('tool_calls')};
      if(prompt.includes('AI 协作消息')){
        chunk({content:'已补充回滚条件，并保留原有发布范围。'});end('stop');
      }else if(prompt.includes('制定灰度发布计划')){
        chunk({content:'计划先向 20% 的新增用户开放，观察 30 分钟后再扩大范围。'});
        rollout.resolve(()=>end('stop'));
      }else if(!body.messages.some(m=>m.tool_call_id==='watch-start')){
        communicate('watch-start',{action:'subscribe',message:'核对回滚条件是否完整'});
      }else if(!body.messages.some(m=>m.tool_call_id==='watch-advice')){
        communicate('watch-advice',{action:'send',type:'notify',message:'请补上回滚条件。错误率连续 5 分钟超过 1% 时，恢复到上一版本。'});
      }else{
        chunk({content:'已提醒主聊天补充回滚条件。我会继续检查后续修改。'});end('stop');
      }
      return;
    }
    if(prompt.includes('主对话独立核对')){
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.flushHeaders();
      mainStream.resolve(()=>res.end('data: '+JSON.stringify({choices:[{index:0,delta:{content:'主对话独立完成。'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'));
      return;
    }
    if(prompt.includes('核对指标口径')){
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.flushHeaders();
      const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n');
      const end=reason=>{chunk({},reason);res.end('data: [DONE]\n\n')};
      const tool=(id,name,args)=>{chunk({tool_calls:[{index:0,id,type:'function',function:{name,arguments:JSON.stringify(args)}}]});end('tool_calls')};
      if(body.messages.some(m=>m.tool_call_id==='side-scope-question')){chunk({content:'统计范围已核对。'});end('stop')}
      else if(body.messages.some(m=>m.tool_call_id==='side-tool-search')){
        tool('side-scope-question','request_user_input',{message:'选择统计范围',questions:[{id:'scope',header:'范围',question:'使用哪个统计范围？',options:[{label:'全部',description:'统计所有项目'},{label:'当前项目',description:'仅统计当前项目'}]}]});
      }else sideStream.resolve({
        think(){chunk({reasoning_content:'核对统计范围和排除项。'})},
        ask(){tool('side-tool-search','tool_search',{query:'request_user_input'})}
      });
      return;
    }
    if(prompt.includes('持续核对')){
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      const stream=setInterval(()=>res.write('data: '+JSON.stringify({choices:[{index:0,delta:{content:'核对中。'},finish_reason:null}]})+'\n\n'),150);
      res.on('close',()=>clearInterval(stream));
      return;
    }
    if(prompt.includes('回滚条件')||prompt.includes('发布清单')){
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      const content=prompt.includes('回滚条件')?'连续 5 分钟超过错误率阈值时触发回滚。':'发布清单已核对，可以继续确认回滚条件。';
      res.end('data: '+JSON.stringify({choices:[{index:0,delta:{content},finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
      return;
    }
    if(body.model==='video-analysis'){analyses++;res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:'视频内容：本地验证完成。'}}]}));return;}
    const tools=body.messages.filter(message=>message.role==='tool');let name,args;
    if(!tools.length){name='tool_search';args={query:'multimedia video understand media_create'};}
    else if(!tools.some(message=>String(message.content).includes('"task_id"'))){name='media_create';args={capability:'video_understand',prompt:'概括视频内容',inputs:['https://example.test/video.mp4']};}
    const delta=name?{tool_calls:[{index:0,id:'call-'+requests,type:'function',function:{name,arguments:JSON.stringify(args)}}]}:{content:'需求已保留，请配置视频理解模型后继续。'};
    res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'close'});
    res.end('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason:null}]})+'\n\ndata: '+JSON.stringify({id:'fixture',choices:[{index:0,delta:{},finish_reason:name?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  });});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const localBase='http://127.0.0.1:'+server.address().port+'/v1';
    const updated=await rpc('settings.save_model',{name:'本地验证',model_name:'fixture',api_key:'local-fixture-key',base_url:localBase});
    await rpc('settings.permission',{enabled:true});await rpc('conversation.preferences',{conversation_id:cid,value:{selected_model_id:updated.selected_model_id}});
    await openSettings();await click('返回聊天');await until('document.querySelector("[aria-label=消息输入]")');
    await input('分析这个视频 https://example.test/video.mp4');await read('document.querySelector(".send-button").click()');
    await until('document.querySelector(".chat-media-tasks")?.textContent.includes("配置模型")',30000);
    const pending=(await rpc('media.tasks',{conversation_id:cid}))[0];assert.equal(pending.status,'needs_configuration');assert.equal(analyses,0);
    await click('配置模型');await until('document.querySelector(".media-config-form")');
    await setField('视频理解模型','__add');
    media=await rpc('media.config');const localChannel=media.channels.find(channel=>channel.base_url===localBase);
    await setField('模型服务',localChannel.channel_id);await setField('模型标识','video-analysis');
    await click('使用此模型');await until('!document.querySelector(".media-inline-model")');await click('保存配置');
    await until('document.querySelector(".media-config-actions .primary")?.textContent.includes("去聊天使用")');await click('去聊天使用');
    await click('继续任务');await until('document.querySelector(".chat-media-tasks")?.textContent.includes("已完成")');
    const complete=await rpc('media.tasks',{conversation_id:cid});assert.equal(complete.length,1);assert.equal(complete[0].id,pending.id);assert.equal(analyses,1);
    const original=await rpc('conversation.get',{conversation_id:cid});assert.equal(original.messages.filter(message=>message.role==='user').length,1);
    await until('document.querySelector(".composer-right .send-button[title=发送消息]:disabled")',30000);
    await input('核对发布清单。');await read('document.querySelector(".send-button").click()');
    await until('[...document.querySelectorAll("article")].some(el=>el.innerText.includes("发布清单已核对")&&el.querySelector("[title=从此轮开侧边聊天]"))',30000);
    await read('[...document.querySelectorAll("article")].find(el=>el.innerText.includes("发布清单已核对")).querySelector("[title=从此轮开侧边聊天]").click()');
    await until('document.querySelector(".side-source select")');
    await read(`(()=>{const el=document.querySelector(".side-composer textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,"确认回滚条件");el.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await read('document.querySelector(".side-composer .send-button").click()');
    await until('document.querySelector(".side-feed")?.innerText.includes("连续 5 分钟超过错误率阈值")',30000);
    assert.ok(await read('Boolean(document.querySelector(".side-origin summary"))'));
    const parentMessages=(await rpc('conversation.get',{conversation_id:cid})).messages;
    assert.equal(parentMessages.filter(m=>m.role==='user'&&!m.meta?.hidden).length,2);
    assert.ok(parentMessages.every(m=>!String(m.content).includes('确认回滚条件')||m.role!=='user'));
    assert.ok(parentMessages.filter(m=>m.meta?.source==='workbench_submission').every(m=>m.meta.hidden&&m.meta.session_id===cid));
    await snapshot('side-chat-live','.main-shell');
    const editSide=text=>read(`(()=>{const el=document.querySelector(".side-composer textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await until('document.querySelector(".side-feed .process-duration")?.textContent.includes("用时")');
    assert.equal(await read('document.querySelectorAll(".side-feed .reply-process").length'),0);
    await editSide('核对指标口径');
    await until('document.querySelector(".side-composer .send-button[title=发送]:enabled")');
    await read('document.querySelector(".side-composer .send-button").click()');
    await until('document.querySelector(".side-feed .run-state")?.textContent.includes("正在处理")');
    const stream=await sideStream.promise;
    stream.think();
    await until('document.querySelector(".side-feed .process-summary[aria-expanded=true]")?.innerText.includes("正在处理")');
    assert.equal(await read('document.querySelectorAll(".side-feed .run-state").length'),0);
    await read('document.querySelector(".side-feed .thinking summary").click()');
    await until('document.querySelector(".side-feed .thinking")?.innerText.includes("核对统计范围和排除项")');
    await snapshot('side-chat-process','.main-shell');
    await read('document.querySelector("[aria-label=\'关闭 确认回滚条件\']").click()');
    await until('[...document.querySelectorAll(".closed-side")].some(el=>el.textContent.includes("确认回滚条件"))');
    await read('[...document.querySelectorAll(".closed-side")].find(el=>el.textContent.includes("确认回滚条件")).click()');
    await until('document.querySelector(".side-feed .thinking")?.innerText.includes("核对统计范围和排除项")');
    stream.ask();
    await until('document.querySelector(".side-feed .process-summary")?.innerText.includes("等待你的回答") && document.querySelector(".side-feed .interaction")',30000);
    assert.equal(await read('document.querySelector(".message-scroll .interaction")'),null);
    await click('提交回答');
    await until('document.querySelector(".side-feed .process-summary[aria-expanded=false]")?.textContent.includes("用时") && document.querySelector(".side-feed")?.innerText.includes("统计范围已核对。")');
    assert.equal(await read('document.querySelectorAll(".side-feed .process-duration").length'),2);
    assert.equal(await read('document.querySelector(".message-scroll")?.innerText.includes("统计范围已核对。")'),false);
    await input('主对话独立核对');
    await until('document.querySelector(".composer-right .send-button[title=发送消息]:enabled")');
    await read('document.querySelector(".composer-right .send-button").click()');
    const finishMain=await mainStream.promise;
    await editSide('持续核对');
    await until('document.querySelector(".side-composer .send-button[title=发送]:enabled")');
    await read('document.querySelector(".side-composer .send-button").click()');
    await until('document.querySelector(".workspace-tabs [aria-label=运行中]") && document.querySelector(".side-composer .send-button[title=停止当前回答]:enabled")');
    assert.equal(typeof releaseReceipt,'function');
    await editSide('持续核对补充');
    await read('document.querySelector(".side-composer .send-button[title=停止当前回答]").click()');
    await until('!document.querySelector(".workspace-tabs [aria-label=运行中]")');
    await until('document.querySelector(".side-feed")?.innerText.includes("已停止")');
    assert.ok(await read('document.querySelector(".message-scroll .run-state")?.textContent.includes("正在处理")'));
    finishMain();
    await until('document.querySelector(".message-scroll")?.innerText.includes("主对话独立完成。")');
    releaseReceipt();
    await until('document.querySelector(".side-composer .send-button[title=发送]:enabled")');
    assert.equal(await read('document.querySelector(".side-composer textarea").value'),'持续核对补充');
    await read('document.querySelector(".side-composer .send-button").click()');
    await until('document.querySelector(".side-composer .send-button[title=停止当前回答]:enabled")');
    await editSide('待补充');
    await until('document.querySelector(".side-composer .send-button[title=补充消息]:enabled")');
    await snapshot('side-chat-running','.main-shell');
    await click('停止当前回答');
    await until('!document.querySelector(".workspace-tabs [aria-label=运行中]") && document.querySelector(".workspace-tabs [aria-label=草稿]")');
    assert.equal(await read('document.querySelector(".side-composer textarea").value'),'待补充');
    const menu='document.querySelector("[aria-label=更多侧边聊天操作]")';
    await read(menu+'.focus();'+menu+'.click()');await key('Escape');
    await until('!document.querySelector(".side-menu")');
    await read(menu+'.click()');await read('document.querySelector(".side-feed").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}))');
    await until('!document.querySelector(".side-menu")');
    const startRename=async()=>{
      await read(menu+'.click()');await click('重命名');
      await until('document.activeElement?.getAttribute("aria-label")==="侧边聊天名称"');
    };
    await startRename();await key('Escape');
    await until('!document.querySelector("[aria-label=侧边聊天名称]")');
    // Offscreen Electron windows need focus emulation to deliver native focusout events.
    window.webContents.debugger.attach('1.3');
    await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
    await startRename();await read('document.querySelector(".side-composer textarea").focus()');
    await until('!document.querySelector("[aria-label=侧边聊天名称]")');
    window.webContents.debugger.detach();
    const ownerTitle=await read('document.querySelector(".history-select[aria-current=true]").title');
    await startRename();
    await read('(()=>{const el=document.querySelector("[aria-label=侧边聊天名称]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,"回滚核对");el.dispatchEvent(new Event("input",{bubbles:true}));})()');
    await key('Enter');await until('document.querySelector(".side-chat-bar strong")?.innerText==="回滚核对"');
    await click('移入左侧栏');
    await until('!document.querySelector(".side-chat")');
    await click('前往查看');
    await until('document.querySelector(".history-select[aria-current=true]")?.title==="回滚核对"');
    await read(`[...document.querySelectorAll(".history-select")].find(el=>el.title===${JSON.stringify(ownerTitle)}).click()`);
    await until('document.querySelector(".chat-media-tasks")?.textContent.includes("已完成")');
    await read('document.querySelector("[title=收起工作区]").click()');
    await snapshot('multimedia-chat');
    // Start a fresh task and open its first side chat before the first answer is complete.
    await read('document.querySelector(".new-chat").click()');
    await until('!document.querySelector(".chat-media-tasks") && document.querySelector("[aria-label=消息输入]")');
    await input('制定灰度发布计划，先给出首批范围和观察时间。');
    await until('document.querySelector(".composer-right .send-button[title=发送消息]:enabled")');
    await read('document.querySelector(".composer-right .send-button").click()');
    const finishRollout=await rollout.promise;
    await read('document.querySelector(".chat-header-tools [aria-label=工作区]").click()');
    await click('侧边聊天');
    await until('document.querySelector(".side-source")?.textContent.includes("继承上下文")');
    await editSide('确认回滚条件');
    await read('document.querySelector(".side-composer .send-button").click()');
    await until('document.querySelector(".side-feed")?.innerText.includes("连续 5 分钟超过错误率阈值")');
    await startRename();
    await read('(()=>{const el=document.querySelector("[aria-label=侧边聊天名称]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,"发布审查");el.dispatchEvent(new Event("input",{bubbles:true}));})()');
    await key('Enter');await until('document.querySelector(".side-chat-bar strong")?.innerText==="发布审查"');
    await editSide('请监督主聊天，检查回滚条件是否完整。');
    await until('document.querySelector(".side-composer .send-button[title=发送]:enabled")');
    await read('document.querySelector(".side-composer .send-button").click()');
    await until('document.querySelector(".side-watch") && document.querySelector(".side-feed")?.innerText.includes("继续检查后续修改")',30000);
    await until('document.querySelector(".message-scroll .peer-message")?.innerText.includes("错误率连续")');
    await read('const feed=document.querySelector(".side-feed");feed.scrollTop=feed.scrollHeight');
    await snapshot('side-supervision','.main-shell');
    await editSide('保留我的监督草稿');
    await read('document.querySelector("[aria-label=\'关闭 发布审查\']").click()');
    await until('!document.querySelector(".side-chat")');
    await read('document.querySelector(".message-scroll .peer-title").click()');
    await until('document.querySelector(".side-watch") && document.querySelector(".side-composer textarea").value==="保留我的监督草稿"');
    await rpc('themes.appearance',{value:{mode:'dark',reading:{}}});
    window.setSize(1000,760);window.webContents.setZoomFactor(1.25);
    await until('document.documentElement.dataset.theme==="dark" && window.innerWidth<=800');
    await snapshot('side-supervision-narrow','.main-shell');
    await click('结束监督');
    await until('!document.querySelector(".side-watch")');
    assert.equal(await read('document.querySelector(".side-composer textarea").value'),'保留我的监督草稿');
    finishRollout();
    await until('document.querySelector(".message-scroll")?.innerText.includes("已补充回滚条件")');
    window.setSize(1400,930);window.webContents.setZoomFactor(1);
    await rpc('themes.appearance',{value:{mode:'light',reading:{}}});
    await read(`[...document.querySelectorAll(".history-select")].find(el=>el.title===${JSON.stringify(ownerTitle)}).click()`);
    await until('document.querySelector(".chat-media-tasks")?.textContent.includes("已完成")');
    await openMedia();
    assert.equal(await read('document.querySelector("[aria-label=视频理解模型]").value.includes("video-analysis")'),true);
    await setField('视频理解模型','');
    await setField('视频生成模型','');
    await setField('图片生成模型','');
    await click('保存并停用');
    await until('document.querySelector(".media-config-actions .primary")?.textContent.includes("保存并启用")');
    assert.equal((await rpc('settings.get')).multimedia_enabled,false);
    assert.deepEqual((await rpc('media.config')).bindings,{});
    await click('返回聊天');await until('document.querySelector(".chat-media-tasks")?.textContent.includes("已完成")');
    assert.equal((await rpc('media.tasks',{conversation_id:cid})).length,1);

    const spare=await rpc('settings.save_model',{name:'备用服务',model_name:'spare',api_key:'spare-fixture-key',base_url:localBase});
    await rpc('settings.select_model',{model_id:updated.selected_model_id});
    window.setSize(960,760);window.webContents.setZoomFactor(1.25);
    await until('window.innerWidth <= 768');
    await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
    await openSettings();await click('模型与服务');
    await until('[...document.querySelectorAll(".model-service h3")].some(el=>el.textContent==="本地验证")');
    await read('document.querySelector(\'[aria-label="编辑服务 本地验证"]\').click()');await click('获取模型');
    await until('document.querySelectorAll(".model-catalog input[type=checkbox]").length===3');
    const picked=()=>read('document.querySelectorAll(".model-catalog input:checked").length');
    assert.equal(await picked(),0);
    await click('全选');assert.equal(await picked(),3);await click('取消全选');assert.equal(await picked(),0);
    await read('[...document.querySelectorAll(".model-catalog .model-choice")].filter(el=>el.textContent!=="model-three").forEach(el=>el.click())');
    assert.equal(await picked(),2);await snapshot('model-catalog');
    assert.ok(await read('document.querySelector(".model-catalog").getBoundingClientRect().right<=innerWidth+1'));
    await click('添加 2 个模型');
    assert.equal((await rpc('settings.channels')).find(channel=>channel.display_name==='本地验证').models.length,1);
    await click('保存服务');
    await until('[...document.querySelectorAll(".model-service h3")].some(el=>el.textContent==="本地验证")');
    assert.equal((await rpc('settings.channels')).find(channel=>channel.display_name==='本地验证').models.length,3);
    const serviceMenu='[aria-label="本地验证 服务操作"]';
    const openDelete=async()=>{await read(`document.querySelector(${JSON.stringify(serviceMenu)}).click()`);await click('删除服务');await until('document.querySelector(".model-service-delete[open]")');};
    await openDelete();assert.equal(await read('document.querySelector(".delete-service-confirm").disabled'),true);
    await click('取消');await until('!document.querySelector(".model-service-delete")');
    assert.equal((await rpc('settings.get')).selected_model_id,updated.selected_model_id);
    await openDelete();
    assert.ok(await read('document.querySelector(".model-service-delete").getBoundingClientRect().right<=innerWidth+1'));
    await read(`(()=>{const field=document.querySelector(".model-service-delete select");field.value=${JSON.stringify(spare.selected_model_id)};field.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await snapshot('delete-service');await click('删除');await until('!document.querySelector(".model-service-delete")');
    assert.equal((await rpc('settings.get')).selected_model_id,spare.selected_model_id);
    assert.equal((await rpc('settings.channels')).some(channel=>channel.display_name==='本地验证'),false);
  } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  assert.equal(errors.filter(error=>/workbench_render_failed|Uncaught|Maximum update/.test(error)).length,0,errors.join('\n'));
  console.log('CODE_EDITOR_MEDIA_OK');
  await read('window.cowork.call("app.quit").catch(error => console.error(error.message)); undefined');
}
require('../electron/main.cjs');

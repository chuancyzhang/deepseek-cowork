// Run the production main/preload/renderer against an isolated real service.
// The only replacement makes its window offscreen; no product RPC is mocked.
const electron=require('electron'),Module=require('node:module');
const {app}=electron,fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {randomUUID}=require('node:crypto');
const originalLoad=Module._load;
app.getVersion=()=>require('../package.json').version;
const fixtureWindows = new Set();
class HiddenWindow extends electron.BrowserWindow {
  constructor(options){
    super({...options,show:false,webPreferences:{...options.webPreferences,offscreen:true,backgroundThrottling:false}});
    fixtureWindows.add(this);
    this.once('closed',()=>fixtureWindows.delete(this));
  }
  show(){} showInactive(){}
}
Module._load=function(name,...rest){return name==='electron'?{...electron,BrowserWindow:HiddenWindow}:originalLoad.call(this,name,...rest);};
app.commandLine.appendSwitch('disable-gpu');
const errors=[];let window;
const rpcTrace=[];
let slowDesign='',previewReads=0,failRead=false;
const reading=new Set(['themes.list','themes.preview','creation.candidate','themes.resolve']);
const {Backend}=require('../electron/backend.cjs'),backendCall=Backend.prototype.call;
Backend.prototype.call=async function(method,p={}){
  if(reading.has(method))previewReads++;
  if(failRead&&method==='creation.candidate'){failRead=false;throw Error('操作较多，请稍后重试。');}
  try{const result=await backendCall.call(this,method,p);if(['view.save','draft.save','conversation.get'].includes(method))rpcTrace.push([method,p.conversation_id,p.revision,result.revision,result.view_revision]);if(method==='conversation.get'&&p.conversation_id===slowDesign)await new Promise(resolve=>setTimeout(resolve,300));return result;}
  catch(error){rpcTrace.push(['FAILED',method,p.conversation_id,p.revision]);throw error;}
};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const deadline=setTimeout(()=>{console.error('CREATION_TIMEOUT',errors);app.exit(1);},100000);
const read=async code=>{try{return await window.webContents.executeJavaScript(code);}catch(error){throw Error(code+'\n'+error.message);}};
const until=async (code,timeout=15000)=>{const start=Date.now();while(Date.now()-start<timeout){if(await read(code))return;await delay(40);}throw Error('Timed out '+code+' '+errors.join('\n'));};
const click=async text=>until(`(()=>{const button=[...document.querySelectorAll('button')].find(el=>(el.textContent.trim()===${JSON.stringify(text)}||el.getAttribute('aria-label')===${JSON.stringify(text)}||el.title===${JSON.stringify(text)})&&!el.closest('[hidden]')&&el.checkVisibility()&&!el.disabled);if(!button)return false;button.click();return true;})()`);
const rpc=(method,params={})=>read(`window.cowork.call(${JSON.stringify(method)},${JSON.stringify(params)})`);
const input=async text=>{await read(`(()=>{const el=document.querySelector('[aria-label="消息输入"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);};
const field=(selector,text)=>read(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));})()`);
const tab=async name=>{
  if(name==='预览'&&await read('!!document.querySelector(".design-canvas .creation-canvas:not([hidden])")'))return;
  if(name==='预览'&&await read('!!document.querySelector(".design-split .creation-panel-toggle")?.checkVisibility()'))return click('收起对话');
  if(name==='想法'||name==='验证')await click('更多工具');
  await click(name);
};
const snapshot=async name=>{
  const target=process.env.COWORK_CREATION_SCREENSHOTS;if(!target)return;
  window.webContents.invalidate();await delay(200);await fs.mkdir(target,{recursive:true});
  await fs.writeFile(path.join(target,name+'.png'),(await window.webContents.capturePage()).toPNG());
};
async function libraryPage(){
  await click('能力');
  await click('应用');
  await until('!!document.querySelector(".saved-app-library")');
}
async function pinCard(name){
  await until(`(()=>{const row=[...document.querySelectorAll(".saved-app-card")].find(el=>el.textContent.includes(${JSON.stringify(name)}));
    const pin=row?.querySelector('[title=置顶]');if(!pin)return false;pin.click();return true;})()`);
  await until(`[...document.querySelectorAll(".saved-app-open")].some(el=>el.textContent===${JSON.stringify(name)})`);
}
async function tryToolbar(cid, workspace) {
  const first = {id:'example.usage-toolbar',name:'用量工具栏',version:'1.0.0',hostApi:2,stateVersion:1,
    contributes:[{id:'usage',kind:'toolbar',target:'chat',action:'usage',showRate:true}]};
  const broken = {...first,previewChecks:[{button:'不存在的按钮',text:'目标文字'}]};
  const fixed = {...first,name:'用量工具栏修正版'};
  const readManifest = ['text_file_read',{path:'interface/manifest.json'}];
  const replace = (from,to) => ['apply_patch',{patch:[
    '*** Begin Patch','*** Update File: interface/manifest.json','@@','-'+JSON.stringify(from),'+'+JSON.stringify(to),'*** End Patch',
  ].join('\n')}];
  const responses = [
    ['apply_patch',{patch:['*** Begin Patch','*** Add File: interface/manifest.json','+'+JSON.stringify(first),'*** End Patch'].join('\n')}],
    readManifest,replace(first,broken),readManifest,replace(broken,fixed),
  ];
  const requests = [];
  const server = createServer(async (req,res) => {
    const buffers = [];
    for await (const chunk of req) buffers.push(chunk);
    const payload = JSON.parse(Buffer.concat(buffers).toString());
    requests.push(payload);
    const completed = payload.messages.filter(message => message.role==='tool' && /^creation-[0-4]$/.test(message.tool_call_id)).length;
    const standalone=payload.messages.length===1&&payload.messages[0].role==='user';
    const plan=standalone&&payload.messages[0].content.includes('产品设计搭档');
    const proposal={goal:'每天看跟进名单',columns:['客户','阶段'],rows:[['甲公司','跟进'],['乙公司','完成'],['丙公司','跟进']],
      rules:['按阶段筛选'],questions:['只看未完成的吗？'],advice:['可以合并两个重复的筛选入口。'],
      options:['list','cards','summary'].map((kind,i)=>({kind,field:'阶段',title:['跟进名单','逐个查看','按阶段汇总'][i],
        why:['快速查找客户','点开看详情','先看各阶段数量'][i],cost:['列多要横向滚动','要多次展开','不显示客户名'][i]}))};
    const response = standalone?null:responses[completed];
    const delta = response ? {tool_calls:[{index:0,id:'creation-'+completed,type:'function',
      function:{name:response[0],arguments:JSON.stringify(response[1])}}]} : {content:plan?JSON.stringify(proposal):standalone?'单独的试算结果':'已完成候选试跑。'};
    const chunk = (body,finish_reason=null) => 'data: '+JSON.stringify({id:'creation-fixture',object:'chat.completion.chunk',
      model:'creation-fixture',choices:[{index:0,delta:body,finish_reason}]})+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'close'});
    res.end(chunk(delta)+chunk({},response?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const settings = await rpc('settings.save_model',{name:'本地设计验证',model_name:'creation-fixture',api_key:'test-only',
      base_url:`http://127.0.0.1:${server.address().port}/v1`,supports_vision:true});
    await read('(()=>{const scope=document.querySelector("[aria-label=修改范围]");scope.value="顶部工具栏";scope.dispatchEvent(new Event("change",{bubbles:true}));})()');
    await read('window.creationUpdates=[];window.cowork.onEvents(events=>window.creationUpdates.push(...events.filter(event=>event.event==="creation_preview_changed")));true');
    await rpc('conversation.send',{conversation_id:cid,request_id:randomUUID(),message_id:randomUUID(),model_id:settings.selected_model_id,
      text:'在顶部工具栏添加用量统计按钮，生成时显示速度。',creation_scope:'顶部工具栏',consume_draft:false});
    for(let patch=0;patch<3;patch++){
      await click('允许这次操作');
      await until('![...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="允许这次操作"&&!button.disabled)');
    }
    await until('document.querySelector(".creation-header")?.textContent.includes("用量工具栏修正版")&&!!document.querySelector(".creation-candidate")',25000);
    await until('document.querySelector(".creation-assistant").textContent.includes("已完成候选试跑。")');
    const providerResult = requests.at(-1).messages;
    const feedback = step => JSON.parse(providerResult.find(message=>message.tool_call_id==='creation-'+step).content).creation_preview;
    assert.equal(feedback(0).ok,true);
    assert.equal(feedback(2).ok,false);
    assert.match(feedback(2).error,/不存在的按钮/);
    assert.equal(feedback(4).ok,true);
    assert.ok(feedback(4).checks.some(check=>check.includes('tok/s')));
    assert.ok(providerResult.some(message=>Array.isArray(message.content)&&message.content.some(part=>
      part.type==='image_url'&&part.image_url.url.startsWith('data:image/png;base64,'))), 'same-turn model request must include the rendered preview image');
    assert.ok((await read('window.creationUpdates')).some(event=>event.conversation_id===cid &&
      event.data.error.includes('不存在的按钮') && event.data.plugin.hash===feedback(0).hash));
    assert.equal((await rpc('plugins.inventory')).plugins.some(plugin=>plugin.id===first.id),false);
    assert.deepEqual([...fixtureWindows],[window],'completed trials must release their windows');
    await read('document.querySelector(".creation-preview-content [aria-label=用量统计]").click()');
    await until('Boolean(document.querySelector(".creation-preview-content [aria-label=用量概览]"))');
    await read('document.querySelector(".creation-preview-content [aria-label=模拟生成]").click()');
    await until('document.querySelector(".creation-preview-content .usage-toolbar-rate")?.textContent.includes("tok/s")');
    await until('!!document.querySelector(".creation-preview-content .usage-sparkline")');
    assert.equal((await rpc('conversation.get',{conversation_id:cid})).run.status,'completed');
    await snapshot('creation-workbench');
    await tab('验证');await click('添加例子');
    await field('.creation-case textarea','查看本次用量');
    await field('.creation-case input','生成速度');
    await read('document.querySelector(".creation-case summary").click()');
    await field('.creation-case details input','未安装的按钮');await click('检查按钮');
    await until('document.querySelector(".creation-mismatch")?.textContent.includes("实际找到 0 个")');
    await tab('预览');
    await click('查看未通过的验证');
    await until('document.querySelector(".creation-case")?.textContent.includes("实际找到 0 个")');
    await read('document.querySelector(".creation-case summary").click()');
    await field('.creation-case details input','用量统计');await click('检查按钮');
    await until('document.querySelector(".creation-results")?.textContent.includes("点击后出现预期文字")');
    await assert.rejects(rpc('creation.check',{conversation_id:cid,hash:'obsolete',button:'用量统计',text:'生成速度'}),/预览已变化/);
    await snapshot('creation-checks');
    await click('用当前做法试算全部例子');
    await until('document.querySelector(".creation-case")?.textContent.includes("单独的试算结果")');
    assert.ok(!requests.at(-1).tools?.length);
    assert.ok(!requests.at(-1).messages[0].content.includes('生成速度'));
    await click('更多工具');await click('表格看板');
    await field('.creation-notebook textarea','每天快速找到需要跟进的客户');
    await click('生成三种可操作方案');
    await until('document.querySelectorAll(".study-choices input").length===3');
    await read('document.querySelectorAll(".study-choices input")[2].click()');
    await until('document.querySelectorAll(".board-stat button").length===2');
    assert.equal(await read('document.querySelector("[aria-label=按哪一列筛选]").value'),'阶段');
    await field('input[placeholder^="筛选值"]','跟进');
    await until('document.querySelectorAll(".board-table tbody tr").length===2');
    await snapshot('creation-board-source');
    const sourceFile=path.join(process.env.COWORK_APP_DATA_DIR,'跟进.csv');
    await fs.writeFile(sourceFile,'客户,阶段\n客户甲,跟进\n客户乙,完成\n客户丙,跟进\n');
    const originalDialog=electron.dialog.showOpenDialog;
    try{
      electron.dialog.showOpenDialog=async()=>({canceled:false,filePaths:[sourceFile]});
      await click('选择表格');
      await until('document.querySelector(".board-table")?.innerText.includes("客户甲")');
    }finally{electron.dialog.showOpenDialog=originalDialog;}
    await fs.writeFile(sourceFile,'客户,阶段\n星辰,跟进\n云帆,完成\n青木,跟进\n');
    await click('应用到独立聊天首页');await click('应用看板');
    await until('document.querySelector(".creation-notebook")?.innerText.includes("源表已更新")');
    assert.equal((await rpc('studio.get',{kind:'boards',scope:'personal'})).value.length,0);
    await click('重新读取');
    await until('document.querySelector(".board-table")?.innerText.includes("星辰")');
    await click('应用到独立聊天首页');await click('应用看板');
    await until('document.querySelector(".creation-notebook")?.textContent.includes("调整当前看板")');
    await field('input[placeholder^="筛选值"]','完成');
    await click('用同一批资料对照原版');
    await until('document.querySelector(".creation-notebook")?.textContent.includes("筛选变化影响 3 条")');
    await tab('想法');
    assert.equal(await read('document.querySelectorAll(".creation-choice select")[1].value'),'pending');
    await field('.creation-notebook textarea','让我快速查看用量');
    await tab('预览');
    // A later disk edit must not replace the version the user just previewed.
    await fs.writeFile(path.join(workspace,'interface/manifest.json'),JSON.stringify(broken));
    await click('应用');
    await until('document.querySelector(".creation-tools-footer")?.textContent.includes("已应用")');
    const installed = (await rpc('plugins.inventory')).plugins.find(plugin=>plugin.id===first.id);
    assert.equal(installed?.hash,feedback(4).hash);
    await click('设计对话');
    await read('document.querySelector(".creation-assistant [aria-label=用量统计]").click()');
    await until('Boolean(document.querySelector(".creation-assistant [aria-label=用量概览]"))');
    await read('document.querySelector(".creation-assistant [aria-label=关闭用量]").click()');
  } catch (error) {
    console.error('CREATION_PROVIDER_REQUESTS',requests.length,requests.at(-1)?.messages
      .filter(message=>message.role==='tool').map(({tool_call_id,content})=>[tool_call_id,String(content).slice(0,450)]));
    throw error;
  } finally { await new Promise(resolve=>server.close(resolve)); }
}
app.once('browser-window-created',(_event,win)=>{
  window=win;win.webContents.on('console-message',details=>{if(details.level==='error')errors.push(details.message);});
  win.webContents.once('did-finish-load',()=>void run().catch(async error=>{
    console.error(error.stack,errors,JSON.stringify(rpcTrace.slice(-70)));await snapshot('failure');
    // Shut down the isolated service even on assertion failure.
    const {Backend}=require('../electron/backend.cjs');
    try{const backend=new Backend({root:path.resolve(__dirname,'../..'),dataDir:process.env.COWORK_APP_DATA_DIR,publish:()=>{}});await backend.ready;await backend.stop();backend.detach();}catch(reason){console.error(reason);}
    app.exit(1);
  }));
});
async function checkModelRouting(cid){
  const received=[[],[]],servers=[];
  let finishReview;
  try{
    const ids=[];
    for(const [i,provider] of ['A','B'].entries()){
      const server=createServer(async(req,res)=>{
        const parts=[];for await(const chunk of req)parts.push(chunk);
        const payload=JSON.parse(Buffer.concat(parts).toString());
        received[i].push(payload);
        const compare=JSON.stringify(payload.messages).includes('只读判断一条例子');
        const content=JSON.stringify(payload.messages).includes('提炼可复用的操作说明')?JSON.stringify({name:'区域汇总',prompt:'按地区汇总数据，列出各区合计。'}):compare?JSON.stringify({decision:JSON.stringify(payload.messages).includes('仅提醒华东')?'排除':'选入',
          reason:JSON.stringify(payload.messages).includes('仅提醒华东')?'客户属于华南，不在华东范围内。':'新版覆盖华南客户。'}):'按地区汇总';
        const chunk=(delta,finish_reason=null)=>'data: '+JSON.stringify({id:'routing',model:provider,
          choices:[{index:0,delta,finish_reason}]})+'\n\n';
        res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'close'});
        const latest=JSON.stringify(payload.messages.findLast(m=>m.role==='user')?.content || '');
        if (latest.includes('review_draft')) {
          res.write(chunk({content:latest.includes("kind='office'")?'正在核对文档材料':'正在核对技能步骤'}));
          finishReview=()=>res.end(chunk({},'stop')+'data: [DONE]\n\n');
          return;
        }
        res.end(chunk({content})+chunk({},'stop')+'data: [DONE]\n\n');
      });
      await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
      servers.push(server);
      const saved=await rpc('settings.save_model',{name:'测试渠道 '+provider,model_name:'model-'+provider,
        api_key:'test-only',base_url:'http://127.0.0.1:'+server.address().port+'/v1'});
      ids.push(saved.selected_model_id);
    }
    assert.notEqual(ids[0],ids[1]);
    await rpc('conversation.preferences',{conversation_id:cid,value:{selected_model_id:ids[0]}});
    window.webContents.send('cowork:events',[{event:'settings_changed'}]);
    await rpc('conversation.send',{conversation_id:cid,request_id:randomUUID(),message_id:randomUUID(),
      model_id:ids[0],consume_draft:false,text:'按地区统计这组虚构数据，北区 12，南区 30。'});
    await until('!!document.querySelector(".message-more>button")');
    assert.equal((await rpc('settings.get')).selected_model_id,ids[1]);
    await read('document.querySelector(".message-more>button").click()');
    await click('存为常用任务');
    await until('document.querySelector(".workspace .review-task")?.innerText.includes("测试渠道 A")');
    assert.ok(await read('document.querySelector(".review-task .task-prompt").getBoundingClientRect().top-document.querySelector(".review-task fieldset").getBoundingClientRect().top<105'));
    assert.equal(await read('document.querySelector(".review-task .draft-name input").value'),'区域汇总');
    assert.equal(await read('!!document.querySelector("dialog[open]")'),false);
    await snapshot('answer-task');
    await field('.review-task .task-prompt textarea','按地区汇总，再检查是否有缺失地区。');
    await click('关闭 常用任务');
    await until('!document.querySelector(".review-task")');
    await read('document.querySelector(".message-more>button").click()');
    await click('存为常用任务');
    await until('!!document.querySelector(".review-task .task-prompt textarea")');
    assert.equal(await read('document.querySelector(".review-task .task-prompt textarea").value'),'按地区汇总，再检查是否有缺失地区。');
    assert.equal(received[0].filter(r=>JSON.stringify(r.messages).includes('提炼可复用的操作说明')).length,1);
    await click('试用与例子');
    await field('[aria-label=试用样例]','ROUTE-ONLY-A 虚构数据北区 42');
    await click('只读试用');await until('!!document.querySelector(".trial-result")');
    assert.equal(received[1].length,0,'The global default must not receive any sample');
    assert.ok(received[0].some(r=>JSON.stringify(r.messages).includes('北区 12')));
    assert.ok(received[0].some(r=>JSON.stringify(r.messages).includes('提炼可复用')));
    assert.ok(received[0].some(r=>JSON.stringify(r.messages).includes('ROUTE-ONLY-A')));
    const count=received[0].length;
    await rpc('conversation.preferences',{conversation_id:cid,value:{selected_model_id:ids[1]}});
    await click('重新试用');await until('document.querySelector(".reusable-task")?.innerText.includes("资料没有发送")');
    assert.equal(received[0].length,count);
    assert.equal(received[1].length,0);
    assert.equal(await read('document.querySelector("[aria-label=试用样例]").value'),'ROUTE-ONLY-A 虚构数据北区 42');
    await rpc('conversation.preferences',{conversation_id:cid,value:{selected_model_id:ids[0]}});
    await click('保存到常用任务');
    await until('document.querySelector(".review-saved")?.innerText.includes("任务已保存")');
    const fromAnswer=(await rpc('favorites.list')).find(item=>item.name==='区域汇总');
    assert.equal(fromAnswer.model_id,ids[0]);
    assert.equal(fromAnswer.prompt,'按地区汇总，再检查是否有缺失地区。');
    await click('关闭 区域汇总');
    // Hold the provider open. A reload at the end of the turn would mask a missing request.
    const aligned='Math.abs(document.querySelector(".workspace-bar").getBoundingClientRect().top-document.querySelector(".app-header").getBoundingClientRect().top)<1';
    async function checkLocalWarning(){
      // While the real run is open, an unrelated unplaceable event must still offer recovery.
      window.setSize(960,760);window.webContents.setZoomFactor(1.25);
      window.webContents.send('cowork:events',[{event:'runtime',conversation_id:cid,
        data:{type:'content',source_message_id:'orphan',run_id:'absent-turn',delta:'不可拼入当前轮'}}]);
      await until('!!document.querySelector(".conversation [role=alert]")');
      assert.equal(await read(aligned),true);
      assert.equal(await read('document.querySelector(".conversation [role=alert]").getBoundingClientRect().top>=document.querySelector(".app-header").getBoundingClientRect().bottom'),true);
      assert.equal(await read('document.querySelector(".messages").innerText.includes("不可拼入当前轮")'),false);
      await snapshot('review-warning');
      const count=received[0].length;
      await read('document.querySelector(".conversation [role=alert] button").click()');
      await until('!document.querySelector(".conversation [role=alert]") && !!document.querySelector(".generation-task")');
      assert.equal(received[0].length,count,'retry must reread the conversation without resubmitting');
      window.setSize(1400,930);window.webContents.setZoomFactor(1);
    }
    for(const [action,request,progress] of [['生成文件','把本轮回答整理成Word 文档。','正在核对文档材料'],['做成技能','把本轮任务的做法整理成技能草稿。','正在核对技能步骤']]){
      slowDesign=cid; // Let the first delta arrive before the history read returns.
      await read('document.querySelector(".message-more>button").click()');
      await click(action);
      if(action==='生成文件')await click('Word 文档');
      try {
        await until('!!document.querySelector(".generation-task") && (document.querySelector(".messages").innerText.includes('+JSON.stringify(progress)+') || !!document.querySelector(".service-error"))');
        assert.equal(await read(aligned),true,'workspace tabs must stay aligned while a review streams');
        assert.equal(await read('!!document.querySelector(".service-error")'),false);
        assert.equal(await read('document.querySelector(".messages").innerText.split('+JSON.stringify(request)+').length-1'),1);
        assert.equal(await read('document.querySelectorAll(".generation-task").length'),1);
        assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留原对话输入');
        await snapshot(action==='生成文件'?'review-stream':'review-skill-stream');
        if(action==='生成文件'){
          await click('从此轮开侧边聊天');
          await until('!!document.querySelector(".workspace .side-chat")');
          assert.equal(await read(aligned),true);
          assert.equal(await read('document.querySelectorAll(".generation-task").length'),1);
          await snapshot('review-side-chat');
          await click('关闭 新侧边聊天');await click('办公稿.docx');
          await until('!!document.querySelector(".review-generating")');
        }else await checkLocalWarning();
      }finally{slowDesign='';finishReview?.();finishReview=undefined;}
      await until('!document.querySelector(".generation-task") && !!document.querySelector(".review-workspace .inline-error")');
    }
    await rpc('conversation.preferences',{conversation_id:cid,value:{selected_model_id:ids[1]}});
    const task=await rpc('favorites.save',{value:{name:'试用路由',prompt:'仅汇总地区',model_id:ids[0],reusable:true,requires_files:true,
      schedule:{schedule_type:'daily',time_of_day:'09:00',enabled:false,prompt_mode:'custom',custom_prompt:'SCHEDULE-ONLY-B',model_id:ids[1]}}});
    const file=path.join(process.env.COWORK_APP_DATA_DIR,'routing.txt');
    await fs.writeFile(file,'REPORT-ONLY-A');
    const receipt=await rpc('favorites.reuse',{id:task.id,request_id:randomUUID(),revision:task.revision,model_id:ids[0],paths:[file],prompt:'OFFICIAL-ONLY-A'});
    const completed=async receipt=>{
      const conversation_id=receipt.conversation_id;
      await until('window.cowork.call("conversation.get",{conversation_id:'+JSON.stringify(conversation_id)+'}).then(c=>c.run?.status==="completed")');
      return (await rpc('conversation.get',{conversation_id})).meta.selected_model_id;
    };
    assert.equal(await completed(receipt),ids[0]);
    assert.ok(received[0].some(r=>JSON.stringify(r.messages).includes('OFFICIAL-ONLY-A')));
    assert.equal(received[1].length,0);
    await until('window.cowork.call("favorites.history",{task_id:'+JSON.stringify(task.id)+'}).then(rows=>rows[0]?.status==="completed")');
    const scheduled=await rpc('favorites.run',{id:task.id,request_id:randomUUID(),source:'schedule'});
    assert.equal(await completed(scheduled),ids[1]);
    assert.ok(received[1].some(r=>JSON.stringify(r.messages).includes('SCHEDULE-ONLY-B')));
    assert.ok(received[1].every(r=>!JSON.stringify(r.messages).includes('ONLY-A')));
    console.log('MODEL_ROUTING_OK',received.map(rows=>rows.length));
    await libraryPage();await click('创建应用');
    await until('!!document.querySelector(".creation-workbench")');
    await tab('想法');await until('!!document.querySelector(".creation-notebook textarea")');
    await field('.creation-notebook textarea','仅提醒华东客户');
    await click('保存笔记版本');
    await until('document.querySelector(".creation-notebook")?.textContent.includes("已保存")');
    await field('.creation-notebook textarea','仅提醒华南客户');
    await tab('验证');await click('添加例子');
    await field('.creation-case textarea','客户甲属于华南');
    await field('.creation-case input','华南客户应进入提醒名单');
    await read('document.querySelector(".creation-notebook .studio-tip summary").click()');
    await click('对照全部例子');
    await until('document.querySelector(".creation-case")?.textContent.includes("规则对比 · 新增")');
    await field('.creation-case select','例外');
    await field('[aria-label=例外说明]','已经单独回访');
    assert.equal(received[1].filter(r=>JSON.stringify(r.messages).includes('只读判断一条例子')).length,2);
    assert.ok(received.flat().every(r=>!JSON.stringify(r.messages).includes('华南客户应进入提醒名单')));
    await read('document.querySelector("[aria-label=例外说明]").scrollIntoView({block:"center"})');
    await snapshot('rule-comparison');
    await tab('想法');await tab('验证');
    await until('document.querySelector("[aria-label=例外说明]")?.value==="已经单独回访"');
    await click('退出创造');await until('!document.querySelector(".creation-workbench")');
    await until('document.querySelector("[aria-label=消息输入]")?.value==="保留原对话输入"');
  }finally{servers.forEach(server=>server.close());}
}
async function checkApplications(original){
  const library=async()=>await rpc('plugins.inventory');
  const back=async()=>{
    await click('Cowork');
    await until('document.querySelector("[aria-label=消息输入]")?.value==="保留原对话输入"');
  };
  const menu=async()=>{
    await until('!!document.querySelector(".active-workbench:not(:disabled)")');
    await read('document.querySelector(".active-workbench").click()');
    await until('!!document.querySelector(".switch-app-menu")');
  };
  await libraryPage();
  await until('!!document.querySelector(".saved-app-card")');
  await click('另存为新应用');await field('.app-name-dialog input','收盘复盘');
  await read('document.querySelector(".app-name-dialog button[type=submit]").click()');
  await until('document.querySelectorAll(".saved-app-card").length===2');
  const copy=(await library()).apps.find(app=>app.id!==original.id);
  assert.equal(copy.name,'收盘复盘');
  assert.ok(!copy.designId);
  await pinCard('收盘复盘');
  await snapshot('workbench-library');
  await read('[...document.querySelectorAll(".saved-app-card")].find(row=>row.textContent.includes("收盘复盘")).querySelector("button").click()');
  await until('document.querySelector(".active-workbench")?.textContent==="收盘复盘"');
  await menu();
  await snapshot('workbench-switcher');
  await click('专注工作台');
  await until('document.querySelector(".active-workbench")?.textContent==="专注工作台"');
  const apps=(await library()).apps;
  assert.notEqual(apps[0].chatId,apps[1].chatId);
  await back();
  await click('收盘复盘');await click('继续设计');
  await until('document.querySelector(".editing-app-name")?.textContent==="收盘复盘"');
  await until('!!document.querySelector(".creation-preview-content iframe")&&!document.querySelector(".creation-candidate")');
  const design=(await library()).apps.find(app=>app.id===copy.id).designId;
  assert.notEqual(design,original.designId);
  const dir=(await rpc('conversation.get',{conversation_id:design})).meta.workspace_dir;
  await fs.appendFile(path.join(dir,'interface/style.css'),'\nbody {line-height:1.6}');
  await click('试跑已有候选');await click('保存更新');
  await until('document.querySelector(".creation-tools-footer")?.textContent.includes("已保存")');
  await click('退出创造');
  await until('!!document.querySelector(".sidebar-apps")');
  await click('收盘复盘');await menu();await click('历史版本');
  await until('document.querySelectorAll(".app-revision-row").length===2');
  await read('document.querySelectorAll(".app-revision-row button")[1].click()');
  await until('!!document.querySelector(".app-version-preview .plugin-surface[data-ready=true]")');
  await click('恢复这个版本');
  await until('!document.querySelector(".app-version-preview")');
  const restored=(await library()).apps.find(app=>app.id===copy.id);
  assert.equal(restored.versions.length,2);
  assert.equal(restored.versions[0].hash,original.versions[0].hash);
  await menu();await click('设为启动应用');
  await until('window.cowork.call("plugins.inventory").then(value=>value.startup===value.lastApp)');
  await back();
  await rpc('themes.appearance',{value:{mode:'dark',reading:{}}});
  window.setSize(900,760);window.webContents.setZoomFactor(1.25);
  await until('document.documentElement.dataset.theme==="dark"');
  await click('专注工作台');await menu();
  assert.ok(await read('document.querySelector(".app-navigation").scrollWidth<=innerWidth+1'));
  await snapshot('workbench-switcher-narrow');
  await read('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await click('Cowork');
  await until('!!document.querySelector(".sidebar-apps")');
  window.setSize(1400,930);window.webContents.setZoomFactor(1);
  const reloaded=new Promise(resolve=>window.webContents.once('did-finish-load',resolve));
  await read('window.history.replaceState({conversationId:""},"")');
  window.webContents.reload();await reloaded;
  await until('document.querySelector(".active-workbench")?.textContent==="收盘复盘"');
  await read('document.querySelector(".host-recovery-toggle").click()');
  await click('恢复内置界面');
  await until('document.querySelectorAll(".saved-app-row").length===2&&!document.querySelector(".active-workbench")&&!document.querySelector("dialog[open]")');
  assert.equal((await library()).startup,'home');
  await input('未发送的首页草稿');
  await click('专注工作台');
  await until('document.querySelector(".active-workbench")?.textContent==="专注工作台"');
  await click('Cowork');
  await until('document.querySelector("[aria-label=消息输入]")?.value==="未发送的首页草稿"');
  await read(`(()=>{
    const items=document.querySelectorAll(".saved-app-row"), transfer=new DataTransfer();
    for (const [i,type] of [[0,"dragstart"],[1,"dragover"],[1,"drop"],[0,"dragend"]])
      items[i].dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:transfer}));
  })()`);
  await until('document.querySelector(".saved-app-open")?.textContent==="收盘复盘"');
  assert.equal((await library()).arranged,true);
  await libraryPage();await click('创建应用');
  await until('!!document.querySelector(".creation-workbench") && !!history.state?.conversationId');
  const fresh=await rpc('conversation.get',{conversation_id:await read('history.state.conversationId')});
  assert.ok(fresh.meta.creation_session);
  const source=path.join(fresh.meta.workspace_dir,'interface');
  await fs.cp(path.resolve(__dirname,'../examples/workbench'),source,{recursive:true});
  const manifest=JSON.parse(await fs.readFile(path.join(source,'manifest.json'),'utf8'));
  manifest.capabilities.push('backend');
  await fs.writeFile(path.join(source,'manifest.json'),JSON.stringify({...manifest,name:'周报助手'}));
  await fs.writeFile(path.join(source,'backend.py'),"def main(params, secrets):\n    return {'total': sum(params['orders'])}\n");
  await fs.appendFile(path.join(source,'main.js'),"\nwindow.readTotal=()=>host.backend.call({orders:[12,30]});\n");
  await rpc('themes.appearance',{value:{mode:'light',reading:{}}});
  await click('试跑已有候选');
  await until('!!document.querySelector(".creation-preview-content [data-ready=true] iframe")');
  const previewFrame=window.webContents.mainFrame.frames.find(item=>item.url.includes('design-pick'));
  assert.match(await previewFrame.executeJavaScript('window.readTotal().catch(e=>e.message)'),/预览不运行后台/);
  await click('保存并打开');
  await until('document.querySelector(".active-workbench")?.textContent==="周报助手"');
  await until('!!document.querySelector("dialog.backend-access[open]")');
  await snapshot('app-backend');
  await click('允许此版本');
  await until('!!document.querySelector(".app-content-main [data-ready=true] iframe")');
  const liveFrame=window.webContents.mainFrame.frames.find(item=>item.url.startsWith('cowork-plugin://'));
  assert.equal(await liveFrame.executeJavaScript('window.readTotal().then(result=>result.total)'),42);
  await menu();await click('应用后台');await click('停用后台');
  await until('!document.querySelector("dialog.backend-access[open]")');
  assert.match(await liveFrame.executeJavaScript('window.readTotal().catch(e=>e.message)'),/后台未启用/);
  await click('Cowork');
  await until('document.querySelector("[aria-label=消息输入]")?.value==="未发送的首页草稿"');

  const project=await rpc('project.save',{name:'市场研究'});
  window.webContents.send('cowork:events',[{event:'settings_changed'}]);
  await until('!!document.querySelector(".project-heading [data-sidebar-more]")');
  await read('document.querySelector(".project-heading [data-sidebar-more]").click()');
  await click('关联应用');
  await until('!!document.querySelector("select[aria-label=项目默认应用]")');
  await field('select[aria-label=项目默认应用]',original.id);
  await snapshot('project-app-default');
  await read('document.querySelector("dialog[open] button.primary").click()');
  await until('!document.querySelector("dialog[open]")&&!!document.querySelector(".project-heading [title*=专注工作台]")');
  assert.equal(await read('!!document.querySelector(".project-heading .project-toggle")'),false,'an empty project has no chats to expand');
  await click('市场研究');
  await until('document.querySelector(".active-workbench")?.textContent==="专注工作台"&&document.querySelector(".app-location")?.textContent==="市场研究"');
  const bound=(await library()).apps.find(a=>a.id===original.id);
  const scoped=Object.values(bound.projectChats)[0];
  assert.notEqual(scoped,bound.chatId);
  const inside=await rpc('conversation.location',{conversation_id:scoped,project_path:project.path});
  assert.equal(inside.in_project,true);
  await read('document.querySelector(".app-location").click()');await snapshot('project-app-menu');
  await read('document.querySelector(".switch-app-menu [role=menuitem]").click()');
  await until('document.querySelector(".app-location")?.textContent==="独立使用"');
  assert.equal((await library()).apps.find(a=>a.id===original.id).chatId,bound.chatId);
  await click('Cowork');
  await until('document.querySelector("[aria-label=消息输入]")?.value==="未发送的首页草稿"');
  await click('市场研究');
  await until('document.querySelector(".active-workbench")?.textContent==="专注工作台"&&document.querySelector(".app-location")?.textContent==="市场研究"');
  assert.equal(await read('history.state.conversationId'),scoped);
  // Sharing the same app requires an explicit choice before replacing it for both projects.
  const otherProject=path.join(project.path,'other');
  await rpc('plugins.apps_change',{action:'link',id:original.id,project:otherProject});
  // App edits are kept per project. The sidebar and the project page reopen the same design.
  await until('!!document.querySelector(".app-bar [aria-label=继续设计]:enabled")');
  await read('document.querySelector(".app-bar [aria-label=继续设计]").click()');
  await until('document.querySelector(".editing-app-name")?.textContent==="市场研究 / 专注工作台"&&!!document.querySelector(".creation-assistant [aria-label=消息输入]")');
  const projectDesign=await read('history.state.conversationId');
  const firstEdit=(await library()).apps.find(a=>a.id===original.id);
  assert.equal(firstEdit.designId,original.designId);
  assert.equal(Object.values(firstEdit.projectDesigns)[0].id,projectDesign);
  assert.notEqual(projectDesign,original.designId);
  const edit=await rpc('conversation.get',{conversation_id:projectDesign});
  assert.equal(edit.meta.workbench_project_path,project.path);
  assert.notEqual(edit.meta.workspace_dir,project.path);
  await input('保留本项目的设计草稿');
  await fs.appendFile(path.join(edit.meta.workspace_dir,'interface/style.css'),'\nbody {line-height:1.7}');
  await click('试跑已有候选');await click('保存更新');
  await until('document.querySelector(".modal")?.textContent.includes("2 个项目")');
  await read('[...document.querySelectorAll(".modal button")].find(el=>el.textContent==="返回").click()');
  await until('!document.querySelector(".modal")');
  assert.equal((await library()).apps.find(a=>a.id===original.id).versions[0].hash,firstEdit.versions[0].hash);
  assert.equal(await read('document.querySelector(".creation-assistant [aria-label=消息输入]").value'),'保留本项目的设计草稿');
  await click('保存更新');
  await until('document.querySelector(".modal")?.textContent.includes("更新共用的应用")');
  await read('[...document.querySelectorAll(".modal button")].find(el=>el.textContent==="保存更新").click()');
  await until('document.querySelector(".creation-tools-footer")?.textContent.includes("已保存")');
  assert.notEqual((await library()).apps.find(a=>a.id===original.id).versions[0].hash,firstEdit.versions[0].hash);
  await rpc('plugins.apps_change',{action:'unlink',id:original.id,project:otherProject});
  await click('退出创造');
  await until('document.querySelector("[aria-label=消息输入]")?.value==="未发送的首页草稿"');
  await click('展开项目聊天');
  await until('!!document.querySelector(".project-conversations .history-select [aria-label=设计对话]")');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'未发送的首页草稿','expanding chats must not open the default app');
  assert.equal(await read('document.querySelector("[aria-label=最近]").textContent.includes("修改 · 专注工作台")'),false);
  await snapshot('project-design');
  await read('document.querySelector(".project-conversations .history-select [aria-label=设计对话]").closest("button").click()');
  await until('document.querySelector(".design-split .creation-assistant [aria-label=消息输入]")?.value==="保留本项目的设计草稿"');
  assert.equal(await read('history.state.conversationId'),projectDesign);
  await click('退出创造');
  await until('document.querySelector("[aria-label=消息输入]")?.value==="未发送的首页草稿"');
  await click('市场研究');await until('document.querySelector(".app-location")?.textContent==="市场研究"');
  assert.equal(await read('history.state.conversationId'),scoped);
  await click('项目');await until('!!document.querySelector(".project-thread [aria-label=设计对话]")');
  await read('document.querySelector(".project-app [title$=操作]").click()');
  await click('继续设计');
  await until('document.querySelector(".design-canvas .creation-assistant [aria-label=消息输入]")?.value==="保留本项目的设计草稿"');
  assert.equal(await read('history.state.conversationId'),projectDesign);
  await click('退出创造');
  await until('document.querySelector("[aria-label=消息输入]")?.value==="未发送的首页草稿"');

  // Link a second independent application without replacing the default.
  await click('收盘复盘');
  await until('document.querySelector(".active-workbench")?.textContent==="收盘复盘"');
  const solo=await read('history.state.conversationId');
  await read('document.querySelector(".app-bar [aria-label=应用对话]").click()');
  await until('!!document.querySelector(".app-chat-panel [aria-label=消息输入]")');
  await input('本周客户访谈');
  await read('document.querySelector(".app-location").click()');
  await click('市场研究');
  await until('!!document.querySelector(".link-project-options details")');
  assert.equal(await read('document.querySelector(".link-project-options>label input").checked'),false);
  await read('document.querySelector(".link-project-options summary").click()');
  await read('document.querySelector(".link-project-options details input").click()');
  await snapshot('app-link');
  await click('关联并进入');
  await until('document.querySelector(".app-location")?.textContent==="市场研究"&&!document.querySelector("dialog[open]")');
  assert.equal(await read('history.state.conversationId'),solo);
  assert.equal(Object.values((await library()).projectApps)[0],original.id);
  await read('document.querySelector(".app-bar [aria-label=调整布局]").click()');
  await click('并排对话');
  await until('document.querySelector(".app-chat-panel [aria-label=消息输入]")?.value==="本周客户访谈"');
  await snapshot('app-layout');
  await click('浮动对话');
  await until('!!document.querySelector(".layout-float .app-chat-panel")');
  await read('document.querySelector(".app-chat-panel [aria-label=收起对话]").click()');
  await until('!!document.querySelector(".app-float-launch")');
  await read('document.querySelector(".app-float-launch").click()');
  await until('document.querySelector(".app-chat-panel [aria-label=消息输入]")?.value==="本周客户访谈"');
  await click('并排对话');
  await click('看原版');
  await until('!document.querySelector(".app-chat-panel")');
  await click('看修改');await click('仅用于此项目');
  await until('!document.querySelector(".layout-tray")&&!!document.querySelector(".layout-split")');
  await read('document.querySelector(".app-location").click()');
  await click('移入独立对话');
  await until('document.querySelector(".link-project-options")?.innerText.includes("没有可移入的独立对话")');
  await read('document.querySelector("dialog[open] button.secondary").click()');
  await click('项目');
  await until('document.querySelectorAll(".project-app").length===2&&!!document.querySelector(".project-thread")');
  await snapshot('project-apps');
  await read('document.querySelector(".project-thread [aria-label=设计对话]").closest("button").click()');
  await until('document.querySelector(".design-split .creation-assistant [aria-label=消息输入]")?.value==="保留本项目的设计草稿"');
  assert.equal(await read('history.state.conversationId'),projectDesign);
  await click('退出创造');
  await until('document.querySelector("[aria-label=消息输入]")?.value==="未发送的首页草稿"');
  await click('市场研究');await until('document.querySelector(".app-location")?.textContent==="市场研究"');
  await click('项目');await until('document.querySelectorAll(".project-thread").length===2');
  const openInterview='[...document.querySelectorAll(".project-thread")].find(el=>el.textContent.includes("本周客户访谈")).click()';
  await read(openInterview);
  await until('document.querySelector(".app-chat-panel [aria-label=消息输入]")?.value==="本周客户访谈"');
  await click('项目');await until('!!document.querySelector(".project-app")');
  await read('document.querySelector(".project-app:has([aria-label=默认应用]) [title$=操作]").click()');
  await click('取消默认');
  await until('!document.querySelector(".project-app [aria-label=默认应用]")');
  await click('返回聊天');await until('!document.querySelector(".project-page")');
  await click('市场研究');
  await until('document.querySelectorAll(".project-app").length===2');
  await read('document.querySelector(".project-page-title [title=项目选项]").click()');
  await click('管理关联应用');
  await until('document.querySelectorAll(".project-links input:checked").length===2');
  await read('document.querySelectorAll(".project-links input:checked").forEach(el=>el.click())');
  await read('document.querySelector("dialog[open] button.primary").click()');
  await until('!document.querySelector(".project-apps")&&!document.querySelector("dialog[open]")');
  assert.equal(await read('document.querySelectorAll("[aria-label=项目应用]").length'),0);
  assert.ok(await read('!!document.querySelector(".project-thread [aria-label=设计对话]")'));
  await read(openInterview);
  await until('document.querySelector(".workbench-home [aria-label=消息输入]")?.value==="本周客户访谈"');
  assert.equal(await read('history.state.conversationId'),solo);
  await click('市场研究');await until('!!document.querySelector(".project-page .project-thread")');
  assert.equal(await read('!!document.querySelector("[aria-label=项目应用]")'),false);
  await snapshot('project-chats');
  const empty=await rpc('project.save',{name:'访谈记录'});
  window.webContents.send('cowork:events',[{event:'settings_changed'}]);
  await click('访谈记录');
  await until('document.querySelector(".welcome .project-page-title h2")?.textContent==="访谈记录"');
  assert.equal((await rpc('conversation.get',{conversation_id:await read('history.state.conversationId')})).meta.workspace_dir,empty.path);
  await snapshot('project-empty');

  // Stage an unregistered snapshot as left behind by the old recovery command.
  const {PluginHost}=require('../electron/plugins.cjs');
  const host=new PluginHost(process.env.COWORK_APP_DATA_DIR,path.resolve(__dirname,'../plugins/writing'));
  await fs.writeFile(path.join(source,'manifest.json'),JSON.stringify({...manifest,name:'找回旧工作台'}));
  const orphan=await host.preview(source);
  await host.stage(orphan.token);
  await libraryPage();await click('从本机找回');
  await until('document.querySelector(".app-recovery-list")?.textContent.includes("找回旧工作台")');
  assert.equal((await library()).apps.length,3);
  await read('[...document.querySelectorAll(".app-recovery-list .app-revision-row")].find(row=>row.textContent.includes("找回旧工作台")).querySelector("button").click()');
  await click('找回到我的应用');
  await until('document.querySelectorAll(".saved-app-card").length===4');
  assert.equal((await library()).apps.find(app=>app.name==="找回旧工作台").versions[0].hash,orphan.hash);
  console.log('WORKBENCH_APPS_OK');
}
async function run(){
  await until('Boolean(document.querySelector("[aria-label=消息输入]"))');
  if ((await rpc('app.bootstrap')).new_installation) {
    await until('!!document.querySelector(".setup-later")');
    await read('document.querySelector(".setup-later").click()');
    await until('!document.querySelector(".model-setup")');
  }
  await input('保留原对话输入');
  await read('document.querySelector("[aria-label=添加上下文]").click()');await click('模式');
  await until('document.querySelector(".composer-submenu")?.textContent.includes("创造模式") || [...document.querySelectorAll(".picker-row")].some(el=>el.textContent.includes("创造模式"))');
  await snapshot('creation-mode-menu');
  await read('[...document.querySelectorAll(".picker-row")].find(el=>el.textContent.includes("创造模式")).click()');
  await until('Boolean(document.querySelector(".creation-workbench"))');
  await until('Boolean(document.querySelector("[aria-label=消息输入]"))');
  const conversations=await rpc('conversation.list');
  const design=conversations.find(item=>item.meta.creation_session),cid=design.id,source=design.meta.creation_source_id;
  assert.equal(await read(`JSON.parse(localStorage.getItem('cowork-pending-draft:'+${JSON.stringify(source)})).value.text`),'保留原对话输入');
  const workspace=design.meta.workspace_dir;
  assert.ok((await fs.stat(path.join(workspace,'reference/sdk/client.d.ts'))).isFile());
  await delay(450);
  const before=previewReads;
  let draft='';
  for(const char of '我的对话，改不了看板的数据'){draft+=char;await input(draft);await delay(24);}
  await delay(400);
  assert.equal(previewReads-before,0,'typing must not trigger preview reads');
  await input('');
  await tab('预览');
  failRead=true;
  window.webContents.send('cowork:events',[{event:'appearance_changed'}]);
  await until('document.querySelector(".creation-error")?.textContent.includes("操作较多")');
  window.webContents.send('cowork:events',[{event:'appearance_changed'}]);
  await until('!document.querySelector(".creation-error")');
  // The sample sidebar must never expose the live account's instant theme switches.
  await read('document.querySelector(".creation-sample-sidebar .identity-trigger").click()');
  await until('!!document.querySelector(".creation-sample-sidebar .account-menu")');
  assert.equal(await read('document.querySelector(".creation-sample-sidebar .account-menu").textContent.includes("外观与阅读")'),false);
  await read('document.querySelector(".creation-sample-sidebar .identity-trigger").click()');
  await click('选择界面区域');
  await read('(()=>{const el=document.querySelector("[data-creation-region=侧栏导航]");el.focus();el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));})()');
  await until('document.querySelector("[aria-label=修改范围]").value==="侧栏导航"');
  await field('[aria-label=修改范围]','主题');
  await until('document.querySelector("[aria-label=修改范围]").value==="主题"');
  await snapshot('creation-workbench');
  await input('保留设计输入');
  await click('退出创造');await until('!document.querySelector(".creation-workbench")');
  await read('document.querySelector(".sidebar-utilities > button").click()');
  await until('!!document.querySelector(".account-menu button[data-route=settings]")');
  await read('document.querySelector(".account-menu button[data-route=settings]").click()');
  await click('进入创造模式');
  await until('!!document.querySelector(".creation-management .theme-tile")');
  await snapshot('creation-themes');
  await tab('预览');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留设计输入');
  await click('退出创造');await until('!document.querySelector(".creation-workbench")');
  await until('Boolean(document.querySelector("[aria-label=消息输入]"))');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留原对话输入');
  await read('document.querySelector("[aria-label=添加上下文]").click()');await click('模式');
  await read('[...document.querySelectorAll(".picker-row")].find(el=>el.textContent.includes("创造模式")).click()');
  await until('Boolean(document.querySelector(".creation-workbench"))');
  await until('Boolean(document.querySelector("[aria-label=消息输入]"))');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留设计输入');
  assert.equal(await read('document.querySelector("[aria-label=修改范围]").value'),'主题');
  await tab('想法');await click('添加要求');
  await field('.creation-notebook textarea','让我快速查看用量');
  await field('[aria-label="要求 1"]','用量统计放在顶部');
  await field('.creation-choice select','confirmed');
  await click('保存笔记版本');
  await until('document.querySelector(".creation-notebook")?.textContent.includes("已保存")');
  await snapshot('creation-ideas');
  await field('.creation-choice select','dropped');
  await click('添加做法');
  await field('[aria-label="做法 1"]','旧版中不应包含这项');
  await click('退出创造');await until('!document.querySelector(".creation-workbench")');
  await click('创造模式');await until('!!document.querySelector(".creation-workbench")');
  await tab('版本');await read('document.querySelector(".creation-version summary").click()');
  await click('恢复第 1 版笔记');await click('恢复笔记');
  await until('document.querySelector(".creation-notebook")?.textContent.includes("已恢复设计笔记")');
  await tab('想法');
  assert.equal(await read('document.querySelector(".creation-choice select").value'),'confirmed');
  assert.equal(await read('document.querySelectorAll("[aria-label^=做法]").length'),0);
  await click('添加做法');await field('[aria-label="做法 1"]','按周汇总');
  await click('添加做法');await field('[aria-label="做法 2"]','突出当天用量');
  await click('填入对话');await click('追加请求');
  await until('document.querySelector("[aria-label=消息输入]").value.includes("突出当天用量")');
  const combined=await read('document.querySelector("[aria-label=消息输入]").value');
  assert.ok(combined.startsWith('保留设计输入')&&combined.includes('按周汇总')&&combined.includes('用量统计放在顶部'));
  await input('保留设计输入');
  await tab('预览');
  // Publish an actual scoped candidate through the same repository used by tools.
  const {execFileSync}=require('node:child_process');
  execFileSync(path.resolve(__dirname,'../../.venv/Scripts/python.exe'),['-X','utf8','-B','-c',
    'import sys; from core.theme_service import ThemeRepository; from core.theme_tokens import default_design_tokens; ThemeRepository(sys.argv[1],preview_session=sys.argv[2]).write_preview(name="柔和阅读",overrides={"tokens":{"primary":"#2255aa"}},default_tokens=default_design_tokens(),session_id=sys.argv[2])',process.env.COWORK_APP_DATA_DIR,cid],{cwd:path.resolve(__dirname,'../..'),windowsHide:true});
  const originalTheme=(await rpc('themes.list')).active;
  await rpc('themes.appearance',{value:{mode:'light',reading:{}}});
  await until('document.querySelector(".creation-candidate input")?.value==="柔和阅读"');
  assert.equal((await rpc('themes.list')).active,originalTheme);
  assert.equal((await rpc('themes.preview')).preview,null);
  await snapshot('creation-theme-candidate');
  await click('应用');await until('!document.querySelector(".creation-candidate")');
  assert.notEqual((await rpc('themes.list')).active,originalTheme);
  // Renderer reload restores the same independently persisted draft and scope.
  await until('window.cowork.call("view.get",{conversation_id:'+JSON.stringify(cid)+'}).then(value=>value.creationScope==="主题")');
  const reloaded=new Promise(resolve=>window.webContents.once('did-finish-load',resolve));
  window.webContents.send('cowork:events',[{event:'reload_requested'}]);await reloaded;
  await until('Boolean(document.querySelector(".creation-workbench [aria-label=消息输入]"))');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留设计输入');
  await until('document.querySelector("[aria-label=修改范围]")?.value==="主题"');
  await tab('预览');
  await tryToolbar(cid,workspace);
  await fs.cp(path.resolve(__dirname,'../examples/workbench'),path.join(workspace,'interface'),{recursive:true});
  const manifestPath=path.join(workspace,'interface/manifest.json'),manifest=await fs.readFile(manifestPath,'utf8');
  await fs.writeFile(manifestPath,JSON.stringify({...JSON.parse(manifest),id:'INVALID'}));
  // Refresh through the ordinary appearance event, with a newly generated candidate on disk.
  await rpc('themes.appearance',{value:{mode:'light',reading:{}}});
  await click('试跑已有候选');await until('document.querySelector(".creation-error")?.textContent.includes("插件标识")');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留设计输入');
  await fs.writeFile(manifestPath,manifest);
  await click('重新试跑');await until('Boolean(document.querySelector(".creation-preview-content iframe"))');
  await until('!document.querySelector(".creation-preview-content .editor-loading")');
  await snapshot('creation-candidate');
  assert.equal(await read('document.querySelector(".creation-header").innerText.includes("继续调整")'),false);
  await read('document.querySelector(".creation-tabs [title=更多工具]").click()');
  await until('document.activeElement===document.querySelector(".creation-tabs [role=menuitem]")');
  await read('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await until('document.activeElement===document.querySelector(".creation-tabs [title=更多工具]")');
  // Pick a sandboxed button without triggering the action or sending a message.
  await input('');
  await click('选择界面区域');
  const frame=window.webContents.mainFrame.frames.find(item=>item.url.includes('design-pick'));
  assert.ok(frame);
  await delay(80);
  await frame.executeJavaScript('document.getElementById("new").click()');
  await until('document.querySelector(".creation-assistant [aria-label=消息输入]").value.includes("新对话")');
  await input('保留设计输入');
  assert.equal(await read('!!document.querySelector(".creation-candidate button.primary")'),true);
  await click('对照当前界面');
  assert.equal(await read('!!document.querySelector(".creation-candidate button.primary")'),false);
  await click('回到修改稿');
  await click('更多工具');await click('保存为应用');
  await until('document.querySelector(".creation-tools-footer")?.textContent.includes("已保存")');
  const workbench=(await rpc('plugins.inventory')).apps[0];
  assert.equal(workbench.versions[0].source,'example.focus');
  assert.equal(workbench.designId,cid);
  slowDesign=source;
  await click('退出创造');await until('!document.querySelector(".creation-workbench")');
  assert.equal(await read('Boolean(document.querySelector(".app-bar [aria-label=继续设计]"))'),false,'creation entry must wait for the source view revision');
  await until('document.querySelector("[aria-label=消息输入]")?.value==="保留原对话输入"');
  slowDesign='';
  assert.equal(await read('!!document.querySelector(".sidebar-apps")'),false);
  await libraryPage();await pinCard('专注工作台');
  await click('专注工作台');
  await until('Boolean(document.querySelector(".app-bar [aria-label=继续设计]"))');
  await until('!!document.querySelector(".plugin-surface[data-ready=true] iframe")');
  const opened=(await rpc('plugins.inventory')).apps[0];
  assert.ok(opened.chatId && opened.chatId!==source && opened.chatId!==cid);
  await snapshot('workbench-app');
  await click('Cowork');
  await until('document.querySelector("[aria-label=消息输入]")?.value==="保留原对话输入"');
  await snapshot('workbench-sidebar');
  await read('document.querySelector(".identity-trigger").click()');
  await until('document.querySelector(".account-menu [aria-haspopup=menu]")?.textContent.includes("柔和阅读")');
  await read('document.querySelector(".account-menu [aria-haspopup=menu]").click()');
  await until('document.querySelector(".quick-custom-themes [aria-checked=true]")?.textContent.includes("柔和阅读")');
  await read('document.querySelector(".identity-trigger").click()');
  await click('专注工作台');await until('!!document.querySelector(".app-bar [aria-label=继续设计]")');
  assert.equal((await rpc('plugins.inventory')).apps[0].chatId,opened.chatId);
  slowDesign=cid;
  await read('document.querySelector(".app-bar [aria-label=继续设计]").click()');await delay(100);
  assert.equal(await read('Boolean(document.querySelector(".creation-workbench"))'),false,'design actions must wait for session restoration');
  await until('Boolean(document.querySelector(".creation-workbench"))');slowDesign='';
  await click('更多工具');await click('恢复界面');await until('Boolean(document.querySelector(".modal"))');
  await read('[...document.querySelectorAll(".modal button")].find(el=>el.textContent.trim()==="恢复界面").click()');
  await until('document.querySelector(".creation-tools-footer")?.textContent.includes("界面已恢复")');
  assert.equal((await rpc('plugins.inventory')).apps[0].id,workbench.id,'recovery must retain saved apps');
  assert.equal((await rpc('themes.list')).active,originalTheme);
  await read('document.querySelector(".creation-assistant [aria-label=添加上下文]").click()');await click('模式');
  await click('管理模式插件');
  const grillingCard='[...document.querySelectorAll(".plugin-manager .plugin-card")].find(el=>el.textContent.includes("拷问模式"))';
  await until(grillingCard+'?.querySelector("button:enabled")?.textContent==="停用"');
  await snapshot('creation-plugins');
  await read(grillingCard+'.querySelector("button:enabled").click()');
  await until(grillingCard+'?.textContent.includes("已停用")');
  assert.equal((await rpc('modes.list')).find(item=>item.mode==='grilling').enabled,false);
  await click('返回聊天');await until('!!document.querySelector(".creation-workbench")');
  await tab('预览');
  await rpc('themes.appearance',{value:{mode:'dark',reading:{}}});
  window.setMinimumSize(0,0);window.setSize(900,760);window.webContents.setZoomFactor(1.25);
  await until('document.documentElement.dataset.theme==="dark"');
  assert.ok(await read('document.querySelector(".creation-workbench").scrollWidth<=innerWidth+1'));
  await snapshot('creation-narrow-dark');
  window.setSize(1400,930);window.webContents.setZoomFactor(1);
  await click('更多工具');await click('重新开始');await click('开始新方案');
  await until('document.querySelector(".creation-choice select")?.value==="confirmed" && document.querySelector(".creation-notebook textarea")?.value===""');
  assert.equal(await read('document.querySelector(".creation-notebook textarea").value'),'');
  const newSession=(await rpc('conversation.list')).find(row=>row.meta.creation_previous_id===cid);
  assert.notEqual(newSession.meta.workspace_dir,workspace);
  assert.equal((await rpc('conversation.get',{conversation_id:newSession.id})).messages.length,0);
  await tab('验证');
  assert.equal(await read('document.querySelector(".creation-case textarea").value'),'查看本次用量');
  assert.match(await read('document.querySelector(".creation-results").textContent'),/待检查/);
  await click('更多工具');await click('表格看板');await click('调整当前看板');
  await until('document.querySelectorAll(".board-table tbody tr").length===2');
  assert.equal(await read('document.querySelector(".creation-notebook textarea").value'),'每天快速找到需要跟进的客户');
  window.setSize(1400,1040);await until('innerHeight>960');
  await snapshot('creation-board');
  await click('加入想法');
  await until('document.querySelectorAll(".creation-choice textarea[aria-label^=做法]").length===2');
  await click('继续编辑看板');await click('加入想法');
  assert.equal(await read('document.querySelectorAll(".creation-choice textarea[aria-label^=做法]").length'),2);
  window.setSize(1400,930);
  await tab('版本');await click('找回上一份设计');
  await until('document.querySelector(".creation-notebook textarea")?.value==="让我快速查看用量"');
  await click('退出创造');await until('!document.querySelector(".creation-workbench")');
  await until('Boolean(document.querySelector("[aria-label=消息输入]"))');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留原对话输入');
  await until('document.querySelectorAll(".project-board .board-table tbody tr").length===2');
  assert.ok(await read('document.querySelector(".project-board").innerText.includes("星辰")'));
  await snapshot('home-board');
  await checkModelRouting(source);
  await checkApplications(workbench);
  assert.equal(errors.filter(error=>/workbench_render_failed|Uncaught|Maximum update/.test(error)).length,0,errors.join('\n'));
  clearTimeout(deadline);console.log('CREATION_MODE_OK', {platform:process.platform, displayScale:electron.screen.getPrimaryDisplay().scaleFactor, testedZoom:1.25});await rpc('app.quit');
}
require('../electron/main.cjs');

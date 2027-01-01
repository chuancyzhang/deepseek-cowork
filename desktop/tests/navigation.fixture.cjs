const electron=require('electron'),Module=require('node:module');
const {app,Menu,screen}=electron,fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const originalLoad=Module._load;
const {EventEmitter}=require('node:events');
const taskBanners=[];
class TestNotification extends EventEmitter {
  static isSupported(){return true;}
  constructor(options){super();this.options=options;}
  show(){taskBanners.push(this);}
  close(){this.closed=true;this.emit('close',{reason:'applicationHidden'});}
}
let selectedFolder, copiedHistory='';
const dialog=Object.create(electron.dialog);
dialog.showOpenDialog=(...args)=>selectedFolder
  ? Promise.resolve({canceled:false,filePaths:[selectedFolder].flat()}) : electron.dialog.showOpenDialog(...args);
const openedFolders=[], openedBrowserUrls=[];
const shell=Object.create(electron.shell);
shell.openPath=async target=>{openedFolders.push(target);return '';};
shell.openExternal=async url=>{openedBrowserUrls.push(url);};
app.getVersion=()=>require('../package.json').version;
class HiddenWindow extends electron.BrowserWindow {
  constructor(options){super({...options,show:false,webPreferences:{...options.webPreferences,offscreen:!process.env.COWORK_NAVIGATION_NATIVE,backgroundThrottling:false}});}
  show(){if(process.env.COWORK_NAVIGATION_NATIVE)super.showInactive();} showInactive(){this.show();}
}
Module._load=function(name,...rest){return name==='electron'?{...electron,dialog,shell,BrowserWindow:HiddenWindow,
  ...(process.env.COWORK_TEST_LONG_HISTORY?{clipboard:{writeText:text=>{copiedHistory=text;}}}:{}),
  ...(process.env.COWORK_TEST_TASK_NOTICES ? {Notification:TestNotification} : {})}:originalLoad.call(this,name,...rest);};
app.commandLine.appendSwitch('disable-gpu');
const {Backend}=require('../electron/backend.cjs'),originalCall=Backend.prototype.call;
let window,backend,slowSearch,fastSearch,searchFailure=false,taskReadRelease,taskReadFailure,stopFailure=false,browserHost;
let preparingSearch=false, retryRequested=false;
let enterpriseSignedIn=false, enterpriseCredential=false, deferEnterpriseCatalog=false, staleEnterpriseCatalog;
let enterpriseLoginStatus=null, enterpriseLoginJob=null, methodSpace=null;
const setup=process.env.COWORK_TEST_SETUP;
let setupSends=0;
if(setup==='enterprise')enterpriseLoginStatus={connection_source:'package',connection:{platform_name:'星河科技',platform_url:'https://enterprise.example.test'}};
const businessCapabilities=[
  {id:'analysis',kind:'skill',policy:'optional',enabled:false,name:'经营数据分析规范',description:'按销售、成本与利润三项指标完成经营分析。',version:2,selection_key:'enterprise.demo.analysis'},
  {id:'sales',kind:'mcp',policy:'required',enabled:true,name:'经营数据服务',description:'读取销售、成本和费用明细。',version:1,selection_key:'mcp-server-enterprise_demo_sales',requires_credential:true,endpoint_host:'data.example.test'},
  {id:'analyst',kind:'expert',name:'经营分析专家',description:'整理核心指标，编写经营分析报告。',version:3,selection_key:'enterprise.demo.analyst'},
];
let historyRows,displayReads=0,submitHistory,holdLatest;
let settingsProbe;
let modelSyncProbe;
const preparedTerms=[];
const errors=[],runs=new Map(),stops=[],snapshots=new Map();
const {BrowserHost}=require('../electron/browser.cjs'),originalShow=BrowserHost.prototype.show;
BrowserHost.prototype.show=function(params){browserHost=this;return originalShow.call(this,params);};
Backend.prototype.call=async function(method,p={}){
  backend=this;
  if(setup && method==='conversation.send'){setupSends++;throw Error('配置完成前不应发出消息');}
  if(setup && method==='models.quickstart'){
    assert.equal(setup,'personal');
    if(p.api_key!=='sample-key')throw Error('验证失败，请核对 API Key。');
    await originalCall.call(this,'settings.save_model',{name:'测试服务',api_key:'local-only',model_name:'demo',base_url:'http://127.0.0.1:1/v1'});
    return {saved:true};
  }
  if(modelSyncProbe && method==='enterprise.sync_models')return modelSyncProbe.sync(p.generation);
  if(method==='conversation.get' && p.display_window)displayReads++;
  if(method==='home.propose' && p.request==='改成单列，其他不动') {
    return {layout:{...p.layout,layout:'list'},reason:'改为单列，保留原先的顺序。'};
  }
  if(historyRows && method==='favorites.history')return historyRows.filter(r=>(!p.task_id || r.favorite_id===p.task_id) && (p.result_filter!=='issue'||r.issue));
  if(method==='conversation.send' && submitHistory)return submitHistory(p);
  if (settingsProbe) await settingsProbe(method,p);
  if(process.env.COWORK_TEST_SETTINGS && method==='themes.appearance' && p.patch?.reading?.font_scale===1.5)
    throw Error('测试：字号写入失败');
  if(method==='enterprise.status' && enterpriseLoginStatus!==null) return enterpriseLoginStatus;
  if(methodSpace&&method.startsWith('team.')){
    const {space,share}=methodSpace;
    if(method==='team.list')return {items:p.inbox?[]:[space]};
    assert.equal(p.space_id,space.id);
    if(method==='team.detail')return space;
    if(method==='team.collection'){
      if(p.collection!=='shares')return {items:[]};
      const {content_type,offset,limit}=p.filters;
      assert.equal(limit,50);
      if(['skill','mcp'].includes(content_type))return {content_type,items:[]};
      if(content_type==='result')return {content_type,items:[{id:'regular',title:'【做法】会议记录'}]};
      assert.equal(content_type,'method');
      assert.equal(p.filters.state,'active');
      if(methodSpace.paging){
        methodSpace.pages.push(offset);
        return {content_type,items:offset?[{...share,id:'second',title:'第二页的做法'}]:[share],has_more:!offset};
      }
      return {content_type,items:share?[share]:[],has_more:false};
    }
    if(method==='team.object'&&p.id===share?.id)return share;
    if(method==='team.upload'){
      assert.ok(p.operation_id);
      methodSpace.package=await fs.readFile(p.path);
      return 'uploaded';
    }
    if(method==='team.download'){
      assert.equal(p.revision_id,'package-1');
      await fs.writeFile(p.path,methodSpace.package,{flag:'wx'});
      return {ok:true};
    }
    if(method==='team.execute'&&p.action==='share.publish'){
      assert.ok(p.operation_id);
      const {title,body,source_state}=p.payload;
      assert.equal(p.payload.content_type,'method');
      const app=JSON.parse(body).kind==='app';
      if(app)assert.deepEqual(p.payload.uploads,['uploaded']);
      assert.equal(title,app?'专注工作台':'团队周报');
      assert.equal(source_state,'manual');
      const next=(share?.revision||0)+1;
      if(share){assert.equal(p.payload.id,share.id);assert.equal(p.payload.revision,share.revision);}
      const id=app?'demo-app':'demo-share';
      methodSpace.share={id,title,author_name:'测试成员',state:'active',latest:next,revision:next,
        snapshots:[{number:next,body,assets:app?[{revision_id:'package-1'}]:[]},...share?.snapshots||[]]};
      return {id,revision:next};
    }
    throw Error('Unexpected test action '+method);
  }
  if(method==='team.list' && enterpriseLoginStatus!==null) return {items:[]};
  if(method==='enterprise.logout' && enterpriseLoginStatus!==null){enterpriseLoginStatus={connection_source:enterpriseLoginStatus.connection_source,connection:enterpriseLoginStatus.connection};return enterpriseLoginStatus;}
  if(method==='enterprise.bind' && enterpriseLoginStatus!==null) {
    if(p.use_package){
      assert.equal(p.confirm_switch,true);
      enterpriseLoginStatus={connection:enterpriseLoginStatus.connection};
      return enterpriseLoginStatus;
    }
    assert.equal(p.connection.platform_url,'https://personal.example.test');
    enterpriseLoginStatus={connection:p.connection};return enterpriseLoginStatus;
  }
  if(method==='enterprise.login' && enterpriseLoginStatus!==null) {
    assert.equal(p.provider,undefined);
    assert.equal(p.username,undefined);
    assert.equal(p.password,undefined);
    enterpriseLoginJob={id:'package-login',status:'running',message:'请在浏览器完成登录',url:enterpriseLoginStatus.connection.platform_url+'/auth/start/fixture'};
    return {job_id:enterpriseLoginJob.id};
  }
  if(method==='jobs.get' && p.id===enterpriseLoginJob?.id) return enterpriseLoginJob;
  if(method==='enterprise.capabilities') {
    const catalog={status:enterpriseSignedIn?'ready':'signed_out',platform_name:'示例企业',items:enterpriseSignedIn?businessCapabilities.map(item=>({...item,
      available:!item.requires_credential||enterpriseCredential,credential_configured:enterpriseCredential})):[]};
    if(deferEnterpriseCatalog){deferEnterpriseCatalog=false;return new Promise(resolve=>{staleEnterpriseCatalog=()=>resolve(catalog);});}
    return catalog;
  }
  if(method==='enterprise.capabilityEnable') {
    const item=businessCapabilities.find(item=>item.selection_key===p.selection_key);
    assert.equal(item.policy,'optional');
    item.enabled=p.enabled;
    window.webContents.send('cowork:events',[{event:'enterprise_changed'}]);
    return {saved:true};
  }
  if(method==='enterprise.capabilityCredential') {
    assert.equal(p.selection_key,'mcp-server-enterprise_demo_sales');
    assert.ok(p.value === 'test-credential' || p.value === '');
    enterpriseCredential=Boolean(p.value);return {saved:true};
  }
  if(method==='conversation.search'){
    if(p.defer_index&&preparingSearch){preparedTerms.push(p.query);return {status:'preparing'};}
    if(p.query==='旧查询')return new Promise(resolve=>slowSearch=resolve);
    if(p.query==='新查询')return new Promise(resolve=>fastSearch=resolve);
    if(p.query==='失败'&&searchFailure)throw Error('测试搜索连接失败');
    if(p.query==='失败')retryRequested=p.retry_index;
    if(p.query==='多结果')return Array.from({length:65},(_,index)=>({id:'search-'+index,title:'匹配聊天 '+index,meta:{}}));
  }
  if(method==='conversation.stop'&&runs.has(p.conversation_id)){
    if(stopFailure)throw Error('测试停止失败，任务仍在运行');
    stops.push(p);const run=runs.get(p.conversation_id);assert.equal(p.run_id,run.id);
    const finished={...run,status:'completed',updated_at:Date.now()/1000};runs.set(p.conversation_id,finished);
    window.webContents.send('cowork:events',[{event:'run_finished',conversation_id:p.conversation_id,run:finished}]);
    return {stopped:true,released:true};
  }
  const value=await originalCall.call(this,method,p);
  if(modelSyncProbe && method==='settings.get')return {...value,models:modelSyncProbe.models,selected_model_id:'enterprise:company:test'};
  if(method==='conversation.get'){
    if(taskReadFailure===p.conversation_id && p.display_window && !p.activate)throw Error('测试任务读取失败');
    if(holdLatest===true && p.display_window && p.activate===false && !p.around) {
      await new Promise(resolve=>{holdLatest=resolve;});
    }
    if(process.env.COWORK_TEST_LONG_HISTORY && p.before && value.messages.some(m=>m.id==='a2923')) {
      value.media_tasks=[{id:'older-video',conversation_id:p.conversation_id,capability:'video_generate',status:'completed',
        run_id:'turn-2923',tool_call_id:'older-create',files:[],created_at:1,updated_at:1}];
    }
    const result={...value,...snapshots.get(p.conversation_id),...(runs.has(p.conversation_id)?{run:runs.get(p.conversation_id)}:{})};
    if(taskReadRelease===p.conversation_id)return new Promise(resolve=>taskReadRelease=()=>resolve(result));
    return result;
  }
  return value;
};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const deadline=setTimeout(()=>{console.error('NAVIGATION_TIMEOUT',errors);app.exit(1);},80000);
const read=code=>window.webContents.executeJavaScript(code).catch(reason=>{throw Error(reason.message+' · '+code.slice(0,240));});
const until=async code=>{const start=Date.now();while(Date.now()-start<12000){if(await read(code))return;await delay(35);}throw Error('Timed out '+code+' '+await read('document.body.innerText'));};
const wait=async predicate=>{for(let i=0;i<350;i++){if(predicate())return;await delay(30);}throw Error('Fixture event timeout');};
const rpc=(method,params={})=>read(`window.cowork.call(${JSON.stringify(method)},${JSON.stringify(params)})`);
const command=id=>Menu.getApplicationMenu().getMenuItemById(id).click();
const fill=(selector,value)=>read(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});el.focus();Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
async function snap(name, selector, padding=24) {
  const output=process.env.COWORK_NAVIGATION_SCREENSHOTS;
  if(!output)return;
  const rect=selector ? await read(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:Math.floor(r.left)-${padding},y:Math.floor(r.top)-${padding},width:Math.ceil(r.width)+${2*padding},height:Math.ceil(r.height)+${2*padding}};})()`) : undefined;
  await fs.mkdir(output,{recursive:true});
  window.webContents.invalidate();
  await delay(120);
  const image=rect ? await window.webContents.capturePage(rect) : await window.webContents.capturePage();
  await fs.writeFile(path.join(output,name+'.png'),image.toPNG());
}
const clickText=(selector,text)=>read('Array.from(document.querySelectorAll('+JSON.stringify(selector)+')).find(button=>button.textContent.trim()==='+JSON.stringify(text)+').click()');
const openRow=(label)=>read('document.querySelector('+JSON.stringify('[data-sidebar-more][title="'+label+'"]')+').click()');
async function dragSidebar(selector, label) {
  const point = (query,text) => read('(()=>{const e=[...document.querySelectorAll('+JSON.stringify(query)+')].find(element=>element.textContent.trim()==='+JSON.stringify(text)+');e.scrollIntoView({block:"nearest"});const r=e.getBoundingClientRect();return {x:Math.floor(r.left+r.width/2),y:Math.floor(r.top+r.height/2)};})()');
  const source=await point(selector,label), target=await point('[data-sidebar-group] > button > span','产品研发');
  const debuggerClient=window.webContents.debugger;
  debuggerClient.attach('1.3');
  const input=(type,point,button,buttons)=>debuggerClient.sendCommand('Input.dispatchMouseEvent',{type,...point,button,buttons,clickCount:1});
  try {
    await input('mouseMoved',source,'none',0);
    await input('mousePressed',source,'left',1);
    await input('mouseMoved',{x:source.x+9,y:source.y},'none',1);
    await until('!!document.querySelector(".sidebar-drag-preview")');
    await input('mouseMoved',target,'none',1);
    await until('!!document.querySelector("[data-drop-target]")');
    await input('mouseReleased',target,'left',0);
    await until('!document.querySelector(".sidebar-drag-preview")');
  } finally {debuggerClient.detach();}
}
async function checkSidebarWidth() {
  const rail='.sidebar-resizer';
  const center=await read(`(()=>{
    const rect=document.querySelector(${JSON.stringify(rail)}).getBoundingClientRect();
    return {x:Math.floor(rect.left+rect.width/2),y:Math.floor(rect.top+rect.height/2)};
  })()`);
  const client=window.webContents.debugger;
  client.attach('1.3');
  try {
    await client.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',...center,button:'none',buttons:0});
    await client.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',...center,button:'left',buttons:1,clickCount:1});
    const moved={x:center.x+38,y:center.y};
    await client.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',...moved,button:'none',buttons:1});
    await until('document.querySelector(".sidebar")?.offsetWidth===278');
    await client.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',...moved,button:'left',buttons:0,clickCount:1});
  } finally {client.detach();}
  await until('localStorage.getItem("sidebar:width")==="278"');
  await snap('sidebar-resized');
  command('sidebar');await until('!document.querySelector(".sidebar")');
  command('sidebar');await until('document.querySelector(".sidebar")?.offsetWidth===278');
  const key=name=>read(`document.querySelector("${rail}").dispatchEvent(new KeyboardEvent("keydown",{key:${JSON.stringify(name)},bubbles:true}));`);
  await key('ArrowLeft');await until('document.querySelector(".sidebar")?.offsetWidth===270');
  await key('Home');await until('document.querySelector(".sidebar")?.offsetWidth===240');
}
async function checkHomeModeMenu(name) {
  const trigger='.workbench-home button[aria-label=添加上下文]';
  const top=await read('document.querySelector(".composer").getBoundingClientRect().top');
  await read(`document.querySelector("${trigger}").click()`);
  await until('!!document.querySelector(".add-menu .composer-menu-nav")');
  const reachable=await read(`(()=>{
    const area=document.querySelector(".workbench-home").getBoundingClientRect();
    const menu=document.querySelector(".add-menu"), box=menu.getBoundingClientRect();
    const mode=[...menu.querySelectorAll("nav button")].find(button=>button.textContent==="模式");
    const row=mode.getBoundingClientRect(), hit=document.elementFromPoint(row.x+row.width/2,row.y+row.height/2);
    if(box.top<area.top||box.bottom>area.bottom||box.left<area.left||box.right>area.right||!mode.contains(hit))return false;
    hit.click();
    return true;
  })()`);
  assert.ok(reachable,'首页添加菜单必须完整可见且能点击模式');
  await until('document.querySelector(".add-menu .submenu-heading")?.textContent==="模式"');
  await snap(name);
  assert.ok(await read(`(()=>{
    const item=[...document.querySelectorAll(".add-menu .picker-row")].find(button=>button.textContent==="管理模式插件");
    const list=item.parentElement;
    if(list.scrollHeight>list.clientHeight && !["auto","scroll"].includes(getComputedStyle(list).overflowY))return false;
    list.scrollTop=list.scrollHeight;
    const row=item.getBoundingClientRect();
    return item.contains(document.elementFromPoint(row.x+row.width/2,row.y+row.height/2));
  })()`),'短窗口中也能滚动到模式列表末项');
  if(await read('!document.querySelector(".add-menu nav").offsetWidth')) {
    assert.ok(await read(`(()=>{
      const back=document.querySelector(".add-menu .submenu-back"), row=back.getBoundingClientRect();
      const hit=document.elementFromPoint(row.x+row.width/2,row.y+row.height/2);
      if(!back.contains(hit))return false;
      hit.click();
      return true;
    })()`),'窄窗口中能从模式列表返回分类');
    await until('!!document.querySelector(".add-menu nav").offsetWidth');
  }
  assert.equal(await read('document.querySelector(".composer").getBoundingClientRect().top'),top);
  await read(`document.querySelector("${trigger}").click()`);
  await until('!document.querySelector(".add-menu")');
}
async function checkModelPicker(name, short=false) {
  const composerTop=await read('document.querySelector(".composer").getBoundingClientRect().top');
  await read('document.querySelector(".model-trigger").click()');
  await until('document.activeElement===document.querySelector(".model-menu input")');
  const layout=await read(`(()=>{
    const area=document.querySelector(".conversation").getBoundingClientRect();
    const menu=document.querySelector(".model-menu"), box=menu.getBoundingClientRect();
    const search=menu.querySelector("input"), field=search.getBoundingClientRect();
    const footer=menu.querySelector(".single-menu > button").getBoundingClientRect();
    const list=menu.querySelector(".picker-list");
    return {inside:box.top>=area.top&&box.bottom<=area.bottom&&box.left>=area.left&&box.right<=area.right,
      reachable:document.elementFromPoint(field.left+field.width/2,field.top+field.height/2)===search&&footer.bottom<=box.bottom,
      scrolls:list.scrollHeight>list.clientHeight, top:document.querySelector(".composer").getBoundingClientRect().top};
  })()`);
  assert.equal(layout.inside,true);
  assert.equal(layout.reachable,true);
  assert.equal(layout.top,composerTop);
  if(short)assert.equal(layout.scrolls,true);
  await snap(name);
  await read('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await until('!document.querySelector(".model-menu") && document.activeElement===document.querySelector(".model-trigger")');
}
async function checkProjectActions(original, occupied) {
  const oldChat=await rpc('conversation.create',{workspace_dir:original});
  await rpc('conversation.rename',{conversation_id:oldChat.id,title:'项目历史记录'});
  window.webContents.send('cowork:events',[{event:'conversation_changed',conversation_id:oldChat.id}]);
  await fill('[aria-label="消息输入"]','保留当前草稿');
  await openRow('客户资料 项目操作');
  await clickText('.sidebar-context-menu button','在资源管理器中打开');
  await wait(()=>openedFolders.includes(original));
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留当前草稿');

  await openRow('客户资料 项目操作');
  await clickText('.sidebar-context-menu button','编辑项目');
  await until('document.activeElement===document.querySelector(".project-dialog input")');
  assert.equal(await read('document.querySelector(".project-dialog input").value'),'客户资料');
  await snap('project-edit','.project-dialog');
  await fill('.project-dialog input','客户档案');
  selectedFolder=occupied;
  await clickText('.project-dialog button','更换…');
  await until('document.querySelector(".project-directory-row strong").textContent.endsWith("cross-platform-cowork")');
  await clickText('.project-dialog button','保存');
  await until('document.querySelector(".project-dialog [role=alert]")?.textContent.includes("已关联其他项目")');
  assert.equal(await read('document.querySelector(".project-dialog input").value'),'客户档案');
  await clickText('.project-dialog button','取消');
  await until('!!document.querySelector("[aria-label=\\"放弃项目修改？\\"][open]")');
  await clickText('dialog[aria-label="放弃项目修改？"] button','继续编辑');
  assert.equal(await read('document.querySelector(".project-dialog input").value'),'客户档案');
  const replacement=path.join(process.env.COWORK_APP_DATA_DIR,'客户档案');
  await fs.mkdir(replacement);
  selectedFolder=replacement;
  await clickText('.project-dialog button','更换…');
  await until('document.querySelector(".project-directory-row strong").textContent.endsWith("客户档案")');
  await clickText('.project-dialog button','保存');
  await until('!document.querySelector(".project-dialog") && document.querySelector("[aria-label=置顶]")?.textContent.includes("客户档案")');
  selectedFolder=undefined;
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留当前草稿');

  const row='.project-group:has([title="客户档案 项目操作"])';
  const expand=JSON.stringify(row+' .project-heading > button[aria-expanded]:not([data-sidebar-more])');
  const newChat=JSON.stringify(row+' .project-new-chat');
  await read('document.querySelector('+expand+'+"[aria-expanded=false]")?.click()');
  await until('document.querySelector('+JSON.stringify(row)+').textContent.includes("项目历史记录")');
  await read('document.querySelector('+expand+').click()');
  assert.equal(await read('document.querySelector('+expand+').getAttribute("aria-expanded")'),'false');
  await read('document.querySelector('+newChat+').focus()');
  assert.equal(await read('getComputedStyle(document.querySelector('+newChat+')).opacity'),'1');
  await read('(()=>{const button=document.querySelector('+newChat+');button.click();button.click();})()');
  await until('document.querySelector(".home-project-trigger")?.title==='+JSON.stringify(replacement)+' && document.activeElement===document.querySelector("[aria-label=消息输入]")');
  await until('document.querySelector('+expand+').getAttribute("aria-expanded")==="true"');
  assert.equal((await rpc('conversation.list')).filter(chat=>chat.meta.workspace_dir===replacement).length,1);
  assert.equal((await rpc('conversation.get',{conversation_id:oldChat.id})).meta.workspace_dir,original);
}
async function checkHomeLayout() {
  const open=async()=>{
    await clickText('.chat-header-tools button','定制首页');
    await until('!!document.querySelector(".home-dialog .home-controls")');
  };
  const apply=async()=>{
    await clickText('.home-dialog .home-footer button','应用首页');
    await until('!document.querySelector(".home-dialog")');
  };
  await fill('[aria-label="消息输入"]','首页变化不能清掉我在写的内容');
  await open();
  await clickText('.home-picks button','处理任务');
  await clickText('.home-picks button','靛蓝');
  await read('document.querySelector("[aria-label=上移常用入口]").click()');
  await fill('.home-controls input','今天，先看哪项工作？');
  await snap('home-editor');
  await fill('#home-instruction','改成单列，其他不动');
  await clickText('.home-command button','生成预览');
  await until('!!document.querySelector(".home-proposal .home-list")');
  assert.equal(await read('document.querySelector(".welcome .project-page-title h2").textContent'),'客户档案');
  await clickText('.home-reason button','撤销这次生成');
  assert.equal(await read('document.querySelector("#home-instruction").value'),'改成单列，其他不动');
  assert.ok(await read('!!document.querySelector(".home-proposal .home-cards")'));
  await fill('#home-instruction','');
  await clickText('.home-footer button','取消');
  await until('!!document.querySelector("[aria-label=如何处理首页草稿？]")');
  await clickText('.native-dialog .button-row button','保留草稿并离开');
  await until('!!document.querySelector(".home-resume")');
  assert.equal(await read('document.querySelector(".welcome h2").textContent'),'客户档案');
  await open();
  assert.equal(await read('document.querySelector(".home-controls input").value'),'今天，先看哪项工作？');
  await clickText('.home-preview-head button','对比原版');
  assert.equal(await read('document.querySelector(".home-footer .primary").disabled'),true);
  await clickText('.home-preview-head button','回到草稿');
  const size=window.getSize();
  window.setSize(900,700);window.webContents.setZoomFactor(1.25);
  await delay(150);
  assert.ok(await read('[...document.querySelectorAll(".home-dialog,.home-controls,.home-proposal")].every(el=>el.scrollWidth<=el.clientWidth+1)'));
  await snap('home-editor-narrow');
  window.webContents.setZoomFactor(1);window.setSize(...size);
  await apply();
  assert.deepEqual(await read('[...document.querySelectorAll(".welcome .tone-ocean .home-block")].map(el=>el.ariaLabel)'),['常用任务','常用入口','最近聊天']);
  assert.equal((await rpc('home.get',{scope:'personal'})).revision,-1);
  await snap('home-custom');
  await clickText('.home-entry button','导入做法');
  await until('!!document.querySelector(".home-transfer textarea")');
  await fill('.home-transfer textarea','不完整');
  await clickText('.home-transfer .home-footer button','核对并另存');
  await until('document.querySelector(".home-transfer [role=status]")?.textContent.includes("完整")');
  await clickText('.home-transfer .home-footer button','关闭');
  await until('!!document.querySelector("[aria-label=放弃这次编辑？]")');
  await clickText('.native-dialog .button-row button','继续编辑');
  assert.equal(await read('document.querySelector(".home-transfer textarea").value'),'不完整');
  await fill('.home-transfer textarea',JSON.stringify({kind:'cowork-task',version:1,name:'分析周报',prompt:'按客户汇总',requires_files:true}));
  await clickText('.home-transfer .home-footer button','核对并另存');
  await until('!!document.querySelector(".reusable-task select")');
  assert.equal(await read('document.querySelector(".reusable-task select").value'),'project');
  assert.equal(await read('document.querySelector(".reusable-task textarea").value'),'按客户汇总');
  await clickText('.reusable-task button','取消');
  await until('!document.querySelector(".reusable-task")');
  assert.equal((await rpc('favorites.list')).some(item=>item.name==='分析周报'),false);
  await open();
  await clickText('.home-preview-head button','版本');
  await clickText('.home-versions button','恢复最初的首页');
  await apply();
  assert.equal(await read('document.querySelector(".welcome h2").textContent'),'客户档案');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'首页变化不能清掉我在写的内容');
  await clickText('.home-shortcut-actions button','数据分析');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'首页变化不能清掉我在写的内容\n\n帮我分析这份数据，找出关键趋势。');
  await fill('[aria-label="消息输入"]','');
}
async function checkHomeProjectMenu() {
  await until('document.querySelector(".workbench-home .home-project-trigger")?.textContent==="客户档案"');
  assert.deepEqual(await read('[...document.querySelectorAll(".home-shortcut-actions button")].map(button=>button.textContent)'),
    ['金融分析','数据分析','浏览器自动化','创造模式']);
  assert.equal(await read('Boolean(document.querySelector(".workbench-home .recent-task, .workbench-home .welcome-eyebrow"))'),false);
  assert.equal(await read('(()=>{const home=document.querySelector(".workbench-home").getBoundingClientRect(),title=document.querySelector(".workbench-home .welcome").getBoundingClientRect(),footer=document.querySelector(".home-composer-footer").getBoundingClientRect();return title.top-home.top>40&&home.bottom-footer.bottom>title.top-home.top;})()'),true);
  await fill('[aria-label="消息输入"]','');
  await snap('home');
  await checkHomeModeMenu('home-modes');
  await checkHomeLayout();
  await checkModelPicker('model-picker');
  await read('document.querySelector(".home-project-trigger").click()');
  await until('document.activeElement===document.querySelector(".home-project-search input")');
  assert.equal(await read('document.querySelector(".home-project-list [aria-pressed=true]").textContent'),'客户档案');
  await snap('home-projects');
  await read('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await until('!document.querySelector(".home-project-menu")&&document.activeElement===document.querySelector(".home-project-trigger")');

  await fill('[aria-label="消息输入"]','切换项目后保留这条草稿');
  await read('(()=>{const data=new DataTransfer();data.items.add(new File(["示例资料"],"首页草稿.txt",{type:"text/plain"}));document.querySelector("[aria-label=消息输入]").dispatchEvent(new ClipboardEvent("paste",{bubbles:true,clipboardData:data}));})()');
  await until('document.querySelector(".composer-contexts")?.textContent.includes("首页草稿.txt")');
  await read('document.querySelector(".home-project-trigger").click()');
  await fill('.home-project-search input','cross-platform');
  await until('document.querySelectorAll(".home-project-list button").length===1');
  const enterProject = () => read('document.querySelector(".home-project-search input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))');
  const target = (await rpc('project.list')).find(item=>item.name==='cross-platform-cowork').path;
  assert.equal(path.dirname(target),path.join(process.env.COWORK_APP_DATA_DIR,'project_workspaces'));
  const parked = target + '-unavailable';
  await fs.rename(target,parked);
  try {
    await enterProject();
    await until('document.querySelector(".home-project-menu [role=alert]")?.textContent.includes("项目目录不可用")');
    assert.equal(await read('document.querySelector(".home-project-trigger").textContent'),'客户档案');
    assert.equal(await read('document.querySelector(".home-project-search input").value'),'cross-platform');
    assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'切换项目后保留这条草稿');
  } finally {await fs.rename(parked,target);}
  await enterProject();
  await until('document.querySelector(".home-project-trigger")?.textContent==="cross-platform-cowork"&&!document.querySelector(".home-project-menu")');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'切换项目后保留这条草稿');
  assert.equal(await read('document.querySelector(".composer-contexts").textContent.includes("首页草稿.txt")'),true);
  const project=await rpc('conversation.get',{conversation_id:(await rpc('app.bootstrap')).last_conversation});
  assert.equal(path.basename(project.meta.workspace_dir),'cross-platform-cowork');

  await read('document.querySelector(".home-project-trigger").click()');
  await clickText('.home-project-menu button','不在项目中工作');
  await until('document.querySelector(".home-project-trigger")?.textContent==="独立聊天"');
  const standalone=await rpc('conversation.get',{conversation_id:(await rpc('app.bootstrap')).last_conversation});
  assert.equal(standalone.meta.workspace_source,'chat');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'切换项目后保留这条草稿');
  await read('document.querySelector(".home-project-trigger").click()');
  await clickText('.home-project-menu button','新建项目');
  await until('document.activeElement===document.querySelector(".project-dialog input")');
  await fill('.project-dialog input','首页示例项目');
  await clickText('.project-dialog button','创建项目');
  await until('!document.querySelector(".project-dialog") && document.querySelector(".home-project-trigger")?.textContent==="首页示例项目"');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'切换项目后保留这条草稿');
}

async function checkUsageLayout(placement) {
  const layout = await read(`(() => {
    const bounds = selector => document.querySelector(selector)?.getBoundingClientRect();
    const scroll = document.querySelector('.message-scroll'), viewport = scroll.getBoundingClientRect();
    const usage = bounds('.usage-popover'), chat = bounds('.conversation');
    const content = bounds('.messages'), composer = bounds('.composer'), workspace = bounds('.workspace');
    const field = document.querySelector('[aria-label=消息输入]');
    const input = field.getBoundingClientRect();
    const beside = content.right <= usage.left + 1;
    return {placement:beside ? 'right' : 'overlay',
      aligned: Math.abs(composer.left - content.left) < 1 && Math.abs(composer.right - content.right) < 1,
      scrollAtEdge: Math.abs(viewport.right - chat.right) < 1 && scroll.scrollWidth <= scroll.clientWidth + 1,
      inputReachable: composer.top >= usage.bottom && composer.bottom <= innerHeight + 1 &&
        field === document.elementFromPoint(input.left + input.width / 2, input.top + input.height / 2),
      staysInChat: usage.top >= viewport.top - 1 && usage.bottom <= viewport.bottom + 1 &&
        (!workspace || usage.right <= workspace.left + 1)};
  })()`);
  if (placement) assert.equal(layout.placement, placement);
  assert.equal(layout.aligned && layout.scrollAtEdge && layout.inputReachable && layout.staysInChat, true, JSON.stringify(layout));
}

const composerBounds = () => read('document.querySelector(".composer").getBoundingClientRect().toJSON()');

async function checkChatHeader() {
  assert.deepEqual(await read('[...document.querySelectorAll(".chat-header-tools button")].map(button=>[button.getAttribute("aria-label"),button.textContent.trim(),button.hasAttribute("title")])'),
    [['历史提问','',false],['用量统计','',false],['工作区','',false]]);
  assert.equal(await read('Boolean(document.querySelector("[title=更多聊天工具]"))'),false);
  await read('document.querySelector(".chat-header-tools [aria-label=历史提问]").click()');
  await until('document.querySelector(".history-popover")?.textContent.includes("让新同事能更快上手")');
  await read('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await until('!document.querySelector(".history-popover")&&document.activeElement.getAttribute("aria-label")==="历史提问"');
  const beforeUsage = await composerBounds();
  await read('document.querySelector(".chat-header-tools [aria-label=用量统计]").click()');
  await until('!!document.querySelector(".usage-overview")');
  assert.ok(await read('(()=>{const panel=document.querySelector(".usage-overview").getBoundingClientRect();return panel.width<=266&&panel.height<=160;})()'));
  assert.equal(await read('document.getElementById(document.querySelector(".chat-header-tools [aria-label=用量统计]").getAttribute("aria-controls"))===document.querySelector(".usage-overview")'),true);
  assert.deepEqual(await read('[...document.querySelectorAll(".usage-overview-metrics dd")].map(el=>el.textContent)'),['40,610','99,310','61%']);
  assert.equal(await read('Boolean(document.querySelector(".usage-budget, .usage-files ul"))'),false);
  assert.equal(await read('document.querySelector(".usage-files summary").getAttribute("aria-label")'),'文件，2 个');
  await checkUsageLayout('right');
  const besideUsage = await composerBounds();
  assert.ok(besideUsage.left < beforeUsage.left);
  assert.equal(besideUsage.top, beforeUsage.top);
  await read('document.querySelector("[aria-label=消息输入]").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));document.querySelector("[aria-label=消息输入]").focus()');
  assert.equal(await read('!!document.querySelector(".usage-overview")&&document.activeElement===document.querySelector("[aria-label=消息输入]")'),true);
  await snap('usage','.main-shell',0);
  await read('document.querySelector(".chat-header-tools [aria-label=历史提问]").click()');
  await until('!!document.querySelector(".history-popover")&&!!document.querySelector(".usage-overview")');
  await read('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await until('!document.querySelector(".history-popover")&&!!document.querySelector(".usage-overview")&&document.activeElement.getAttribute("aria-label")==="历史提问"');
  await read('document.querySelector(".usage-files summary").click()');
  await until('document.querySelectorAll(".usage-files li").length===2');
  assert.deepEqual(await read('[...document.querySelectorAll(".usage-files .usage-file-name")].map(el=>el.textContent)'),['快速开始.md','需求说明.txt']);
  await checkUsageLayout('right');
  assert.deepEqual(await composerBounds(), besideUsage);
  await snap('usage-files','.usage-popover',0);
  await clickText('.usage-reveal','详情');
  await until('document.querySelector(".usage-budget")?.textContent.includes("300,000 Token")');
  await checkUsageLayout('right');
  assert.deepEqual(await composerBounds(), besideUsage);
  assert.equal(await read('document.activeElement.getAttribute("aria-label")'),'返回用量概览');
  assert.equal(await read('document.querySelector(".usage-popover select").value'),'1000000');
  assert.equal(await read('document.querySelector(".usage-limit label").textContent'),'下次目标');
  assert.equal(await read('document.querySelector(".usage-capacity").getAttribute("aria-valuetext")'),'40,830 / 300,000 Token');
  await snap('usage-details','.usage-popover',0);
  for(const value of ['300000','1000000']){
    await read(`(()=>{const select=document.querySelector('.usage-popover select');select.value=${JSON.stringify(value)};select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await clickText('.usage-popover .button-row button','保存');
    await until('!document.querySelector(".usage-popover .button-row")');
    assert.equal((await rpc('settings.get')).context_policy.target_tokens,Number(value));
    assert.equal(await read('document.querySelector(".usage-capacity").getAttribute("aria-valuemax")'),'300000');
  }
  await read('document.querySelector("[aria-label=返回用量概览]").click()');
  await until('document.activeElement===document.querySelector(".usage-reveal")&&document.querySelectorAll(".usage-files li").length===2');
  await clickText('.usage-files li > button','快速开始.md');
  await until('[...document.querySelectorAll(".workspace-tab")].some(tab=>tab.textContent.includes("快速开始.md"))&&document.querySelector(".usage-overview")?.checkVisibility()===false');
  assert.equal(await read('document.querySelector(".chat-header-tools [aria-label=用量统计]").getAttribute("aria-expanded")'),'false');
  await read('document.querySelector(".chat-header-tools [aria-label=工作区]").click()');
  await until('!document.querySelector(".workspace-bar")&&document.querySelector(".usage-overview")?.checkVisibility()&&!!document.querySelector(".usage-files[open]")');
  await checkUsageLayout('right');
  await clickText('.usage-reveal','详情');
  await until('!!document.querySelector("[aria-label=用量详情]")');
  await read('document.querySelector(".chat-header-tools [aria-label=工作区]").click()');
  await until('!!document.querySelector(".workspace-bar")&&document.querySelector("[aria-label=用量详情]")?.checkVisibility()===false');
  await read('document.querySelector(".chat-header-tools [aria-label=用量统计]").click()');
  await until('!document.querySelector(".workspace-bar")&&document.querySelector("[aria-label=用量详情]")?.checkVisibility()');

  await read('document.querySelector(".chat-header-tools [aria-label=用量统计]").click()');
  await until('!document.querySelector(".usage-popover")&&document.activeElement.getAttribute("aria-label")==="用量统计"');
  assert.deepEqual(await composerBounds(), beforeUsage);
  await read('document.querySelector(".chat-header-tools [aria-label=用量统计]").click()');
  await until('!!document.querySelector(".usage-overview")&&!document.querySelector(".usage-files[open]")');
  await read('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  assert.equal(await read('!!document.querySelector(".usage-overview")'),true);
  await read('document.querySelector("[aria-label=关闭用量]").click()');
  await until('!document.querySelector(".usage-popover")&&document.activeElement.getAttribute("aria-label")==="用量统计"');
  assert.deepEqual(await composerBounds(), beforeUsage);
  await read('document.querySelector(".chat-header-tools [aria-label=工作区]").click()');
  await until('!!document.querySelector(".workspace-bar")&&document.querySelector(".chat-header-tools [aria-label=工作区]").getAttribute("aria-expanded")==="true"');
  await read('document.querySelector(".chat-header-tools [aria-label=工作区]").click()');
  await until('!document.querySelector(".workspace-bar")&&!document.querySelector(".usage-popover")');
}

async function checkRunningTasks({docs,review,report,guests,preview}) {
  const stamp=Date.now()/1000;
  for(const [record,id,age] of [[review,'review-run',138],[report,'report-run',46],[guests,'guests-run',110],[preview,'preview-run',72],[docs,'docs-run',96]]){
    const run={id,conversation_id:record.id,status:'running',created_at:stamp-age,updated_at:stamp};runs.set(record.id,run);
    window.webContents.send('cowork:events',[{event:'run_started',conversation_id:record.id,run}]);
  }
  const runtime=(chat,event)=>window.webContents.send('cowork:events',[{event:'runtime',conversation_id:chat.id,data:event}]);
  function finish(chat) {
    const run={...runs.get(chat.id),status:'completed',updated_at:Date.now()/1000};
    runs.set(chat.id,run);
    window.webContents.send('cowork:events',[{event:'run_finished',conversation_id:chat.id,run}]);
  }
  const taskClick=(id,button='open')=>read(`document.querySelector('.running-task[data-run-id="${id}-run"] .running-task-${button}').click()`);
  const bell=()=>read('document.querySelector(".navigation-tasks").click()');
  const reply={type:'interaction_request',sequence:1,run_id:'guests-run',data:{request_id:'guests',metadata:{run_id:'guests-run'},kind:'question'}};
  snapshots.set(guests.id,{events:[reply]});
  runtime(guests,reply);
  const retry={type:'observability',sequence:1,run_id:'report-run',data:{type:'provider_retry',request_id:'sync',attempt:2,max_retries:5}};
  snapshots.set(report.id,{events:[retry]});
  const question={type:'interaction_request',sequence:1,run_id:'review-run',data:{request_id:'question',run_id:'review-run'}};
  snapshots.set(review.id,{events:[question]});taskReadRelease=review.id;
  const scroll=await read('(()=>{const el=document.querySelector(".conversation-list");el.scrollTop=70;return el.scrollTop})()');
  await bell();await until('document.querySelectorAll(".sidebar .running-task").length===5');await wait(()=>typeof taskReadRelease==='function');
  const receipt={type:'interaction_finished',sequence:2,run_id:'review-run',data:{request_id:'question'}};
  runtime(review,receipt);
  taskReadRelease();taskReadRelease=null;await delay(120);
  snapshots.set(review.id,{events:[question,receipt]});
  await until('document.querySelector(".running-task.retry .running-task-status")?.textContent==="重试 2/5"');
  assert.equal(await read('document.querySelector(".sidebar .conversation-list").checkVisibility()'),false);
  assert.equal(await read('document.querySelector(".running-tasks header").textContent'),'运行任务');
  assert.equal(await read('document.querySelector(".navigation-tasks.waiting .navigation-count").textContent'),'5');
  assert.equal(await read('document.querySelector(".running-task.current .running-task-title").textContent'),'整理项目文档');
  assert.equal(await read('document.querySelectorAll(".running-task .spin").length'),3);
  assert.deepEqual(await read('[...document.querySelectorAll(".running-task")].map(el=>el.dataset.runId)'),['guests-run','report-run','review-run','docs-run','preview-run']);
  assert.equal(await read('document.querySelector(".running-task.waiting .running-task-meta").textContent'),'客户档案');
  assert.equal(await read('document.querySelector(".running-task.waiting .running-task-status").textContent'),'等你回答');
  assert.match(await read('document.querySelector(".running-task.current .running-task-status").textContent'),/^01:\d\d$/);
  assert.equal((await rpc('app.bootstrap')).last_conversation,docs.id);
  await snap('running-tasks');
  await snap('running-tasks-rail','.sidebar',0);
  const taskKey=key=>read(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))`);
  await taskKey('ArrowDown');
  assert.equal(await read('document.activeElement.closest(".running-task").dataset.runId'),'guests-run');
  await taskClick('report','more');await until('!!document.querySelector(".running-task-menu")');
  await snap('running-task-menu','.sidebar',0);
  await taskKey('Escape');
  await until('!document.querySelector(".running-task-menu") && document.activeElement.classList.contains("running-task-more")');
  const size=window.getSize();
  window.setSize(900,680);window.webContents.setZoomFactor(1.25);
  await until('innerWidth<=721');
  for(let i=0;i<5;i++)await read('document.querySelector(".sidebar-resizer").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true}))');
  await until('document.querySelector(".sidebar").offsetWidth===204');
  assert.equal(await read('[...document.querySelectorAll(".running-task-open,.running-task-list")].every(el=>el.scrollWidth<=el.clientWidth+1)'),true);
  await snap('running-tasks-narrow');
  await rpc('settings.theme',{theme:'dark'});await until('document.documentElement.dataset.theme==="dark"');
  await snap('running-tasks-dark-scaled');
  await rpc('settings.theme',{theme:'light'});await until('document.documentElement.dataset.theme==="light"');
  await read('document.querySelector(".sidebar-resizer").dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true}))');
  window.webContents.setZoomFactor(1);window.setSize(...size);
  await until('document.querySelector(".sidebar").offsetWidth===240');
  await bell();await until('!document.querySelector(".running-tasks")');
  assert.equal(await read('document.querySelector(".conversation-list").scrollTop'),scroll);
  taskReadFailure=preview.id;
  command('tasks');await until('!!document.querySelector(".running-task.retry")');
  await until('document.querySelector(".running-task [role=alert]")?.textContent.includes("任务信息暂时无法读取")');
  taskReadFailure=null;
  await clickText('.running-task [role=alert] button','重试');
  await until('!document.querySelector(".running-task [role=alert]")');
  runtime(guests,{type:'interaction_finished',sequence:2,run_id:'guests-run',data:{request_id:'guests'}});
  runtime(report,{type:'content',sequence:2,run_id:'report-run',delta:'已恢复输出'});
  await until('document.querySelectorAll(".running-task .spin").length===5 && !document.querySelector(".navigation-tasks.waiting,.running-task-divider")');
  // Once the host trims background history, an old read must not revive a resolved question or retry.
  window.webContents.send('cowork:events',[guests,report].flatMap(chat=>Array.from({length:130},(_,index)=>({
    event:'runtime',conversation_id:chat.id,data:{type:'step',run_id:runs.get(chat.id).id,sequence:3+index}
  }))));
  await delay(100);
  assert.equal(await read('document.querySelectorAll(".running-task .spin").length'),5);
  await taskClick('preview');await until('document.querySelector(".running-task.current")?.dataset.runId==="preview-run"');
  assert.equal((await rpc('app.bootstrap')).last_conversation,preview.id);
  await taskClick('docs');await until('document.querySelector(".running-task.current")?.dataset.runId==="docs-run"&&document.querySelector("[aria-label=消息输入]")?.value==="按这个结构继续完善快速开始部分。"');
  const stopping={...runs.get(guests.id),status:'stopping',updated_at:Date.now()/1000};
  runs.set(guests.id,stopping);
  window.webContents.send('cowork:events',[{event:'run_stopping',conversation_id:guests.id,run:stopping}]);
  await until('document.querySelector(".running-task.stopping .running-task-status")?.textContent==="正在停止"');
  await taskClick('guests','more');await until('document.querySelector(".running-task-stop")?.disabled');
  finish(guests);finish(preview);finish(docs);
  await until('document.querySelectorAll(".running-task").length===2');
  const stopReport=async()=>{await taskClick('report','more');await until('!!document.querySelector(".running-task-menu")');await clickText('.running-task-menu button','停止任务');};
  stopFailure=true;await stopReport();await until('document.querySelector(".running-tasks [role=alert]")?.textContent.includes("停止未完成")');
  assert.equal(await read('document.querySelectorAll(".running-task").length'),2);stopFailure=false;
  await stopReport();await until('document.querySelectorAll(".running-task").length===1');
  assert.deepEqual(stops,[{conversation_id:report.id,run_id:'report-run'}]);
  assert.equal(await read('document.querySelector(".title-button").textContent'),'整理项目文档');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'按这个结构继续完善快速开始部分。');
  await taskClick('review','more');await clickText('.running-task-menu button','任务详情');await until('!!document.querySelector(".task-workspace")');
  assert.equal((await rpc('app.bootstrap')).last_conversation,review.id);
  // Empty state is driven by the durable run update, not a local success flag.
  finish(review);
  await until('document.querySelector(".running-tasks")?.textContent.includes("暂无运行任务")');
  await read('document.querySelector(".running-tasks header button").click()');
  await until('document.querySelector(".conversation-list").checkVisibility()');
  command('sidebar');await until('!document.querySelector(".sidebar")');
  await bell();await until('!!document.querySelector(".running-tasks[role=dialog]")');
  await read('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await until('!document.querySelector(".running-tasks")&&document.activeElement.classList.contains("navigation-tasks")');
  command('sidebar');await until('!!document.querySelector(".sidebar")');
}

async function checkUsagePersistence(report) {
  const example = {id: 'usage-other-chat', role: 'user', content: '汇总本周的进展。'};
  snapshots.set(report.id, {has_messages: true, messages: [example], render_messages: [example], events: []});
  await clickText('.history-select > span','整理项目文档');
  await until('!!document.querySelector("#message-user")&&!!document.querySelector("[aria-label=用量统计]")');
  await read('document.querySelector("[aria-label=用量统计]").click()');
  await clickText('.usage-reveal','详情');
  await until('!!document.querySelector("[aria-label=用量详情]")');
  await clickText('.history-select > span','汇总本周工作进展');
  const reportVisible = '!!document.querySelector("#message-usage-other-chat")&&!!document.querySelector("[aria-label=消息输入]")';
  await until(reportVisible + '&&!!document.querySelector(".usage-overview")');
  assert.deepEqual(await read('[...document.querySelectorAll(".usage-overview-metrics dd")].map(el=>el.textContent)'), ['—','—','—']);
  assert.equal(await read('!!document.querySelector(".usage-files")'),false);

  await openAccountMenu('settings');
  await until('!!document.querySelector(".back-link")&&!document.querySelector(".usage-popover")');
  await read('document.querySelector(".back-link").click()');
  await until(reportVisible + '&&!!document.querySelector(".usage-overview")');

  const reload = () => new Promise(resolve => {
    window.webContents.once('did-finish-load',resolve);
    window.webContents.reload();
  });
  await reload();
  await until(reportVisible + '&&!!document.querySelector(".usage-overview")');
  assert.equal(await read('!!document.activeElement.closest(".usage-popover")'),false);
  await read('document.querySelector("[aria-label=关闭用量]").click()');
  await reload();
  await until(reportVisible + '&&document.querySelector("[aria-label=用量统计]")?.getAttribute("aria-expanded")==="false"');
  assert.equal(await read('!!document.querySelector(".usage-popover")'),false);
}

async function checkEnterpriseCapabilities() {
  command('new-chat');
  await until('document.activeElement===document.querySelector("[aria-label=消息输入]")');
  await rpc('variables.save',{value:{kind:'text',name:'项目名称',value:'经营分析'}});
  await fill('[aria-label="消息输入"]','帮我用东方财富妙想查询行情');
  await until('document.querySelector(".connection-suggestion")?.textContent.includes("东方财富妙想")');
  await read('document.querySelector(".connection-suggestion").click()');
  await until('!!document.querySelector("dialog.quick-connection input[type=password]")');
  await read('document.querySelector("dialog.quick-connection .icon-button").click()');
  await until('!document.querySelector("dialog.quick-connection")');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'帮我用东方财富妙想查询行情');
  await fill('[aria-label="消息输入"]','保留原稿草稿');
  await read('document.querySelector("[aria-label=消息输入]").setSelectionRange(2,4)');
  await read('document.querySelector("[aria-label=添加上下文]").click()');
  await clickText('.composer-menu-nav button','常用文本');
  await until('document.querySelector(".composer-submenu")?.textContent.includes("项目名称")');
  await clickText('.composer-submenu .picker-row','项目名称');
  await until('document.querySelector("[aria-label=消息输入]").value==="保留经营分析草稿"');
  await read('document.querySelector("[aria-label=添加上下文]").click()');
  await clickText('.composer-menu-nav button','工具');
  await until('document.querySelector(".composer-submenu")?.textContent.includes("东方财富妙想")');
  await read('[...document.querySelectorAll(".composer-menu .picker-row")].find(item=>item.textContent.includes("东方财富妙想")).click()');
  await until('!!document.querySelector("dialog.quick-connection input[type=password]")');
  await fill('dialog.quick-connection input[type=password]','qa-only-connection');
  await snap('quick-connection');
  await clickText('dialog.quick-connection button','保存并启用');
  await until('!document.querySelector("dialog.quick-connection")&&document.querySelector(".composer-contexts")?.textContent.includes("东方财富妙想")');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留经营分析草稿');
  assert.equal(await read('JSON.stringify(localStorage).includes("qa-only-connection")'),false);
  await read('document.querySelector(".context-chip.skill-chip button:last-child").click()');
  await until('!document.querySelector(".composer .skill-chip")');
  const openCapabilities=async()=>{
    await clickText('.sidebar-destinations button','能力');
    await until('!!document.querySelector(".capabilities-layout .management-nav")');
  };
  const tab=async value=>{
    await clickText('.capabilities-layout .management-nav button',value);
    await until('document.querySelector(".capabilities-layout .management-nav [aria-current=page]")?.textContent.trim()==='+JSON.stringify(value));
  };
  const enterpriseOnly=async()=>{
    await until('!!document.querySelector(".tool-filter select")');
    await read('(()=>{const s=document.querySelector(".tool-filter select");s.value="enterprise";s.dispatchEvent(new Event("change",{bubbles:true}));})()');
  };
  await openCapabilities();
  await tab('工具');
  await enterpriseOnly();
  await until('document.querySelector(".tool-catalog")?.textContent.includes("登录企业账号")');
  enterpriseSignedIn=true;
  window.webContents.send('cowork:events',[{event:'enterprise_changed'}]);
  await until('document.querySelector(".tool-catalog")?.textContent.includes("经营数据分析规范")');
  await snap('enterprise-capability-skill-dark-scaled');
  assert.equal(await read('document.querySelectorAll(".tool-locked").length'),1);
  await read('document.querySelector("[aria-label=启用经营数据分析规范]").click()');
  await until('!!document.querySelector("[aria-label=停用经营数据分析规范]")');
  await read('document.querySelector("[aria-label=查看经营数据服务]").click()');
  await until('document.querySelector(".enterprise-mcp-credential")?.textContent.includes("配置凭据")');
  assert.equal(await read('document.querySelector(".page-head .primary").disabled'),true);
  await clickText('.enterprise-mcp-credential button','配置凭据');
  await fill('.enterprise-mcp-credential input','test-credential');
  await clickText('.enterprise-mcp-credential button','保存凭据');
  await until('document.querySelector("[aria-label=\\"在聊天中使用 经营数据服务\\"]")?.disabled===false');
  assert.equal(await read('document.querySelector(".management-content").textContent.includes("test-credential")'),false);
  await tab('专家');
  await until('document.querySelector(".resource-list")?.textContent.includes("经营分析专家")');
  window.setSize(1280,800);window.webContents.setZoomFactor(1);
  await rpc('settings.theme',{theme:'light'});await until('document.documentElement.dataset.theme==="light"');
  await snap('enterprise-capability-expert');
  await read('document.querySelector("[aria-label=\\"在聊天中使用 经营分析专家\\"]").click()');
  await until('document.querySelector(".composer-toolbar")?.textContent.includes("经营分析专家")');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'保留经营分析草稿');
  await read('document.querySelector("[aria-label=添加上下文]").click()');
  await clickText('.composer-menu-nav button','工具');
  await until('document.querySelector(".composer-submenu")?.textContent.includes("经营数据分析规范")');
  await read('[...document.querySelectorAll(".composer-menu .picker-row")].find(item=>item.textContent.includes("经营数据分析规范")).click()');
  await until('document.querySelector(".composer-contexts")?.textContent.includes("企业工具 经营数据分析规范")');
  const chat=await rpc('conversation.get',{conversation_id:(await rpc('app.bootstrap')).last_conversation});
  assert.equal(chat.meta.conversation_agent.id,'enterprise.demo.analyst');
  assert.ok(chat.meta.selected_skill_names.includes('enterprise.demo.analysis'));
  await openCapabilities();
  await tab('工具');
  await enterpriseOnly();
  await until('document.querySelector(".tool-catalog")?.textContent.includes("经营数据分析规范")');
  deferEnterpriseCatalog=true;
  await clickText('.tool-catalog footer button','刷新企业目录');
  await wait(()=>staleEnterpriseCatalog);
  enterpriseSignedIn=false;
  window.webContents.send('cowork:events',[{event:'enterprise_changed'}]);
  await until('document.querySelector(".tool-catalog")?.textContent.includes("登录企业账号")');
  staleEnterpriseCatalog();
  await delay(100);
  assert.equal(await read('document.querySelector(".tool-catalog").textContent.includes("经营数据分析规范")'),false);
  await clickText('.tool-catalog .tool-clear','企业下发 ×');
  await until('document.querySelector(".tool-catalog")?.textContent.includes("BrowserSkill")');
}

async function openAccountMenu(route) {
  await read('document.querySelector(".sidebar-utilities > button").click()');
  const selector='.account-menu button[data-route="'+route+'"]';
  await until('!!document.querySelector('+JSON.stringify(selector)+')');
  await read('document.querySelector('+JSON.stringify(selector)+').click()');
}
async function checkEnterpriseModelSync() {
  let respond, fail;
  modelSyncProbe={models:[],sync:generation=>{
    assert.equal(generation,'picker');
    return new Promise((resolve,reject)=>{respond=resolve;fail=reject;});
  }};
  const notify=event=>window.webContents.send('cowork:events',[{event}]);
  enterpriseLoginStatus={generation:'picker',connection:{platform_name:'示例企业'},member:{name:'测试成员'},expires_at:Date.now()/1000+600};
  notify('enterprise_changed');
  notify('settings_changed');
  await until('!!document.querySelector(".account-avatar.authorized")');
  const toggle=()=>read('document.querySelector(".model-trigger").click()');
  const open=async()=>{
    respond=null;
    await toggle();
    await wait(()=>Boolean(respond));
    await until('document.querySelector(".model-menu")?.textContent.includes("正在同步企业模型")');
  };
  try {
    await open();
    assert.equal(await read('document.querySelector(".model-menu").textContent.includes("尚未配置对话模型")'),false);
    await fill('.model-menu input','示例');
    modelSyncProbe.models=[{id:'enterprise:company:test',channel_id:'enterprise:company',channel_display_name:'示例企业',
      label:'示例对话模型',display_name:'示例对话模型',model_name:'demo',configured:true}];
    notify('settings_changed');
    respond({status:'ready',count:1});
    await until('document.querySelector(".model-menu .picker-row[aria-pressed=true]")?.textContent.includes("示例对话模型")');
    assert.equal(await read('document.activeElement.value'),'示例');
    await snap('enterprise-model-picker','.model-menu',8);
    await toggle();
    await open();
    await read('document.querySelector(".model-menu .picker-row[aria-pressed=true]").focus()');
    modelSyncProbe.models=[];
    notify('settings_changed');
    respond({status:'ready',count:0});
    await until('document.querySelector(".model-menu")?.textContent.includes("当前账号暂无已授权的企业模型") && document.activeElement===document.querySelector(".model-menu input")');
    assert.ok(await read('document.querySelector(".model-trigger").textContent.includes("请重新选择")'));
    await toggle();
    await open();
    fail(new Error('企业平台暂不可用'));
    await until('document.querySelector(".model-menu [role=alert]")?.textContent.includes("重试")');
    respond=null;
    await clickText('.model-menu button','重试');
    await wait(()=>Boolean(respond));
    respond({status:'login_required'});
    await until('document.querySelector(".model-menu")?.textContent.includes("前往企业账号")');
    await toggle();
  } finally {
    modelSyncProbe=null;
    enterpriseLoginStatus=null;
    notify('settings_changed');
  }
}
async function checkSharedMethod(){
  methodSpace={space:{name:'产品部',id:'method-space',role:'member',event_version:1,state:'active',members:[]}};
  window.webContents.send('cowork:events',[{event:'enterprise_changed'}]);
  const task=await rpc('favorites.save',{value:{name:'团队周报',prompt:'只看本周',reusable:true,requires_files:true}});
  await clickText('.project-section button','项目');
  await until('!!document.querySelector(".library-collection")');
  await read('document.querySelector(".library-collection").click()');
  await until('document.querySelector(".team-tabs")?.textContent.includes("共享能力")');
  await clickText('.team-tabs button','资料与成果');
  await clickText('.segmented button','成果');
  await until('document.querySelector(".resource-list")?.innerText.includes("【做法】会议记录")');
  await clickText('.team-tabs button','共享能力');
  await clickText('.segmented button','做法');
  const button=async name=>{
    await until('[...document.querySelectorAll("button")].some(e=>!e.disabled&&e.textContent.trim()==='+JSON.stringify(name)+')');
    await clickText('button',name);
  };
  const select=async()=>{
    await until('document.querySelector("[aria-label=选择要分享的做法]")?.textContent.includes("团队周报")');
    await read('(()=>{const e=document.querySelector("[aria-label=选择要分享的做法]");e.value='+JSON.stringify('task-'+task.id)+';e.dispatchEvent(new Event("change",{bubbles:true}));})()');
  };
  await select();await button('分享为新做法');await button('确认发布');
  await button('查看版本');await button('关注此版本');
  await until('document.querySelector(".studio-panel")?.innerText.includes("正在关注第 1 版")');
  const first=JSON.parse(methodSpace.share.snapshots[0].body);
  assert.deepEqual(Object.keys(first.payload).sort(),['kind','name','prompt','requires_files','version']);
  await rpc('favorites.save',{value:{id:task.id,revision:task.revision,prompt:'只看本周，按地区汇总'}});
  await clickText('.studio-panel button','刷新');
  await until('document.querySelector(".studio-panel select")?.disabled===false');
  await button('查看版本');await select();
  await until('!!document.querySelector(".studio-panel input[type=checkbox]")');
  await read('document.querySelector(".studio-panel input[type=checkbox]").click()');
  await button('发布新版');await button('确认发布');
  await until('document.querySelector(".studio-panel")?.innerText.includes("有新版")');
  await button('查看版本');
  await until('document.querySelector(".studio-panel")?.innerText.includes("＋ 只看本周，按地区汇总")');
  await snap('shared-method');
  await button('导入前核对');await until('!!document.querySelector(".reusable-task")');
  await clickText('.reusable-task button','取消');
  assert.equal(methodSpace.share.snapshots.length,2);
  methodSpace.paging=true;methodSpace.pages=[];
  await clickText('.studio-panel button','刷新');
  await until('document.querySelector(".studio-panel")?.innerText.includes("下一页")');
  assert.deepEqual(methodSpace.pages,[0]);
  await button('下一页');
  await until('document.querySelector(".studio-panel")?.innerText.includes("第二页的做法")');
  await button('上一页');
  await until('document.querySelector(".studio-entry")?.innerText.includes("团队周报")');
  assert.deepEqual(methodSpace.pages,[0,50,0]);
  methodSpace.paging=false;methodSpace.share=null;
  await clickText('.studio-panel button','刷新');
  await until('document.querySelector(".studio-panel select")?.disabled===false');
  const app=(await rpc('plugins.inventory')).apps.find(a=>a.name==='专注工作台');
  await read('(()=>{const e=document.querySelector("[aria-label=选择要分享的做法]");e.value='+JSON.stringify('app-'+app.id)+';e.dispatchEvent(new Event("change",{bubbles:true}));})()');
  await until('document.querySelector(".studio-panel")?.textContent.includes("声明的权限")');
  await snap('team-share-application');
  await button('分享为新做法');await button('确认发布');
  await button('查看版本');await button('预览应用');
  await until('!!document.querySelector(".app-version-preview .plugin-surface[data-ready=true]")');
  assert.equal((await rpc('plugins.inventory')).apps.length,1);
  await snap('team-app-preview');
  await button('保存到我的应用');
  await until('document.querySelector(".studio-panel")?.innerText.includes("已保存到")');
  const installed=(await rpc('plugins.inventory')).apps.find(a=>a.id!==app.id);
  assert.ok(installed.teamSource.includes('demo-app'));
  assert.equal(installed.versions[0].hash,app.versions[0].hash);
  assert.ok(!installed.designId&&!installed.chatId);
  methodSpace=null;
}
async function checkEnterpriseLogin() {
  const personalForm='document.querySelector(".management-content .detail-form input[type=url]")';
  enterpriseLoginStatus={connection_source:'package',connection:{platform_name:'示例企业',platform_url:'https://enterprise.example.test'}};
  window.webContents.send('cowork:events',[{event:'enterprise_changed'}]);
  await until('document.querySelector(".sidebar-utilities")?.textContent.includes("DeepSeek Cowork未登录")');
  window.webContents.send('cowork:events',[{event:'branding_applied',data:{name:'星河科技',light:'',dark:'',revision:2}}]);
  await until('document.querySelector(".sidebar-utilities")?.textContent.includes("星河科技未登录")');
  await openAccountMenu('enterprise');
  await until('document.querySelector(".connection-form")?.textContent.includes("星河科技")');
  assert.equal(await read(`Boolean(${personalForm})`),false);
  assert.equal(await read('!!document.querySelector(".connection-form select")'),false);
  await snap('enterprise-package-login');
  await read('document.querySelector(".back-link").click()');
  await until('!!document.querySelector(".composer textarea")');
  await fill('.composer textarea','登录期间的草稿');
  await read('document.querySelector(".identity-trigger").click()');
  await clickText('.account-menu button','登录');
  await until('document.querySelector(".identity-trigger").textContent.includes("登录中")');
  assert.equal(await read('document.querySelector(".composer textarea").value'),'登录期间的草稿');
  await wait(()=>openedBrowserUrls.length===1);
  await clickText('.project-section button','项目');
  await until('document.querySelector(".enterprise-identity-row")?.textContent.includes("打开登录页")');
  await openAccountMenu('enterprise');
  assert.equal(openedBrowserUrls[0],'https://enterprise.example.test/auth/start/fixture');
  window.webContents.send('cowork:events',[{event:'job',data:enterpriseLoginJob},{event:'job',data:enterpriseLoginJob}]);
  await until('document.querySelector(".enterprise-identity-row")?.textContent.includes("打开登录页")');
  assert.equal(openedBrowserUrls.length,1);
  enterpriseLoginStatus={...enterpriseLoginStatus,member:{name:'测试成员'},expires_at:Date.now()/1000+3600,
    protection:{features:['Skill 本地风险检查','MCP 配置与工具描述检查','自动脱敏'],categories:['手机号','员工工号'],events:[]}};
  enterpriseLoginJob={...enterpriseLoginJob,status:'completed',result:enterpriseLoginStatus};
  window.webContents.send('cowork:events',[{event:'job',data:enterpriseLoginJob},{event:'enterprise_changed'}]);
  await until('document.querySelector(".enterprise-account")?.textContent.includes("测试成员")');

  await until('document.querySelector(".enterprise-audit")?.textContent.includes("数据安全已启用")');
  await read('document.querySelector(".enterprise-audit summary").click()');
  assert.ok(await read('document.querySelector(".enterprise-audit").textContent.includes("员工工号")'));
  await snap('enterprise-data-security');
  await checkSharedMethod();
  await openAccountMenu('settings');
  await until('!!document.querySelector(".settings-shell")');
  await clickText('.settings-nav button','回答偏好');
  await until('!!document.querySelector(".settings-content textarea")');
  await fill('.settings-content textarea','保留未保存的回答偏好');
  const beforeUpdate=await rpc('updates.get');
  const showUpdate=()=>window.webContents.send('cowork:events',[{event:'update_state',data:{...beforeUpdate,packaged:true,message:'更新已准备好。',version:'v5.5.0',ready:true,can_install:true,notice:true}}]);
  showUpdate();
  await until('!!document.querySelector(".update-trigger")');
  await read('document.querySelector(".identity-trigger").click()');
  await read('document.querySelector(".update-trigger").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}))');
  assert.ok(await read('!!document.querySelector(".account-menu")'));
  await read('document.querySelector(".update-trigger").click()');
  await until('!!document.querySelector(".footer-update-menu")');
  assert.ok(await read('Math.abs(document.querySelector(".footer-update-menu").offsetWidth-document.querySelector(".sidebar-utilities").offsetWidth)<=1'));
  await read('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  assert.ok(await read('document.activeElement.matches(".update-trigger")'));
  await read('document.querySelector(".update-trigger").click()');
  await clickText('.footer-update-menu button','更新详情');
  await clickText('dialog button','继续编辑');
  assert.equal(await read('document.querySelector(".settings-content textarea").value'),'保留未保存的回答偏好');
  await read('document.querySelector(".update-trigger").click()');
  await clickText('.footer-update-menu button','更新详情');
  await read('document.querySelector("dialog .button-row button:last-child").click()');
  await until('!!document.querySelector(".update-settings")');
  await read('document.querySelector(".update-trigger").click()');
  await snap('update-ready');
  window.webContents.send('cowork:events',[{event:'update_state',data:{...beforeUpdate,packaged:true,install:{id:'preparing',phase:'preparing'},can_cancel_install:true,version:'v5.5.0',busy:true,phase:'planning',message:'正在准备安装更新…'}}]);
  await until('document.querySelector(".footer-update-menu")?.textContent.includes("取消准备")');
  await snap('update-preparing');
  await clickText('.settings-nav button','回答偏好');
  await until('document.querySelector(".settings-content textarea")?.value==="保留未保存的回答偏好"');
  window.webContents.send('cowork:events',[{event:'update_state',data:beforeUpdate}]);
  await read('document.querySelector(".sidebar-utilities > button").click()');
  await until('document.querySelector(".account-summary")?.textContent.includes("星河科技")');
  await read('document.querySelector(".account-menu button[aria-haspopup=menu]").click()');
  await until('!!document.querySelector(".sidebar-appearance .quick-themes button[aria-checked=true]")');
  await snap('enterprise-account-menu');
  await read('document.querySelector(".quick-appearance-more").click()');
  await clickText('dialog button','继续编辑');
  assert.equal(await read('document.querySelector(".settings-content textarea").value'),'保留未保存的回答偏好');
  await read('document.querySelector(".identity-trigger").click()');
  await read('document.querySelector(".account-logout").click()');
  await clickText('dialog button','取消');
  await until('document.activeElement.matches(".sidebar-utilities > button")');
  await read('document.querySelector(".sidebar-utilities > button").click()');
  await read('document.querySelector(".account-logout").click()');
  await clickText('dialog button','退出');
  await until('document.querySelector(".sidebar-utilities")?.textContent.includes("星河科技未登录")');
  assert.equal(await read('document.querySelector(".settings-content textarea").value'),'保留未保存的回答偏好');
  await fill('.settings-search input','企业登录');
  await until('!!document.querySelector(".settings-results [role=option]")');
  await read('document.querySelector(".settings-results [role=option]").click()');
  await until('!!document.querySelector("dialog[open]")');
  await clickText('dialog button','继续编辑');
  assert.equal(await read('document.querySelector(".settings-search input").value'),'企业登录');
  await read('document.querySelector(".settings-search input").click()');
  await until('!!document.querySelector(".settings-results [role=option]")');
  await read('document.querySelector(".settings-results [role=option]").click()');
  await until('!!document.querySelector("dialog[open]")');
  await read('document.querySelector("dialog .button-row button:last-child").click()');
  await until('!!document.querySelector(".connection-form")');

  enterpriseLoginStatus={};
  window.webContents.send('cowork:events',[{event:'enterprise_changed'}]);
  await until(`Boolean(${personalForm})`);
  await fill('.management-content .detail-form label:nth-child(1) input','个人接入测试');
  await fill('.management-content .detail-form label:nth-child(2) input','personal');
  await fill('.management-content .detail-form input[type=url]','https://personal.example.test');
  await clickText('.management-content .detail-form button','连接企业');
  await until('document.querySelector(".connection-form")?.textContent.includes("个人接入测试")');
  assert.equal(await read('document.querySelector(".connection-form .primary").textContent.trim()'),'登录企业账号');

  enterpriseLoginStatus={...enterpriseLoginStatus,member:{name:'测试成员'},expires_at:Date.now()/1000+1};
  window.webContents.send('cowork:events',[{event:'enterprise_changed'}]);
  await until('document.querySelector(".sidebar-utilities small")?.textContent==="已过期"');
  enterpriseLoginStatus.expires_at=Date.now()/1000+3600;
  window.webContents.send('cowork:events',[{event:'enterprise_changed'}]);
  await clickText('.project-section button','项目');
  await until('[...document.querySelectorAll(".management-content button")].some(b=>b.textContent==="新建团队项目")');
  await read('document.querySelector(".sidebar-utilities > button").click()');
  await read('document.querySelector(".account-logout").click()');
  await clickText('dialog button','退出');
  await until('document.querySelector(".management-content")?.textContent.includes("连接团队项目")');

  // Foregrounding after wall-clock time advanced must not wait for the original timer.
  const bound=enterpriseLoginStatus.connection;
  enterpriseLoginStatus={connection:bound,member:{name:'测试成员'},expires_at:Date.now()/1000+120};
  window.webContents.send('cowork:events',[{event:'enterprise_changed'}]);
  await until('!!document.querySelector(".account-avatar.authorized")');
  await read('window.fixtureNow=Date.now;Date.now=()=>window.fixtureNow()+180000;window.dispatchEvent(new Event("focus"))');
  try {
    await until('document.querySelector(".sidebar-utilities .account-warning")?.textContent==="已过期"');
    let finishLogout;
    settingsProbe=async method=>{if(method==='enterprise.logout')await new Promise(resolve=>{finishLogout=resolve;});};
    await read('document.querySelector(".sidebar-utilities > button").click()');
    await read('document.querySelector(".account-logout").click()');
    await clickText('dialog button','退出');
    await wait(()=>Boolean(finishLogout));
    await until('document.querySelector(".sidebar-utilities .account-label small")?.textContent==="正在退出…"');
    assert.equal(await read('!!document.querySelector(".sidebar-utilities .account-warning")'),false);
    finishLogout();
    await until('document.querySelector(".sidebar-utilities small")?.textContent.startsWith("未登录")');
  } finally {
    await read('Date.now=window.fixtureNow;delete window.fixtureNow');
    settingsProbe=null;
  }

  enterpriseLoginStatus={connection:bound,previous_connection:{platform_name:'旧企业',platform_url:'https://old.example.test'}};
  window.webContents.send('cowork:events',[{event:'enterprise_changed'}]);
  await openAccountMenu('enterprise');
  await until('document.querySelector(".connection-form button")?.textContent==="切换到安装包企业"');
  const calls=[];
  settingsProbe=async method=>{if(method==='enterprise.bind'||method==='enterprise.login')calls.push(method);};
  const clickSwitch=()=>read('(()=>{const b=document.querySelector(".connection-form button");b.click();b.click();})()');
  await clickSwitch();
  assert.ok(await read('document.querySelector(".connection-form button").disabled'));
  await clickText('dialog button','取消');
  await until('!document.querySelector(".connection-form button").disabled');
  assert.deepEqual(calls,[]);
  await clickSwitch();
  await clickText('dialog button','切换');
  await until('document.querySelector(".enterprise-identity-row")?.textContent.includes("打开登录页")');
  assert.deepEqual(calls,['enterprise.bind','enterprise.login']);
  settingsProbe=null;
  await read('document.querySelector(".back-link").click()');
  await until('!document.querySelector(".management-content")');
  enterpriseLoginJob={...enterpriseLoginJob,status:'failed',error:'企业授权已超时'};
  window.webContents.send('cowork:events',[{event:'job',data:enterpriseLoginJob}]);
  await until('document.querySelector(".host-notice")?.textContent.includes("企业授权已超时")');

}

async function checkSidebar() {
  await until('document.querySelectorAll(".brand .navigation-tools button").length===2');
  const update=await rpc('updates.get');
  const runningVersion='v'+update.current_version.replace(/^v/i,'');
  await until(`document.querySelector(".brand-version")?.textContent===${JSON.stringify(runningVersion)}`);
  window.webContents.send('cowork:events',[{event:'update_state',data:{...update,version:'99.0.0',ready:true,can_install:true,notice:true}}]);
  await until('!!document.querySelector(".update-trigger")');
  await read('document.querySelector(".update-trigger").click()');
  await until('document.querySelector(".footer-update-menu")?.textContent.includes("99.0.0")');
  assert.equal(await read('document.querySelector(".brand-version").textContent'),runningVersion);
  window.webContents.send('cowork:events',[{event:'update_state',data:update}]);
  command('sidebar');await until('document.querySelectorAll(".app-navigation .navigation-tools button").length===2');
  command('sidebar');await until('document.querySelectorAll(".brand .navigation-tools button").length===2');
  const projectActions='.sidebar [aria-label="项目"] .sidebar-section-actions';
  await read('document.activeElement?.blur()');
  // Project actions are persistent. Group actions still reveal on hover or keyboard focus.
  assert.equal(await read(`getComputedStyle(document.querySelector(${JSON.stringify(projectActions)})).opacity`),'1');
  const hover=await read('matchMedia("(hover: hover) and (pointer: fine)").matches');
  const groupActions='.sidebar-group-section > .sidebar-section .sidebar-section-actions';
  if(hover)assert.equal(await read(`getComputedStyle(document.querySelector(${JSON.stringify(groupActions)})).opacity`),'0');
  await read(`document.querySelector(${JSON.stringify(groupActions)}).querySelector('button').focus()`);
  assert.equal(await read(`getComputedStyle(document.querySelector(${JSON.stringify(groupActions)})).opacity`),'1');
  await read(`document.querySelector(${JSON.stringify(projectActions)}).querySelector('button').focus()`);
  assert.equal(await read(`getComputedStyle(document.querySelector(${JSON.stringify(projectActions)})).opacity`),'1');
  await read('document.activeElement?.blur()');
  command('add-project');await until('document.activeElement===document.querySelector(".project-dialog input")');
  await fill('.project-dialog input','cross-platform-cowork');await snap('empty-project');
  await clickText('.project-dialog button','创建项目');
  await until('!!document.querySelector("[title=\\"cross-platform-cowork 项目操作\\"]")');
  const root=(await rpc('settings.get')).project_workspace_root;
  assert.equal((await fs.stat(path.join(root,'cross-platform-cowork'))).isDirectory(),true);
  command('add-project');await until('document.activeElement===document.querySelector(".project-dialog input")');
  selectedFolder=path.join(process.env.COWORK_APP_DATA_DIR,'客户资料');
  await fs.mkdir(selectedFolder);
  assert.equal(await read('(()=>{const style=getComputedStyle(document.querySelector(".project-folder-add"));return style.opacity!=="0" && style.pointerEvents!=="none"})()'),true);
  await clickText('.project-dialog button','添加文件夹…');
  await until('document.querySelector(".project-dialog input")?.value==="客户资料"');
  const primaryFolder=selectedFolder, examplesFolder=path.join(primaryFolder,'examples');
  await fs.mkdir(examplesFolder);
  selectedFolder=[primaryFolder,examplesFolder];
  await clickText('.project-dialog button','添加文件夹…');
  await until('document.querySelectorAll(".project-directory-row").length===2');
  await clickText('.project-dialog button','设为主文件夹');
  await until('!!document.querySelectorAll(".project-row-actions")[1].querySelector("span")');
  await snap('new-project','.project-dialog');
  await read('document.querySelectorAll(".project-row-actions")[1].querySelector("button[aria-label]").click()');
  selectedFolder=primaryFolder;
  await clickText('.project-dialog button','创建项目');
  await until('!!document.querySelector("[title=\\"客户资料 项目操作\\"]")');
  const projects=await rpc('project.list');
  assert.equal(projects.find(project=>project.name==='客户资料').path,selectedFolder);
  selectedFolder=undefined;

  await openRow('cross-platform-cowork 项目操作');
  await clickText('.sidebar-context-menu button','移到分组');
  await clickText('.sidebar-group-menu button','新建分组…');
  await until('document.activeElement===document.querySelector(".sidebar-group-form input")');
  assert.equal(await read('document.querySelector("dialog[open]")===null'),true);
  await fill('.sidebar-group-form input','产品研发');
  await read('document.querySelector(".sidebar-group-form").requestSubmit()');
  await until('document.querySelector(".sidebar-user-group")?.textContent.includes("cross-platform-cowork")');
  await dragSidebar('.project-heading > .project-enter','客户资料');
  await until('document.querySelector(".sidebar-user-group")?.textContent.includes("客户资料")');
  await dragSidebar('.history-select > span','检查文件预览问题');
  await until('document.querySelector(".sidebar-user-group")?.textContent.includes("检查文件预览问题")');
  await openRow('客户资料 项目操作');await clickText('.sidebar-context-menu button','置顶项目');
  await until('document.querySelector("[aria-label=置顶]")?.textContent.includes("客户资料")');
  await openRow('客户资料 项目操作');await clickText('.sidebar-context-menu button','取消置顶');
  await until('document.querySelector(".sidebar-user-group")?.textContent.includes("客户资料")');
  await openRow('客户资料 项目操作');await clickText('.sidebar-context-menu button','置顶项目');
  await openRow('整理项目文档 聊天操作');await clickText('.sidebar-context-menu button','置顶聊天');
  await until('document.querySelector("[aria-label=置顶]")?.textContent.includes("整理项目文档")');
  assert.equal(await read('document.querySelector(".conversation-list > section:first-child").getAttribute("aria-label")'),'置顶');

  await openRow('客户资料 项目操作');await clickText('.sidebar-context-menu button','归档项目');
  await until('!document.querySelector("[aria-label=置顶]")?.textContent.includes("客户资料")');
  await read('document.querySelector("[title=查看归档]").click()');
  await openRow('客户资料 项目操作');await snap('project-archive');
  await clickText('.sidebar-context-menu button','恢复项目');
  await read('document.querySelector("[title=返回侧栏列表]").click()');
  await until('document.querySelector("[aria-label=置顶]")?.textContent.includes("客户资料")');
  await checkProjectActions(projects.find(project=>project.name==='客户资料').path,path.join(root,'cross-platform-cowork'));
}
async function checkWorkspaceFolders() {
  const roots=['client','archive'].map(parent=>path.join(process.env.COWORK_APP_DATA_DIR,parent,'docs'));
  for(const folder of roots) {
    await fs.mkdir(folder,{recursive:true});
    await fs.writeFile(path.join(folder,'README.md'),'# '+path.basename(path.dirname(folder)));
  }
  command('add-project');
  await until('!!document.querySelector(".project-folder-add")');
  await fill('.project-dialog input','bad/name');
  await clickText('.project-dialog button','创建项目');
  await until('document.querySelector(".project-dialog [role=alert]")?.textContent.includes("项目名称")');
  await fill('.project-dialog input','跨目录文档');
  await until('!document.querySelector(".project-dialog [role=alert]")');
  selectedFolder=[roots[0].split(path.sep).join('/'),roots[1]];
  await clickText('.project-dialog button','添加文件夹…');
  await until('document.querySelectorAll(".project-directory-row").length===2');
  await fs.rename(roots[0],roots[0]+'-offline');
  await clickText('.project-dialog button','创建项目');
  await until('!!document.querySelector(".project-directory-row [role=alert]")');
  await fill('.project-dialog input','跨目录项目');
  assert.equal(await read('document.querySelector(".project-directory-row")?.textContent.includes("重选")'),true);
  await snap('project-folder-reselect','.project-dialog');
  await fs.rename(roots[0]+'-offline',roots[0]);
  selectedFolder=roots[0];
  await clickText('.project-directory-row button','重选');
  await until('!document.querySelector(".project-directory-row [role=alert]")');
  await fs.rename(roots[1],roots[1]+'-offline');
  await clickText('.project-dialog button','创建项目');
  await until('!!document.querySelectorAll(".project-directory-row")[1].querySelector("[role=alert]")');
  await fs.rename(roots[1]+'-offline',roots[1]);
  selectedFolder=roots[1];
  await clickText('.project-directory-row button','重选');
  await until('!document.querySelector(".project-directory-row [role=alert]")');
  await clickText('.project-dialog button','创建项目');
  await until('document.querySelector(".home-project-trigger")?.textContent==="跨目录项目"');
  const cid=(await rpc('app.bootstrap')).last_conversation;
  const messages=[{id:'folder-list-example',role:'user',content:'查看工作目录'}];
  snapshots.set(cid,{messages,render_messages:messages,has_messages:true});
  window.webContents.send('cowork:events',[{event:'conversation_changed',conversation_id:cid}]);
  await until('!!document.querySelector(".composer-folders summary")');
  await read('document.querySelector(".composer-folders summary").click()');
  await until('!!document.querySelector(".composer-folders[open]")');
  await read('document.querySelector(".composer-shell textarea").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}))');
  await until('!document.querySelector(".composer-folders[open]")');
  await read('document.querySelector(".composer-folders summary").click()');
  await read('document.body.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await until('!document.querySelector(".composer-folders[open]") && document.activeElement===document.querySelector(".composer-folders summary")');
  await read('document.querySelector(".chat-header-tools [aria-label=工作区]").click()');
  await until('!!document.querySelector("[aria-label=工作区文件]")');
  await read('document.querySelector("[aria-label=工作区文件]").click()');
  await until('document.querySelectorAll(".workspace-folder").length===2');
  await until('!!document.querySelector(".file-navigator.pinned")');
  await read('document.querySelectorAll(".workspace-folder > button")[1].click()');
  await until('document.querySelectorAll(".workspace-folder-children .file-row").length===2');
  for(const index of roots.keys()) {
    await read('document.querySelectorAll(".workspace-folder-children .file-row")['+index+'].click()');
    await until('!!document.querySelector(".workspace-tab.active") && document.querySelector(".workspace-tab.active").textContent.includes("README.md")');
    await until('document.querySelectorAll(".workspace-tab [role=tab]").length>='+String(index+1));
  }
  await until('[...document.querySelectorAll(".workspace-tab [role=tab]")].some(tab=>tab.textContent==="archive/docs/README.md")');
  assert.equal(await read('[...document.querySelectorAll(".workspace-tab [role=tab]")].some(tab=>tab.textContent==="client/docs/README.md")'),true);
  await snap('multi-folder-workspace','.workspace');
  await read('document.querySelector("[aria-label=全部标签页]").click()');
  await fill('.navigator-search input','client/docs');
  await until('document.querySelectorAll(".navigator-tab").length===1');
  await read('document.querySelector(".navigator-tab").click()');
  await until('document.querySelector(".navigator-tab[aria-current]")?.textContent==="client/docs/README.md"');
  await read('document.querySelector("[aria-label=工作区文件]").click()');
  await until('document.querySelectorAll(".workspace-folder-children .file-row").length===2');
}
async function finish(code){clearTimeout(deadline);try{await backend.stop();backend.detach();}catch(error){console.error(error);}window?.destroy();app.exit(code);}
app.once('browser-window-created',(_event,win)=>{
  window=win;win.webContents.on('console-message',details=>{if(details.level==='error')errors.push(details.message);});
  win.webContents.once('did-finish-load',()=>void run().then(()=>finish(0)).catch(async error=>{console.error(error.stack,errors);await snap('failure');await finish(1);}));
});
async function checkTaskNotifications(){
  let focused=true;
  window.isVisible=()=>true;window.isMinimized=()=>false;window.isFocused=()=>focused;
  const create=async(title)=>{
    const chat=await rpc('conversation.create');
    await rpc('conversation.rename',{conversation_id:chat.id,title});
    return chat.id;
  };
  const a=await create('整理本周会议记录'),b=await create('多工作区项目方案评估与设计');
  const row=label=>`[...document.querySelectorAll('.history-select')].find(el=>el.textContent.includes(${JSON.stringify(label)}))`;
  const first=row('整理本周会议记录'),second=row('多工作区项目方案评估与设计');
  const send=event=>window.webContents.send('cowork:events',[event]);
  function runtime(type,runId,status,data){
    const run={id:runId,conversation_id:b,message_id:'prompt',status,error:status==='failed'?'测试异常':'',created_at:5,updated_at:6};
    runs.set(b,run);
    send({event:'runtime',conversation_id:b,run_id:runId,run,data:{type,run_id:runId,data}});
  }
  const messages=[
    {id:'prompt',role:'user',content:'请评估多工作区项目方案。',meta:{turn_id:'finished'}},
    {id:'result',role:'assistant',content:'建议按项目分别保存工作目录。\n\n'.repeat(85),meta:{turn_id:'finished'}},
  ];
  const meeting=[{id:'meeting',role:'user',content:'整理本周会议记录。'}];
  snapshots.set(a,{messages:meeting,render_messages:meeting,has_messages:true});
  snapshots.set(b,{messages,render_messages:messages,has_messages:true});
  send({event:'conversation_list_changed'});
  await until('Boolean('+first+' && '+second+')');
  await read(first+'.click()');
  await until('document.querySelector(".title-button")?.textContent==="整理本周会议记录" && !!document.querySelector("[aria-label=消息输入]")');
  await fill('[aria-label="消息输入"]','继续整理会议决定');
  focused=false;
  runtime('final','finished','completed');
  await until(second+'.querySelector(".completion-dot") !== null');
  assert.equal(taskBanners.length,1);
  assert.equal(taskBanners[0].options.title,'多工作区项目方案评估与设计');
  runtime('final','finished','completed');
  focused=true;window.emit('focus');
  await snap('task-completion-sidebar','.sidebar [aria-label="最近"]',0);
  assert.ok(await read(second+'.querySelector(".completion-dot") !== null'));
  assert.equal(await read(second+'.querySelector(".history-time")'),null);
  const completionTitle=await read(second+'.querySelector(".completion-dot").title');
  taskBanners[0].emit('close',{reason:'timedOut'});
  taskBanners[0].emit('click');
  await until('document.querySelector(".title-button")?.textContent==="多工作区项目方案评估与设计" && !!document.getElementById("message-result")');
  await until(second+'.querySelector(".completion-dot") === null');
  const updated=await read(second+'.querySelector(".history-time").title');
  assert.ok(updated && completionTitle.includes(updated));
  await until('Math.abs(document.getElementById("message-result").getBoundingClientRect().top-document.querySelector(".message-scroll").getBoundingClientRect().top)<10');
  focused=false;
  runtime('final','second-run','completed');
  await until(second+'.querySelector(".completion-dot") !== null');
  focused=true;window.emit('focus');
  await until(second+'.querySelector(".completion-dot") === null');
  assert.ok(taskBanners[1].closed);
  await read('document.querySelector(".chat-header-tools [aria-label=工作区]").click()');
  await until('!!document.querySelector("[title=展开工作区]")');
  await read('document.querySelector("[title=展开工作区]").click()');
  await until('getComputedStyle(document.querySelector(".conversation")).display==="none"');
  runtime('final','covered-result','completed');
  await until(second+'.querySelector(".completion-dot") !== null');
  await read('document.querySelector("[title=恢复分栏]").click()');
  await until(second+'.querySelector(".completion-dot") === null');
  await read(first+'.click()');
  await until('document.querySelector("[aria-label=消息输入]")?.value==="继续整理会议决定"');
  runtime('final','foreground-result','completed');
  await until(second+'.querySelector(".completion-dot") !== null');
  await rpc('settings.theme',{theme:'dark'});
  await until('document.documentElement.dataset.theme==="dark"');
  await snap('task-completion-sidebar-dark','.sidebar [aria-label="最近"]',0);
  assert.equal(await read(`getComputedStyle((${second}).querySelector('.completion-dot')).width`),'6px');
  const groupId=require('node:crypto').randomUUID().replaceAll('-','');
  await rpc('sidebar.create_group',{group_id:groupId,name:'产品评审',entry:{kind:'chat',id:b}});
  const group=`document.querySelector('[data-sidebar-group="${groupId}"] > button')`;
  await until(group+'?.querySelector(".completion-dot") != null');
  await read(group+'.click()');
  await until(second+'?.querySelector(".completion-dot") != null');
  runtime('turn_started','next-run','running');
  await until(second+'.querySelector(".completion-dot") === null');
  focused=false;
  runtime('interaction_request','next-run','running',{kind:'approval',request_id:'approval'});
  send({event:'run_error',conversation_id:b,run_id:'next-run',error:'测试异常'});
  runtime('final','next-run','failed');
  await wait(()=>taskBanners.length===4);
  assert.deepEqual(taskBanners.map(item=>item.options.body),['任务已完成','任务已完成','需要你确认后继续','这次任务未完成']);
  const notify=(conversationId,runId,kind)=>rpc('task.notify',{conversationId,runId,kind,title:'测试任务'});
  await notify(b,'older','completed');
  await notify(b,'newer','completed');
  await notify(b,'running-again','started'); // The blue dot is gone, but both banners still exist.
  await notify(a,'other-chat','completed');
  const [, ,approval,failure,older,newer,other]=taskBanners;
  await read(second+'.click()');
  await until('!!document.querySelector(".run-error details")');
  focused=true;window.emit('focus');
  await wait(()=>older.closed && newer.closed);
  assert.ok(!approval.closed && !failure.closed && !other.closed);
  send({event:'runtime',conversation_id:b,run_id:'next-run',
    data:{type:'interaction_finished',run_id:'next-run',data:{request_id:'approval'}}});
  await wait(()=>approval.closed);
  assert.ok(!failure.closed);
  await read('document.querySelector(".run-error summary").click()');
  await wait(()=>failure.closed);

  focused=false;
  await notify(a,'native-error','completed');
  taskBanners.at(-1).emit('failed',{},'native delivery error');
  const originalShow=TestNotification.prototype.show;
  TestNotification.prototype.show=()=>{throw Error('synchronous show error');};
  try {await notify(a,'show-error','completed');}
  finally {TestNotification.prototype.show=originalShow;}
  const logFile=path.join(process.env.COWORK_APP_DATA_DIR,'logs','task-notifications.log');
  let log='';
  for(let i=0;i<100;i++){
    log=await fs.readFile(logFile,'utf8').catch(()=>'');
    if(log.includes('synchronous show error') && log.includes('native delivery error')) break;
    await delay(20);
  }
  const logged=log.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
  assert.ok(logged.some(row=>row.stage==='show' && row.runId==='show-error' && row.conversationId===a));
  assert.ok(logged.some(row=>row.stage==='delivery' && row.runId==='native-error' && row.conversationId===a));
  assert.ok(!log.includes('测试任务'));
  const count=taskBanners.length, isDestroyed=window.isDestroyed, isVisible=window.isVisible, isMinimized=window.isMinimized;
  window.isDestroyed=()=>true;
  window.isVisible=window.isMinimized=()=>{throw Error('destroyed window was accessed');};
  try {
    await notify(a,'during-exit','completed');
    other.emit('click');
    assert.equal(taskBanners.length,count);
  } finally {window.isDestroyed=isDestroyed;window.isVisible=isVisible;window.isMinimized=isMinimized;}
}
async function checkModelListScroll() {
  for (let index = 0; index < 16; index++) {
    await rpc('settings.save_model', {channel_id:'scroll-service-' + index, name:'服务 ' + index,
      model_id:'scroll-model-' + index, model_name:'model-' + index, base_url:'http://127.0.0.1:1/v1'});
  }
  await rpc('settings.select_model', {model_id:'scroll-model-15'});
  await clickText('.settings-nav button','模型与服务');
  await until('document.querySelector(".model-row[aria-current=true]")?.textContent.includes("model-15")');
  const positions = () => read(`['.sidebar-utilities > button','.settings-toolstrip','.settings-nav'].map(
    selector => document.querySelector(selector).getBoundingClientRect().bottom)`);
  const fixed = await positions();
  const range = await read(`(() => {
    const pane = document.querySelector('.settings-content');
    pane.scrollTop = pane.scrollHeight;
    return pane.scrollTop;
  })()`);
  assert.ok(range > 0);
  await snap('settings-model-list-bottom');
  const documentHeight = await read('({content:document.scrollingElement.scrollHeight, viewport:document.documentElement.clientHeight, top:document.scrollingElement.scrollTop})');
  assert.equal(documentHeight.content,documentHeight.viewport,JSON.stringify(documentHeight));
  assert.equal(documentHeight.top,0);
  assert.deepEqual(await positions(),fixed);
  assert.ok(fixed[0] > 0 && fixed[0] <= documentHeight.viewport);
  const menu = await read(`(() => {
    const button = [...document.querySelectorAll('.model-service-menu > button')].at(-1);
    const box = button.getBoundingClientRect();
    return {x:Math.floor(box.x+box.width/2),y:Math.floor(box.y+box.height/2)};
  })()`);
  for (const type of ['mousePressed','mouseReleased'])
    await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,...menu,button:'left',clickCount:1});
  await until('!!document.querySelector(".model-service-menu-items button")');
  assert.ok(await read(`(() => {
    const button = document.querySelector('.model-service-menu-items button'), box = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
  })()`));
  await clickText('.settings-nav button','外观与阅读');
}
async function checkQuickAppearance() {
  const entry='.account-menu button[aria-haspopup=menu]';
  const draft='请帮我整理这份会议记录，列出待办事项。';
  const before=await rpc('themes.list');
  const key=value=>read(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:${JSON.stringify(value)},bubbles:true,cancelable:true}))`);
  const open=async()=>{
    // Resizing closes transient menus. Let Chromium deliver the new viewport before opening.
    await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
    await read('document.querySelector(".identity-trigger").click()');
    await until(`document.querySelector('${entry} small')?.textContent`);
  };
  window.setSize(1040,720);
  await until('!!document.querySelector(".composer textarea") && innerWidth<=1040');
  await fill('.composer textarea',draft);
  await open();
  const point=await read(`(()=>{const b=document.querySelector('${entry}');const r=b.getBoundingClientRect();
    return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  await until('!!document.querySelector(".quick-themes button[aria-checked=true]")');
  assert.ok(await read(`(()=>{const b=document.querySelector('${entry}'),a=b.parentElement.getBoundingClientRect(),
    s=document.querySelector('.sidebar-appearance').getBoundingClientRect();
    return b.nextElementSibling.dataset.route==='settings' && s.left>=a.right && s.right<=innerWidth && s.top>=0 && Math.abs(s.bottom-a.bottom)<2})()`));
  assert.equal((await rpc('themes.list')).active,before.active);
  settingsProbe=async method=>{if(method==='themes.activate'){settingsProbe=null;throw Error('测试主题写入失败');}};
  await clickText('.quick-themes button','暖纸');
  await until('document.querySelector(".sidebar-appearance [role=alert]")?.textContent.includes("测试主题写入失败")');
  assert.equal((await rpc('themes.list')).active,before.active);
  await clickText('.sidebar-appearance button','重试');
  await until(`document.querySelector('${entry} small').textContent==='暖纸' && document.querySelector('.quick-themes [aria-checked=true]').textContent==='暖纸'`);
  assert.equal((await rpc('themes.resolve')).id,'builtin_paper');
  await read('document.activeElement.blur()');
  await snap('account-appearance');
  await clickText('.quick-modes button','深色');
  await until('document.documentElement.dataset.theme==="dark"');
  await read('document.querySelector(".quick-scale [aria-label=增大字号]").click()');
  await until('document.querySelector(".quick-scale output").textContent==="110%" && document.documentElement.style.getPropertyValue("--font-scale")==="1.1"');
  const saved=await rpc('themes.list');
  assert.equal(saved.active,'builtin_paper');
  assert.equal(saved.appearance.mode,'dark');
  assert.equal(saved.appearance.reading.font_scale,1.1);
  assert.equal(await read('document.querySelector(".composer textarea").value'),draft);
  await read('document.querySelector(".quick-appearance-more").click()');
  await until('document.querySelector(".appearance-page select[aria-label=字号缩放]")?.value==="1.1"');
  assert.ok(await read('document.querySelector(".appearance-design").textContent.includes("暖纸")'));
  await read('document.querySelector(".back-link").click()');
  await until('!!document.querySelector(".composer textarea")');
  assert.equal(await read('document.querySelector(".composer textarea").value'),draft);
  await fill('.composer textarea','');
  window.setSize(850,660);
  for (const zoom of [1.25,1.75,2]) {
    window.webContents.setZoomFactor(zoom);
    await until('Math.abs(innerWidth-'+Math.round(window.getContentSize()[0]/zoom)+')<=2');
    await open();
    await read(`document.querySelector('${entry}').focus()`);
    await key('ArrowRight');
    await until('document.activeElement.matches(".quick-themes button[aria-checked=true]")');
    const layout=await read(`(()=>{const p=document.querySelector('.sidebar-appearance'),a=document.querySelector('.account-menu');
      const r=document.activeElement.getBoundingClientRect(),outer=a.getBoundingClientRect(),inner=p.getBoundingClientRect();
      return {inline:a.contains(p),separate:inner.left>=outer.right && inner.right<=innerWidth,
        fits:r.top>=0 && r.bottom<=innerHeight && p.scrollWidth<=p.clientWidth+1 && a.scrollWidth<=a.clientWidth+1}})()`);
    assert.ok(layout.fits && (zoom===2 ? layout.inline : layout.separate),JSON.stringify({zoom,layout}));
    await snap('account-appearance-dark-'+zoom);
    if (zoom===2) {
      await read('document.querySelector(".quick-themes button").focus()');
      await key('ArrowUp');
      await until('document.activeElement.matches(".quick-appearance-more")');
      assert.ok(await read('document.activeElement.getBoundingClientRect().bottom<=innerHeight'));
    }
    await key('Escape');
    await until(`document.activeElement.matches('${entry}') && !document.querySelector('.sidebar-appearance')`);
    await key('Escape');
    await until('document.activeElement.matches(".identity-trigger") && !document.querySelector(".account-menu")');
  }
  window.webContents.setZoomFactor(1);
  window.setSize(1390,900);
  await rpc('themes.activate',{id:before.active});
  await rpc('themes.appearance',{value:before.appearance});
  await until('innerWidth>1100 && document.documentElement.dataset.theme==="light"');
}
async function checkSettings() {
  // A hidden offscreen window otherwise updates activeElement without dispatching focusin.
  window.webContents.debugger.attach('1.3');
  await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  await checkQuickAppearance();
  await openAccountMenu('settings');
  window.setSize(1390,900);
  await until('document.querySelector(".appearance-design") && document.querySelector(".settings-nav").offsetWidth>0');
  assert.deepEqual(await read('[...document.querySelectorAll(".settings-nav button")].map(el=>el.textContent.trim())'),
    ['外观与阅读','回答偏好','长期记忆','执行引擎','模型与服务','管理连接','扩展管理','消息连接','文件与存储','常用文本','诊断与日志','更新与关于']);
  await snap('settings-overview');
  await checkModelListScroll();
  for(const width of [799,800]) {
    await read('document.querySelector(".settings-shell").style.width='+JSON.stringify(width+'px'));
    assert.equal(await read('document.querySelector(".settings-shell").clientWidth'),width);
    assert.equal(await read('document.querySelector(".settings-nav").offsetWidth>0'),width===800);
  }
  await read('document.querySelector(".settings-shell").style.removeProperty("width")');
  async function search(term) {
    await fill('.settings-search input',term);
    await until('!!document.querySelector(".settings-results [role=option]")');
    await read('document.querySelector(".settings-results [role=option]").click()');
  }
  await fill('.settings-search input','日常');
  assert.deepEqual(await read('[...document.querySelectorAll(".settings-results [role=option] span")].map(el=>el.textContent)'),['外观与阅读','回答偏好','长期记忆']);
  await snap('settings-group-search','.settings-shell',0);
  assert.ok(await read(`(() => {
    const inline = document.documentElement.style;
    const keys = ['--management-line','--settings-nav-selected'];
    const saved = keys.map(key => inline.getPropertyValue(key));
    try {
      keys.forEach(key => inline.removeProperty(key));
      const root = getComputedStyle(document.documentElement);
      const line = getComputedStyle(document.querySelector('.settings-shell')).getPropertyValue('--line');
      const hover = getComputedStyle(document.querySelector('.settings-nav')).getPropertyValue('--hover');
      return !!line.trim() && !!hover.trim() && line===root.getPropertyValue('--line') && hover===root.getPropertyValue('--hover');
    } finally { keys.forEach((key,i) => inline.setProperty(key,saved[i])); }
  })()`));
  await search('DSH');
  await until('!!document.querySelector("[data-setting-anchor=execution_engine] input:checked")');
  assert.equal(await read('document.querySelector(".settings-nav [aria-current=page]").textContent.trim()'),'执行引擎');
  await search('深色 主题');
  await until('document.activeElement.closest("[data-setting-anchor]")?.dataset.settingAnchor==="mode"');

  let storageReads=0, releaseStorage;
  settingsProbe=async (method,p)=>{
    if(method!=='settings.page' || p.page!=='storage') return;
    if(++storageReads===1) throw Error('测试目录读取失败');
    await new Promise(resolve=>{releaseStorage=resolve;});
  };
  await search('存储 工作目录');
  await until('!!document.querySelector("[data-setting-retry]")');
  await read('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Tab",bubbles:true}));document.querySelector("[data-setting-retry]").focus()');
  await read('document.activeElement.click()');
  await wait(()=>Boolean(releaseStorage));releaseStorage();
  await until('document.activeElement?.closest("[data-setting-anchor]")?.dataset.settingAnchor==="default_workspace"');
  await search('字号缩放');
  await until('document.activeElement?.getAttribute("aria-label")==="字号缩放"');
  releaseStorage=null;
  await search('默认工作区');
  await wait(()=>Boolean(releaseStorage));
  await fill('.settings-search input','日常');
  releaseStorage();settingsProbe=null;
  await until('!!document.querySelector("[data-setting-anchor=default_workspace] input")');
  assert.equal(await read('document.activeElement?.getAttribute("aria-label")'),'搜索设置项');

  // The editor preserves text across navigation and failed saves.
  async function openVariable() {
    await search('添加文本');
    await until('document.activeElement?.dataset.settingAnchor==="add_variable"');
    await read('document.activeElement.click()');
    await until('document.querySelector(".settings-content h2")?.textContent==="添加文本"');
  }
  async function leaveVariable() {
    await search('字号缩放');
    await until('!!document.querySelector("dialog[open]")');
    await clickText('dialog[open] button','离开');
    await until('!!document.querySelector(".appearance-page")');
  }
  const variableContent='.settings-content .form-grid textarea';
  await openVariable();
  await fill('.settings-content .form-grid input','test-variable');
  await fill(variableContent,'正文草稿');
  await leaveVariable();
  await openVariable();
  assert.equal(await read('document.querySelector('+JSON.stringify(variableContent)+').value'),'正文草稿');
  assert.equal(await read('document.querySelector(".settings-content .form-grid select")===null'),true);
  let finishSave;
  settingsProbe=async method=>{
    if(method==='variables.save') {
      await new Promise(resolve=>{finishSave=resolve;});
      throw Error('测试保存失败');
    }
  };
  await clickText('.settings-content form button','保存');
  await wait(()=>Boolean(finishSave));
  await clickText('.settings-nav button','外观与阅读');
  await until('document.querySelector(".settings-content [role=status]")?.textContent.includes("文本正在保存")');
  finishSave();settingsProbe=null;
  await until('document.querySelector(".settings-content [role=alert]")?.textContent.includes("测试保存失败")');
  await leaveVariable();
  await openVariable();
  assert.equal(await read('document.querySelector('+JSON.stringify(variableContent)+').value'),'正文草稿');
  await leaveVariable();
  const selectScale=value=>read('(()=>{const s=document.querySelector("[aria-label=字号缩放]");s.value='+JSON.stringify(value)+';s.dispatchEvent(new Event("change",{bubbles:true}));})()');
  await rpc('settings.theme',{theme:'dark'});
  await selectScale('1.2');
  await until('document.querySelector("[aria-label=字号缩放]").value==="1.2"');
  assert.equal((await rpc('themes.list')).appearance.mode,'dark');
  await selectScale('1.5');
  await until('document.querySelector(".appearance-setting [role=alert]")?.textContent.includes("字号写入失败")');
  assert.equal((await rpc('themes.list')).appearance.reading.font_scale,1.2);
  let fontCalls=0, releaseFonts;
  settingsProbe=async method=>{
    if(method==='themes.fonts'){fontCalls++;await new Promise(resolve=>{releaseFonts=resolve;});}
  };
  await search('代码字体');
  await until('document.activeElement?.getAttribute("aria-label")==="代码字体"');
  await until('document.querySelector(".appearance-controls [role=status]")?.textContent.includes("正在读取字体")');
  await read('document.querySelector(".appearance-controls details").open=false');
  await read('document.querySelector(".appearance-controls details").open=true');
  await wait(()=>Boolean(releaseFonts));releaseFonts();settingsProbe=null;
  await until('!document.querySelector(".appearance-controls [role=status]")');
  assert.equal(fontCalls,1);
  await rpc('themes.appearance',{value:{mode:'light',reading:{}}});
  await search('API Key');
  await until('document.activeElement?.textContent==="填写 API Key"');
  await read('document.activeElement.click()');
  await until('!!document.querySelector("input[data-setting-anchor=api_key]")');
  await fill('input[data-setting-anchor=api_key]','test-draft');
  let releaseModels;
  settingsProbe=async method=>{
    if(method==='models.discover') {
      await new Promise(resolve=>{releaseModels=resolve;});
      throw Error('测试获取模型失败');
    }
  };
  await clickText('.settings-content button','获取模型');
  await wait(()=>Boolean(releaseModels));
  await clickText('.settings-nav button','外观与阅读');
  await until('document.querySelector(".settings-content [role=status]")?.textContent.includes("正在处理模型服务")');
  releaseModels();settingsProbe=null;
  await until('document.querySelector(".settings-content [role=alert]")?.textContent.includes("测试获取模型失败")');
  await search('API Key');
  assert.ok(await read('document.activeElement?.value==="test-draft"'));
  await search('默认工作区');
  await until('document.body.innerText.includes("API Key 不写入草稿")');
  await clickText('button','继续编辑');
  assert.ok(await read('document.querySelector("input[data-setting-anchor=api_key]").value==="test-draft"'));
  await search('导出日志');
  await until('document.body.innerText.includes("API Key 不写入草稿")');
  await clickText('[role=dialog] button, dialog button','返回');
  await until('document.activeElement?.textContent.includes("导出日志")');
  await clickText('.settings-diagnostics button','查看日志');
  await until('!!document.querySelector(".settings-detail")');
  await clickText('.settings-diagnostics header button','后台操作');
  await until('!!document.querySelector(".jobs-toolbar")');
  await until('!document.querySelector(".jobs-toolbar button:disabled")');
  const firstJob=await read('!!document.querySelector(".job-history summary")');
  if(firstJob) await read('document.querySelector(".job-history summary").click()');
  await snap('background-jobs');
  await clickText('.settings-diagnostics header button','运行日志');
  assert.ok(await read('document.querySelector(".settings-detail").getBoundingClientRect().height>0'));
  await search('API Key');
  await until('document.activeElement?.textContent==="填写 API Key"');
  await read('document.activeElement.click()');
  await until('!!document.querySelector("input[data-setting-anchor=api_key]")');
  assert.equal(await read('document.querySelector("input[data-setting-anchor=api_key]").value'),'');
  await search('账号登录');
  await until('document.activeElement?.textContent==="账号登录"');
  await read('document.activeElement.click()');
  await fill('.settings-content input[type=url]','https://example.test');
  await search('字号缩放');
  await until('document.body.innerText.includes("结束本次账号添加？")');
  await clickText('[role=dialog] button, dialog button','继续办理');
  await until('document.activeElement===document.querySelector(".settings-content input[type=url]")');
  assert.equal(await read('document.activeElement.value'),'https://example.test');
  await search('字号缩放');
  await clickText('[role=dialog] button, dialog button','离开');
  await until('!!document.querySelector(".appearance-design")');
  window.setSize(980,780);
  for(const zoom of [1.25,1.5]) {
    window.webContents.setZoomFactor(zoom);
    await until('document.querySelector(".settings-compact select").offsetWidth>0 && !document.querySelector(".settings-nav").offsetWidth');
    assert.ok(await read('document.querySelector(".settings-content").scrollWidth<=document.querySelector(".settings-content").clientWidth+1'));
  }
  await read('document.activeElement.blur();document.getAnimations().forEach(a=>a.finish())');
  await snap('settings-narrow');
  window.webContents.setZoomFactor(1);
  window.setSize(1390,650);
  assert.equal(await read('Array.from(document.querySelectorAll(".settings-nav button")).some(b=>b.textContent==="数据安全")'),false);
  for (const old of ['jobs','logs']) {
    await read('localStorage.setItem("management:tab:settings",'+JSON.stringify(old)+')');
    window.webContents.reload();
    await until('!!document.querySelector(".sidebar-utilities button")');
    await openAccountMenu('settings');
    await until('document.querySelector(".settings-diagnostics header [aria-pressed=true]")?.textContent==='+JSON.stringify(old==='jobs'?'后台操作':'运行日志'));
  }
}
async function checkSidebarRuns(){
  const group_id=require('node:crypto').randomUUID().replaceAll('-','');
  await rpc('sidebar.create_group',{name:'工作杂项',group_id});
  const member=await rpc('conversation.create');
  await rpc('conversation.rename',{conversation_id:member.id,title:'会议纪要'});
  await rpc('sidebar.move',{entry:{kind:'chat',id:member.id},group_id});
  for(const title of ['整理客户反馈','本周上线安排','产品侧栏讨论','评审清单','工作周报']){
    const chat=await rpc('conversation.create');await rpc('conversation.rename',{conversation_id:chat.id,title});
  }
  window.setSize(1160,760);
  const task=await rpc('favorites.save',{value:{name:'TeleAgent 云电脑保活',prompt:'检查云桌面连接',schedule:{enabled:false,schedule_type:'interval',interval_minutes:5}}});
  const brief=await rpc('favorites.save',{value:{name:'每日工作早报',prompt:'汇总今日待办',schedule:{enabled:false,schedule_type:'daily',time_of_day:'09:00'}}});
  const scheduled=await rpc('conversation.create',{scheduled_run:{history_id:'keepalive',run_id:'fixture-run'}});
  const stamp=new Date(2026,11,4,14,46).getTime()/1000;
  historyRows=[0,1,2,3].map(i=>({id:'run'+i,favorite_id:task.id,favorite_name:task.name,
    started_at:stamp-i*300,status:i?'completed':'error',session_id:scheduled.id,issue:!i,error:i?'':'云桌面连接超时'}));
  historyRows.push({id:'brief',favorite_id:brief.id,favorite_name:brief.name,started_at:stamp-20760,status:'completed',session_id:scheduled.id});
  await clickText('.sidebar-destinations button','常用任务');
  await until('document.querySelectorAll(".automation-row").length===2');
  await snap('tasks-with-history','.management-layout',0);
  await clickText('.management-content button','新建');
  await fill('.detail-form input[required]','股票分析');
  await fill('.detail-form textarea','分析');
  await read('document.querySelector(".detail-form textarea").setSelectionRange(2,2)');
  for(const field of ['股票名称','时间范围']){
    await clickText('.task-fields-picker button','插入填写项');
    await fill('[aria-label=填写项名称]',field);
    await clickText('.task-fields-picker button','插入');
  }
  await clickText('.detail-form .form-actions button','保存');
  await until('document.querySelectorAll(".automation-row").length===3 && [...document.querySelectorAll(".automation-row button:enabled")].some(b=>b.textContent.trim()==="填写并运行")');
  await clickText('.automation-row button:enabled','填写并运行');
  await until('document.querySelectorAll("dialog.reusable-task input").length===2');
  assert.equal(await read('document.querySelector("dialog.reusable-task .primary").disabled'),true);
  await fill('dialog.reusable-task label:first-child input','贵州茅台');
  await fill('dialog.reusable-task label:last-child input','最近 30 天');
  assert.equal(await read('document.querySelector("dialog.reusable-task .primary").disabled'),false);
  await snap('task-inputs');
  await clickText('dialog.reusable-task button','取消');
  await clickText('.management-nav button','运行记录');
  await until('document.querySelectorAll(".run-record").length===4');
  await snap('schedule-history');
  await read('document.querySelector(".batch-toggle").click()');
  await read('Array.from(document.querySelectorAll(".batch-chat input")).forEach(box=>box.click())');
  assert.equal(await read('document.querySelectorAll(".sidebar-destinations button").length'),3);
  await snap('sidebar-batch');
  await read('document.querySelector(".batch-actions .primary").click()');
  await clickText('.sidebar-context-menu button','工作杂项');
  await until('document.querySelector(".sidebar-group-heading small")?.textContent==="6"');
  await clickText('.batch-feedback button','撤销');
  await until('document.querySelector(".sidebar-group-heading small")?.textContent==="1"');
  await clickText('.run-history header button','仅异常');
  await until('document.querySelectorAll(".run-record").length===1');
  await read('document.querySelector(".run-record").click()');
  await until('document.querySelector(".header-title").textContent.includes("加入侧栏")');
  assert.equal((await rpc('conversation.list')).some(chat=>chat.id===scheduled.id),false);
  await clickText('.header-title button','加入侧栏');
  await until('!document.querySelector(".header-title").textContent.includes("加入侧栏")');
  await clickText('.header-title button','返回运行记录');
  await until('document.querySelectorAll(".run-record").length===1');
  await clickText('.run-history header button','全部');
  await rpc('settings.theme',{theme:'dark'});
  window.setSize(820,650);window.webContents.setZoomFactor(1.25);
  await until('document.documentElement.dataset.theme==="dark"');
  assert.ok(await read('document.querySelector(".management-content").scrollWidth<=document.querySelector(".management-content").clientWidth+1'));
  await snap('schedule-history-narrow-dark');
  await read('document.querySelector("[aria-label=返回常用任务]").click()');
  await until('document.querySelectorAll(".automation-row").length===3');
  historyRows.push(...Array.from({length:18},(_,i)=>({...historyRows[0],id:'older-'+i,started_at:stamp-3600-i*300})));
  await read('Array.from(document.querySelectorAll(".automation-row")).find(row=>row.textContent.includes("TeleAgent")).querySelector(".automation-actions .text-link").click()');
  await until('document.querySelector(".run-history") && !document.querySelector(".run-history").textContent.includes("每日工作早报") && document.querySelectorAll(".run-record").length>10');
  await clickText('.run-history header button','仅异常');
  await until('document.querySelectorAll(".run-record").length===19');
  const position=await read('document.querySelector(".management-content").scrollTop=150; document.querySelector(".management-content").scrollTop');
  assert.ok(position>0);
  await read('document.querySelectorAll(".run-record")[5].click()');
  await until('document.querySelector(".header-title").textContent.includes("返回运行记录")');
  await clickText('.header-title button','返回运行记录');
  await until('document.querySelectorAll(".run-record").length===19 && document.querySelector(".management-content").scrollTop==='+position);
  await read('document.querySelector("[aria-label=返回常用任务]").click()');
  await until('!!document.querySelector(".automation-row")');
  await clickText('.management-nav button','运行记录');
  await until('document.querySelector(".run-history")?.textContent.includes("每日工作早报") && document.querySelector(".run-history [aria-pressed=true]").textContent==="全部"');

  await read('document.querySelector(".batch-toggle").click()');
  await read('Array.from(document.querySelectorAll(".batch-chat input")).slice(0,2).forEach(box=>box.click())');
  const name=await read('document.querySelector(".batch-chat:has(:checked) span").textContent');
  const removed=(await rpc('conversation.list')).find(c=>c.title===name);
  await rpc('conversation.pin',{conversation_id:removed.id,pinned:true});
  await until('document.querySelector(".batch-actions .primary")?.textContent.includes("（1）")');
  await read('document.querySelector(".batch-actions .primary").click()');
  await clickText('.sidebar-context-menu button','工作杂项');
  await until('document.querySelector(".sidebar-group-heading small")?.textContent==="2"');
  const nextGroup = require('node:crypto').randomUUID().replaceAll('-', '');
  await rpc('sidebar.create_group', {group_id: nextGroup, name: '待整理'});
  const heading = `[data-sidebar-group="${nextGroup}"]`;
  const row = selector => read('document.querySelector(' + JSON.stringify(heading + selector) + ').click()');
  await until('!!document.querySelector(' + JSON.stringify(heading) + ')');
  await row(' .row-more');
  await clickText('.sidebar-context-menu button', '重命名');
  await fill('.sidebar-group-form input', '本周工作');
  await read('document.querySelector(".sidebar-group-form").requestSubmit()');
  await until('!!document.querySelector("[title=本周工作]")');
  await row(' .row-more');
  await clickText('.sidebar-context-menu button', '上移');
  await until('document.querySelector(".sidebar-group-heading span").textContent==="本周工作"');
  await row(' > button:first-child');
  await clickText('.sidebar-group-members button', '添加聊天');
  await read('document.querySelector(".batch-chat input").click()');
  await clickText('.batch-actions .primary', '添加到「本周工作」（1）');
  await until('document.querySelector(".sidebar-user-group .history-row") && !document.querySelector(".batch-actions")');
  window.webContents.setZoomFactor(1);
  await rpc('settings.theme',{theme:'light'});
  await until('document.documentElement.dataset.theme!=="dark"');
  await row(' .row-more');
  await snap('sidebar-group-actions', '.sidebar-context-menu', 6);
  await clickText('.sidebar-context-menu button', '下移');
  await until('document.querySelector(".sidebar-group-heading span").textContent==="工作杂项"');
  await row(' .row-more');
  await clickText('.sidebar-context-menu button', '在组内新建聊天');
  await until('!!window.history.state?.conversationId && !!document.querySelector(".composer textarea")');
  const createdId = await read('window.history.state.conversationId');
  const layout = (await rpc('conversation.list', {sidebar: true})).sidebar.value;
  assert.equal(layout.chats[createdId], nextGroup);
  await fill('.composer textarea', '整理下周计划');
  await until('document.querySelector(' + JSON.stringify(heading) + ').parentElement.textContent.includes("整理下周计划")');
  await row(' .row-more');
  await clickText('.sidebar-context-menu button', '删除分组');
  await until('document.body.innerText.includes("组内项目和聊天都会保留。")');
  await clickText('dialog button', '取消');
  await row(' .row-more');
  await clickText('.sidebar-context-menu button', '删除分组');
  await clickText('dialog button', '删除分组');
  await until('!document.querySelector(' + JSON.stringify(heading) + ')');
  assert.equal(await read('document.querySelector(".composer textarea").value'), '整理下周计划');
  await rpc('sidebar.create_group', {group_id: nextGroup, name: '空组'});
  await until('!!document.querySelector(' + JSON.stringify(heading) + ')');
  await row(' .row-more');
  await clickText('.sidebar-context-menu button', '删除分组');
  await until('!document.querySelector(' + JSON.stringify(heading) + ')');

}
async function checkReadingPosition(){
  const {id}=await rpc('conversation.create');
  const base64=await read("(()=>{const c=document.createElement('canvas');c.width=320;c.height=200;c.getContext('2d').fillRect(30,20,260,160);return c.toDataURL().split(',')[1]})()");
  const image=await rpc('workspace.attach_data',{conversation_id:id,name:'示意图.png',base64});
  const messages=[
    {id:'image-question',role:'user',content:'请核对图片'},
    {id:'intro',role:'assistant',content:'我先查看参考材料。'},
    ...Array.from({length:15},(_,i)=>({id:'stage-'+i,role:'assistant',content:('第'+(i+1)+'部分，核对图片内容及说明。').repeat(24)})),
    {id:'check',role:'assistant',reasoning_content:'核对图中信息。\n\n'.repeat(10),content:'这里是需要核对的图片。',
      tool_calls:[{id:'view',function:{name:'view_image',arguments:'{}'}}]},
    {id:'result',role:'tool',tool_call_id:'view',result_obj:{content_parts:[{type:'input_image',...image}]}},
    {id:'conclusion',role:'assistant',content:'核对结果。'+'图片内容及说明。'.repeat(70)+'\n\n'+'进一步说明。\n\n'.repeat(60)},
  ];
  snapshots.set(id,{messages,render_messages:messages,has_messages:true,has_more:true,before:1,
    message_positions:Object.fromEntries(messages.map((m,i)=>[m.id,i]))});
  await rpc('conversation.rename',{conversation_id:id,title:'核对图片'});
  const select=async()=>{
    await until('[...document.querySelectorAll(".history-select > span")].some(el=>el.textContent==="核对图片")');
    await clickText('.history-select > span','核对图片');
    await until('!!document.querySelector("#message-conclusion")');
  };
  const frames=()=>read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))');
  const locate=async (selector,offset=-6)=>{
    await read("(()=>{const el=document.querySelector("+JSON.stringify(selector)+"),v=document.querySelector('.message-scroll');v.scrollTop+=el.getBoundingClientRect().top-v.getBoundingClientRect().top-("+offset+")})()");
    await frames();
  };
  const expectPosition=async(selector,action,expected=-6)=>{
    await frames();
    const offset=await read("document.querySelector("+JSON.stringify(selector)+").getBoundingClientRect().top-document.querySelector('.message-scroll').getBoundingClientRect().top");
    assert.ok(Math.abs(offset-expected)<=2,action+' moved '+selector+' to '+offset);
  };
  const stage='#message-check .stage-text p',tool='.viewed-images .process-tool',answer='#message-conclusion p';
  const toggle=()=>read("document.querySelector('.viewed-images .process-tool').click()");
  const size=window.getSize();
  await select();
  await read('document.querySelector(".process-summary").click()');
  await until('!!document.querySelector(".viewed-images")');
  await locate(stage);
  const reads=displayReads;
  await toggle();
  await until('document.querySelector(".viewed-images img")?.naturalWidth===320');
  await expectPosition(stage,'expand images');
  await read('document.querySelector(".viewed-images .image-attachment-open").click()');
  await until('document.querySelector(".chat-image-preview[open] img")?.naturalWidth===320');
  window.setSize(900,710);
  await until('innerWidth<=910');
  await expectPosition(stage,'resize with preview open');
  await read('document.querySelector(".chat-image-preview [aria-label=关闭预览]").click()');
  await until('!document.querySelector(".chat-image-preview")');
  await expectPosition(stage,'close preview');
  await snap('reading-images','.message-scroll',0);
  await toggle();
  await expectPosition(stage,'collapse images');
  await locate(tool);
  await toggle();
  await expectPosition(tool,'expand at tool heading');
  await locate(stage);
  await read('document.querySelector("#message-check .thinking summary").click()');
  await until('!!document.querySelector("#message-check .thinking[open] p")');
  await expectPosition(stage,'expand reasoning from the same message');
  await locate('.viewed-images',2);
  await read('document.querySelector("#message-check .thinking summary").click()');
  await until('!document.querySelector("#message-check .thinking[open]")');
  await expectPosition('.viewed-images','collapse reasoning above a gap between steps',2);
  await locate(answer);
  await toggle();
  await expectPosition(answer,'collapse images above the answer');
  const paragraph='#message-conclusion p:nth-child(2)';
  await locate(paragraph);
  window.webContents.setZoomFactor(1.25);
  await expectPosition(paragraph,'rewrap preceding paragraph in the same block');
  window.webContents.setZoomFactor(1);
  await expectPosition(paragraph,'restore zoom');
  assert.equal(displayReads,reads,'layout changes should not request history pages');
  await locate(stage);
  holdLatest=true;
  messages[0]={...messages[0],content:'请核对图片和说明'};
  window.webContents.send('cowork:events',[{event:'conversation_changed',conversation_id:id}]);
  await wait(()=>typeof holdLatest==='function');
  await locate(answer);
  holdLatest();holdLatest=undefined;
  await until('document.querySelector("#message-image-question").innerText.includes("图片和说明")');
  await expectPosition(answer,'scroll during an in-flight refresh');
  const switchAway=async()=>{
    await clickText('.history-select > span','一百轮历史');
    await until('!!document.querySelector("#message-100-a99")');
  };
  await switchAway();
  await select();
  await expectPosition(answer,'restore answer after switching conversations');
  await switchAway();
  const view=await rpc('view.get',{conversation_id:id});
  // Before scoped anchors the same block number appeared in every stage.
  snapshots.get(id).view={...view,readingAnchor:{id:'intro',source:'intro',position:1,block:0,offset:-6}};
  await select();
  await expectPosition(answer,'restore an ambiguous legacy block from its saved scroll position');
  delete snapshots.get(id).view;
  const beforeCollapse=displayReads;
  await read('document.querySelector(".process-summary").click()');
  await until('!document.querySelector(".process-timeline")');
  await expectPosition(answer,'collapse entire process');
  window.setSize(...size);
  await expectPosition(answer,'restore original width');
  assert.equal(displayReads,beforeCollapse,'programmatic alignment near the start must not trigger pagination');
}

async function checkChatSources(){
  const prior=await rpc('conversation.create'),chat=await rpc('conversation.create');
  const side=await rpc('conversation.side_open',{conversation_id:chat.id,draft_id:require('node:crypto').randomUUID(),title:'复核清单'});
  const seed=String.raw`import json, os, sys
from pathlib import Path
from core.desktop_store import DesktopChatStorage
from core.long_context import history_read, history_search
store=DesktopChatStorage(str(Path(os.environ["COWORK_APP_DATA_DIR"])/"chat_history"/"chat_history.sqlite"))
prior,chat,side=sys.argv[1:]
store.save_conversation(chat,[dict(id="first",role="user",content="本月要开始试运行。"),
    dict(id="noted",role="assistant",content="好的。"),
    dict(id="question",role="user",content="项目试运行最后定了多久？请附上来源。")],title="确认试运行周期")
link="cowork://chats/"+prior
tick=chr(96)
store.save_conversation(side,[dict(id="review",role="user",content="第二周复核问题。"),
    dict(id="formats",role="assistant",content="参考 [原安排]("+link+") 和 "+link+"。\n\n"+tick+"open "+link+tick+
         "\n\n"+tick*3+"\n"+link+"\n"+tick*3+"\n\n[已删除的聊天](cowork://chats/missing)")],title="复核清单")
rows=[]
for i in range(140):
    turn={"turn_id":"turn-"+str(i)}
    rows.append(dict(id="u"+str(i),role="user",content="确认一下试运行安排。" if i==40 else "核对第 "+str(i)+" 项工作。",meta=turn))
    if i==40:
        rows.append(dict(id="prep",role="assistant",content="",meta=turn,
            tool_calls=[dict(id="check",type="function",function=dict(name="text_file_read",arguments="{}"))]))
        rows.append(dict(id="check-result",role="tool",tool_call_id="check",content="已核对",meta=turn))
    rows.append(dict(id="a"+str(i),role="assistant",content="试运行改为两周，第一周收集反馈，第二周复核问题。" if i==40 else "第 "+str(i)+" 项已经核对。",meta=turn,created_at=1797040800+i))
store.save_conversation(prior,rows,title="项目试运行安排")
ctx={"conversation_id":chat,"chat_storage":store,"run_context":{"desktop_long_context":{"enabled":False}}}
search=history_search("改为两周",scope="all",_context=ctx)
hit=search["matches"][0]
args=dict(message_id=hit["id"],conversation_id=hit["conversation_id"])
result=history_read(**args,_context=ctx)
batch={"results":[dict(name="history_read",status="ok",result=history_read(mid,conversation_id=cid,_context=ctx))
    for cid,mid in [(prior,"a39"),("","first"),(side,"review")]]}
store.save_conversation(chat,store.get_messages(chat)+[
    dict(id="find",role="assistant",content="",tool_calls=[dict(id="search",type="function",
        function=dict(name="history_search",arguments=json.dumps(dict(query="改为两周",scope="all"))))]),
    dict(id="found",role="tool",tool_call_id="search",result_obj=search,content=json.dumps(search,ensure_ascii=False)),
    dict(id="read",role="assistant",content="",tool_calls=[dict(id="lookup",type="function",
        function=dict(name="history_read",arguments=json.dumps(args))),dict(id="batch",type="function",
        function=dict(name="parallel_tools",arguments="{}"))]),
    dict(id="result",role="tool",tool_call_id="lookup",result_obj=result,content=json.dumps(result,ensure_ascii=False)),
    dict(id="others",role="tool",tool_call_id="batch",result_obj=batch,content=json.dumps(batch,ensure_ascii=False)),
    dict(id="final",role="assistant",content="最后定的是 **两周**。第一周收集反馈，第二周复核问题。\n\n来源："+tick+link+tick)],title="确认试运行周期")
`;
  require('node:child_process').execFileSync(process.env.COWORK_PYTHON,['-X','utf8','-B','-c',seed,prior.id,chat.id,side.id],{cwd:path.resolve(__dirname,'../..'),windowsHide:true});
  window.setSize(1120,740);
  await rpc('conversation.rename',{conversation_id:prior.id,title:'项目试运行安排（已确认）'});
  await rpc('conversation.rename',{conversation_id:chat.id,title:'确认试运行周期'});
  const source='.process-timeline .history-source';
  const inline='#message-final .chat-inline-link';
  const openProcess=async()=>{
    await until('!!document.querySelector("#message-final")');
    await read('document.querySelector("#message-final").closest(".assistant-turn").querySelector(".process-summary[aria-expanded=false]")?.click()');
    await until('document.querySelectorAll(".process-timeline .history-source").length===4');
  };
  const clickSource=index=>read(`document.querySelectorAll("${source}")[${index}].click()`);
  await until('[...document.querySelectorAll(".history-select")].some(el=>el.textContent.includes("确认试运行周期"))');
  await read('[...document.querySelectorAll(".history-select")].find(el=>el.textContent.includes("确认试运行周期")).click()');
  await until(`document.querySelector("${inline}")?.textContent==="项目试运行安排（已确认）"`);
  assert.ok(await read('!document.querySelector(".history-sources,.history-source,.process-timeline") && !document.querySelector("#message-final").innerText.includes("cowork://")'));
  await snap('chat-history-collapsed');
  await fill('.composer textarea','按两周的安排整理一份计划');
  await read(`document.querySelector("${inline}").click()`);
  await until('document.querySelector(".title-button")?.textContent==="项目试运行安排（已确认）" && !!document.querySelector(".header-title .back-link")');
  await clickText('.header-title .back-link','返回原聊天');
  await until('!!document.querySelector("#message-final") && document.querySelector(".composer textarea")?.value==="按两周的安排整理一份计划"');
  await fill('.composer textarea','');
  await openProcess();
  const processText=await read('document.querySelector("#message-final").closest(".assistant-turn").querySelector(".process-timeline").innerText');
  assert.match(processText,/搜索聊天记录/);
  assert.match(processText,/查阅聊天/);
  assert.doesNotMatch(processText,/history_(search|read)/);
  assert.deepEqual(await read(`Array.from(document.querySelectorAll("${source}"),b=>b.textContent)`),['项目试运行安排','项目试运行安排','确认试运行周期','复核清单']);
  await snap('chat-history-sources');
  await fill('.composer textarea','按两周的安排整理一份计划');
  await clickSource(0);
  await until('document.querySelector(".title-button")?.textContent==="项目试运行安排（已确认）" && !!document.querySelector("#message-a40")');
  await until('(()=>{const r=document.querySelector("#message-a40").getBoundingClientRect(),v=document.querySelector(".message-scroll").getBoundingClientRect();return r.top>=v.top-1 && r.bottom<=v.bottom+1})()');
  await snap('chat-history-target');
  await clickText('.header-title .back-link','返回原聊天');
  await until('!!document.querySelector("#message-final") && document.querySelector(".composer textarea")?.value==="按两周的安排整理一份计划"');
  await openProcess();
  await clickSource(2);
  await until('!!document.querySelector(".header-title .back-link") && document.querySelector("#message-first").getBoundingClientRect().top>=document.querySelector(".message-scroll").getBoundingClientRect().top-1');
  await clickText('.header-title .back-link','返回原聊天');
  await until('!document.querySelector(".header-title .back-link")');
  await openProcess();
  await clickSource(3);
  await until('!!document.querySelector(".side-chat #message-review") && document.querySelectorAll(".side-chat #message-formats .chat-inline-link").length===2');
  assert.ok(await read('[...document.querySelectorAll("#message-formats .chat-inline-link")].every(b=>b.textContent==="项目试运行安排（已确认）")'));
  assert.ok(await read('document.querySelector("#message-formats").innerText.includes("聊天不可用")'));
  assert.deepEqual(await read('Array.from(document.querySelectorAll("#message-formats code"),b=>b.textContent.trim())'),['open cowork://chats/'+prior.id,'cowork://chats/'+prior.id]);
  await clickText('.header-title .back-link','返回原聊天');
  await until('!document.querySelector(".header-title .back-link")');
  await openProcess();
  window.setSize(900,680);window.webContents.setZoomFactor(1.25);
  await rpc('settings.theme',{theme:'dark'});await until('document.documentElement.dataset.theme==="dark"');
  await snap('chat-history-narrow');
  assert.ok(await read('[...document.querySelectorAll(".process-tool-heading,.parallel-item-heading")].every(el=>el.scrollWidth<=el.clientWidth+1)'));
  await rpc('conversation.delete',{conversation_id:prior.id});
  await clickSource(0);
  await until('document.body.innerText.includes("来源聊天已删除")');
  assert.equal(await read('document.querySelector(".composer textarea").value'),'按两周的安排整理一份计划');
  console.log('CHAT_SOURCES_OK '+JSON.stringify({scale:screen.getPrimaryDisplay().scaleFactor,zoom:window.webContents.getZoomFactor(),size:window.getSize()}));
}

async function checkLongHistory(){
  const chat=await rpc('conversation.create');
  const medium=await rpc('conversation.create');
  const small=await rpc('conversation.create');
  const seed=String.raw`import sys,os,json
from core.runtime_ledger import LedgerJournal
journal=LedgerJournal.__new__(LedgerJournal)
from pathlib import Path
from core.desktop_store import DesktopChatStorage
db=Path(os.environ["COWORK_APP_DATA_DIR"])/"chat_history"/"chat_history.sqlite"
store=DesktopChatStorage(str(db))
messages=[]
for i in range(3000):
    turn={"turn_id":"turn-"+str(i)}
    messages.append({"id":"q"+str(i),"role":"user","content":"历史提问 "+str(i),"meta":turn})
    text="第 "+str(i)+" 轮的回答。"
    if i==2999:
        section="## 技术记录\n\n- 指标：\x60count\x60 和 **duration**。\n\n| Name | Value |\n| --- | --- |\n| time | 24 ms |\n\n"
        text=(section+("一段很长的回答。 "*100+"\n\n")*8)*30
        text+="~~~ts\n"+("type Map = { [key: string]: number };\n"*640)+"~~~\n\n最后一句。"
    messages.append({"id":"a"+str(i),"role":"assistant","content":text,"meta":turn})
    if i==2923:
        messages[-1]["tool_calls"]=[{"id":"older-create","type":"function","function":{"name":"media_create","arguments":"{}"}}]
store.save_conversation(sys.argv[1],messages,title="三千轮历史")
with store._connect() as conn:
    for i in range(3000):
        cid,rid=sys.argv[1],"turn-"+str(i)
        conn.execute("INSERT INTO desktop_runs(id,conversation_id,message_id,fingerprint,status,payload,created_at,updated_at) VALUES(?,?,?,'fixture','completed','{}',?,?)",(rid,cid,"q"+str(i),i+1,i+1))
        key=journal._event_path(cid,rid).replace("\\","/")
        conn.execute("INSERT INTO desktop_text_spans VALUES(?,1,1,?,'content',1,1,1)",(key,"a"+str(i)))
        usage={"type":"observability","run_id":rid,"data":{"type":"llm_usage","usage":{"input_tokens":17,"output_tokens":2,"request_id":rid}}}
        conn.execute("INSERT INTO runtime_events VALUES(?,2,?)",(key,json.dumps({"sequence":2,"payload":usage})))
for cid,n in zip(sys.argv[2:],(1000,100)):
    prefix=str(n)+"-"
    shorter=[{**m,"id":prefix+m["id"]} for m in messages[:2*n]]
    shorter[-1]["content"]=messages[-1]["content"]
    store.save_conversation(cid,shorter,title=prefix+"历史")
`;
  require('node:child_process').execFileSync(process.env.COWORK_PYTHON,['-X','utf8','-B','-c',seed,chat.id,medium.id,small.id],{cwd:path.resolve(__dirname,'../..'),windowsHide:true});
  await rpc('conversation.rename',{conversation_id:medium.id,title:'一千轮历史'});
  await rpc('conversation.rename',{conversation_id:small.id,title:'一百轮历史'});
  await rpc('conversation.rename',{conversation_id:chat.id,title:'三千轮历史'});
  await checkReadingPosition();
  await until('Array.from(document.querySelectorAll(".history-select")).some(el=>el.textContent.includes("三千轮历史"))');
  const start=Date.now();
  await read('Array.from(document.querySelectorAll(".history-select")).find(el=>el.textContent.includes("三千轮历史")).click()');
  await until('!!document.querySelector("#message-a2999")');
  await until('document.querySelector(".message-scroll").innerText.includes("最后一句。")');
  const first=Date.now()-start;
  const mounted=await read('document.querySelectorAll(".message-scroll .message").length');
  assert.ok(mounted<50,mounted);
  await read('document.querySelector("#message-a2999 [aria-label=复制消息]").click()');
  await wait(()=>copiedHistory.endsWith('最后一句。'));
  assert.ok(copiedHistory.length>200000);
  await read('document.querySelector(".message-scroll").scrollTop=0');
  await until('!!document.querySelector("[data-window-id=q2920]")');
  await read('document.querySelector("[aria-label=历史提问]").click()');
  await until('Array.from(document.querySelectorAll(".history-popover button")).some(b=>b.textContent==="历史提问 2922")');
  await read('Array.from(document.querySelectorAll(".history-popover button")).find(b=>b.textContent==="历史提问 2922").click()');
  await until('!!document.querySelector("#message-q2922") && !!document.querySelector(".history-latest")');
  await delay(300);
  const offset=()=>read('document.querySelector("[data-window-id=q2922]").getBoundingClientRect().top-document.querySelector(".message-scroll").getBoundingClientRect().top');
  assert.ok(Math.abs(await offset())<=2,'旧提问跳转定位');
  await until('!!document.querySelector("[data-video-task=older-video]")');
  const manualProcess='document.querySelector("[data-window-id=a2923] .process-summary")';
  await read(manualProcess+'.click()');
  await until(manualProcess+'.getAttribute("aria-expanded")==="true"');
  const beforeSwitch=await offset();
  await read('Array.from(document.querySelectorAll(".history-select")).find(el=>el.textContent.includes("一百轮历史")).click()');
  await until('!!document.getElementById("message-100-a99")');
  await read('Array.from(document.querySelectorAll(".history-select")).find(el=>el.textContent.includes("三千轮历史")).click()');
  await until(manualProcess+'?.getAttribute("aria-expanded")==="true"');
  await delay(300);
  const restoredOffset=await offset();
  assert.ok(Math.abs(beforeSwitch-restoredOffset)<=2,'切换前后位置 '+beforeSwitch+' / '+restoredOffset);
  // Live deltas from the tail must not replace a detached window or move the selection.
  await read(`(()=>{const text=document.querySelector("#message-q2922 .user-text").firstChild;
    const walker=document.createTreeWalker(text,NodeFilter.SHOW_TEXT);
    const node=text.nodeType===Node.TEXT_NODE?text:walker.nextNode();
    const range=document.createRange();range.selectNodeContents(node);
    const selection=getSelection();selection.removeAllRanges();selection.addRange(range);})()`);
  const liveRun={id:'tail-probe',conversation_id:chat.id,message_id:'stream-question',status:'running',created_at:Date.now()/1000,updated_at:Date.now()/1000};
  for(let batch=0;batch<3;batch++){
    window.webContents.send('cowork:events',Array.from({length:50},(_,i)=>({event:'runtime',conversation_id:chat.id,
      data:{type:'content',source_message_id:'probe-answer',sequence:1+batch*50+i,run_id:liveRun.id,delta:'测试增量'}})));
    await delay(25);
  }
  assert.equal(await read('getSelection().toString()'),'历史提问 2922');
  await read('getSelection().removeAllRanges()');
  await snap('long-history-reading');
  await read('document.querySelector(".message-scroll").scrollTop=1e9');
  await until('!!document.querySelector("[data-window-id=q2970]")');
  holdLatest=true;
  await read('document.querySelector(".history-latest").click()');
  await wait(()=>typeof holdLatest==='function');
  // The old viewport can reach its own bottom as virtual rows settle during a jump.
  const jumpingReads=displayReads;
  await read(`(async()=>{
    const list=document.querySelector(".message-scroll");
    list.scrollTop=list.scrollHeight;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  })()`);
  holdLatest();holdLatest=undefined;
  await until('!!document.querySelector("#message-a2999") && !document.querySelector(".history-latest")');
  assert.equal(displayReads,jumpingReads,'automatic paging must not supersede an explicit jump');
  const usageStart=performance.now();
  const usage=await rpc('conversation.usage',{conversation_id:chat.id});
  const coldUsageMs=Math.round(performance.now()-usageStart);
  assert.equal(usage.events[0].data.count,2999);
  const warmStart=performance.now();
  assert.deepEqual(await rpc('conversation.usage',{conversation_id:chat.id}),usage);
  const warmUsageMs=Math.round(performance.now()-warmStart);
  const timings={};
  const memory=[];
  const inspector=window.webContents.debugger;
  inspector.attach('1.3');
  for(let round=0;round<6;round++){
    for(const [title,marker] of [['一百轮历史','100-a99'],['一千轮历史','1000-a999'],['三千轮历史','a2999']]){
      const before=Date.now();
      await read(`Array.from(document.querySelectorAll(".history-select")).find(el=>el.textContent.includes(${JSON.stringify(title)})).click()`);
      await until(`!!document.getElementById('message-${marker}') && !!document.querySelector('[aria-label="消息输入"]')`);
      (timings[title] ||= []).push(Date.now()-before);
    }
    await inspector.sendCommand('HeapProfiler.collectGarbage');
    const heap=await inspector.sendCommand('Runtime.getHeapUsage');
    const renderer=app.getAppMetrics().find(metric=>metric.pid===window.webContents.getOSProcessId());
    memory.push({heapMiB:Math.round(heap.usedSize/1048576),workingMiB:Math.round(renderer.memory.workingSetSize/1024)});

  }
  inspector.detach();
  // Drive the production renderer with deterministic stream batches while typing.
  await read('if(!document.querySelector(".usage-overview-metrics"))document.querySelector("[aria-label=用量统计]").click()');
  await until('document.querySelector(".usage-overview-metrics")?.textContent.includes("57,000")');
  const accept=String.raw`import os,sys
from pathlib import Path
from core.desktop_store import DesktopChatStorage,DesktopStore
storage=DesktopChatStorage(str(Path(os.environ["COWORK_APP_DATA_DIR"])/"chat_history"/"chat_history.sqlite"))
DesktopStore(storage).accept({"conversation_id":sys.argv[1],"request_id":sys.argv[2],"message_id":sys.argv[3],
    "content":sys.argv[4],"display_text":sys.argv[4]})
`;
  submitHistory=params=>{
    require('node:child_process').execFileSync(process.env.COWORK_PYTHON,['-X','utf8','-B','-c',accept,chat.id,params.request_id,params.message_id,params.text],{cwd:path.resolve(__dirname,'../..'),windowsHide:true});
    liveRun.id=params.request_id;liveRun.message_id=params.message_id;runs.set(chat.id,liveRun);
    return {accepted:true,run:liveRun};
  };
  await read('document.querySelector("[aria-label=历史提问]").click()');
  await until('Array.from(document.querySelectorAll(".history-popover button")).some(b=>b.textContent==="历史提问 2922")');
  await read('Array.from(document.querySelectorAll(".history-popover button")).find(b=>b.textContent==="历史提问 2922").click()');
  await until('!!document.getElementById("message-q2922") && !!document.querySelector(".history-latest")');
  await fill('[aria-label="消息输入"]','继续生成长回答');
  await read('document.querySelector(".send-button").click()');
  await wait(()=>runs.has(chat.id));
  await until('!!document.getElementById('+JSON.stringify('message-'+liveRun.message_id)+') && !document.querySelector(".history-latest")');
  submitHistory=undefined;
  const incrementalStart=performance.now();
  const updatedUsage=await rpc('conversation.usage',{conversation_id:chat.id});
  const nextTurnUsageMs=Math.round(performance.now()-incrementalStart);
  assert.equal(updatedUsage.latest,liveRun.id);
  assert.equal(updatedUsage.events[0].data.count,3000);
   const stream=(sequence,delta)=>window.webContents.send('cowork:events',[{event:'runtime',conversation_id:chat.id,run:liveRun,
    data:{type:'content',run_id:liveRun.id,source_message_id:'live-answer',sequence,delta}}]);
  stream(995,Array.from({length:90},(_,i)=>'段落 '+i).join('\n\n'));
  await until('document.querySelector("#message-live-answer")?.innerText.includes("段落 89")');
  await read('document.querySelector(".message-scroll").scrollTop-=400');
  await until('!!document.querySelector(".history-latest")');
  const top=await read('document.querySelector(".message-scroll").scrollTop'), reads=displayReads;
  stream(996,'\n\n追加的实时正文');
  await until('document.querySelector("#message-live-answer").innerText.includes("追加的实时正文")');
  assert.ok(Math.abs(top-await read('document.querySelector(".message-scroll").scrollTop'))<=2);
  await read('document.querySelector(".history-latest").click()');
  await until('!document.querySelector(".history-latest")');
  assert.equal(displayReads,reads,'following the same tail must not fetch a page');
  const inputTimes=[];
  for(let i=0;i<25;i++){
    window.webContents.send('cowork:events',[{event:'runtime',conversation_id:chat.id,run:liveRun,
      data:{type:'content',run_id:liveRun.id,source_message_id:'live-answer',sequence:1000+i,delta:'## 进度 '+i+'\n\n- 指标 `count`。\n\n'+('流式长回复。'.repeat(120)+'\n\n').repeat(12)}}]);
    const inputStart=performance.now();
    await read(`(async()=>{const el=document.querySelector('[aria-label="消息输入"]');
      el.focus();document.execCommand('insertText',false,'字');await new Promise(requestAnimationFrame)})()`);
    inputTimes.push(performance.now()-inputStart);
  }
  await until('!!document.getElementById("message-live-answer")');
  assert.ok(await read('document.querySelector("[aria-label=消息输入]").value.length>=25'));
  await fill('[aria-label="消息输入"]','');
  await until('document.querySelector(".send-button")?.title==="停止任务"');
  window.webContents.send('cowork:events',[{event:'runtime',conversation_id:chat.id,run:liveRun,data:{
    type:'observability',run_id:liveRun.id,sequence:1030,data:{type:'llm_usage',usage:{request_id:'sample',input_tokens:17,output_tokens:2}}}}]);
  await until('document.querySelector(".usage-overview-metrics")?.textContent.includes("57,019")');
  const stopping=performance.now();
  await read('document.querySelector(".send-button").click()');
  await wait(()=>stops.some(run=>run.run_id===liveRun.id));
  const stopMs=Math.round(performance.now()-stopping);
  const percentile=arr=>arr.toSorted((a,b)=>a-b)[Math.ceil(arr.length*.95)-1];
  console.log('LONG_HISTORY_OK '+JSON.stringify({firstMs:first,mounted,openP95:Object.fromEntries(Object.entries(timings).map(([k,v])=>[k,percentile(v)])),
    coldUsageMs,warmUsageMs,nextTurnUsageMs,inputP95:percentile(inputTimes),stopMs,memory,zoom:window.webContents.getZoomFactor(),scale:screen.getPrimaryDisplay().scaleFactor}));

}
async function checkFirstUse(){
  await until('!!document.querySelector(".model-setup[open]")');
  window.setSize(1100,800);
  if(setup==='enterprise'){
    window.webContents.send('cowork:events',[{event:'branding_applied',data:{name:'星河科技',light:'',dark:'',revision:2}}]);
    await until('document.querySelector(".model-setup h3").textContent.includes("星河科技")');
    assert.equal(await read('document.querySelectorAll(".model-setup input").length'),0);
    await snap('setup-enterprise','.model-setup');
    await clickText('.model-setup button','登录企业账号');
    await wait(()=>openedBrowserUrls.length===1);
    assert.equal(openedBrowserUrls[0],'https://enterprise.example.test/auth/start/fixture');
    enterpriseLoginStatus={...enterpriseLoginStatus,member:{name:'测试成员'},expires_at:Date.now()/1000+3600};
    enterpriseLoginJob={...enterpriseLoginJob,status:'completed',result:enterpriseLoginStatus};
    window.webContents.send('cowork:events',[{event:'job',data:enterpriseLoginJob},{event:'enterprise_changed'}]);
    await until('document.querySelector(".model-setup")?.textContent.includes("联系管理员")');
    modelSyncProbe={models:[{id:'enterprise:company:test',label:'企业模型',configured:true,chat_supported:true}]};
    window.webContents.send('cowork:events',[{event:'settings_changed'}]);
  }else{
    await until('!!document.querySelector("#setup-api-key")');
    await snap('setup-personal','.model-setup');
    await clickText('.model-setup button','稍后配置');
    await fill('.composer textarea','对比这两份方案');
    const enter = options => read('document.querySelector(".composer textarea").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true,...'+JSON.stringify(options)+'}))');
    assert.equal(await enter({isComposing:true}),true);
    assert.equal(await enter({shiftKey:true}),false);
    assert.equal(await read('document.querySelector(".composer textarea").value'),'对比这两份方案');
    await enter({ctrlKey:true});
    assert.equal(await read('document.querySelector(".composer textarea").value'),'对比这两份方案\n');
    assert.equal(await read('document.querySelector(".composer textarea").selectionStart'),8);
    assert.equal(await read('!!document.querySelector(".model-setup")'),false);
    await read('document.execCommand("undo")');
    assert.equal(await read('document.querySelector(".composer textarea").value'),'对比这两份方案');
    await enter({ctrlKey:true});
    await window.webContents.insertText('列出差异');
    assert.equal(await read('document.querySelector(".composer textarea").value'),'对比这两份方案\n列出差异');
    await enter({});
    await until('!!document.querySelector("#setup-api-key")');
    await fill('#setup-api-key','invalid');
    await clickText('.model-setup button','验证并连接');
    await until('document.querySelector(".model-setup [role=alert]")?.textContent.includes("验证失败")');
    assert.equal(await read('document.querySelector("#setup-api-key").value'),'invalid');
    window.setSize(900,680);window.webContents.setZoomFactor(1.25);
    await rpc('settings.theme',{theme:'dark'});await delay(400);
    assert.ok(await read('document.querySelector(".model-setup").scrollWidth<=document.querySelector(".model-setup").clientWidth+1'));
    await snap('setup-dark');
    await fill('#setup-api-key','sample-key');
    await clickText('.model-setup button','验证并连接');
  }
  await until('!document.querySelector(".model-setup")');
  if(setup==='personal')assert.equal(await read('document.querySelector(".composer textarea").value'),'对比这两份方案\n列出差异');
  assert.equal(setupSends,0);
  assert.deepEqual(errors,[]);
  console.log('SETUP_OK '+JSON.stringify({setup,scale:screen.getPrimaryDisplay().scaleFactor,zoom:window.webContents.getZoomFactor(),size:window.getSize()}));
}
async function run(){
  await until('!!document.querySelector(".new-chat")');
  if(setup)return checkFirstUse();
  if((await rpc('app.bootstrap')).new_installation){
    await until('!!document.querySelector(".setup-later")');
    await read('document.querySelector(".setup-later").click()');
  }
  if(process.env.COWORK_TEST_LONG_HISTORY || process.env.COWORK_TEST_CHAT_SOURCES){
    await rpc('settings.save_model',{name:'本地模拟服务',model_name:'demo',api_key:'local-only',base_url:'http://127.0.0.1:1/v1'});
    window.webContents.send('cowork:events',[{event:'settings_changed'}]);
    if(process.env.COWORK_TEST_CHAT_SOURCES)await checkChatSources();else await checkLongHistory();
    assert.deepEqual(errors,[]);return;
  }
  if(process.env.COWORK_TEST_SIDEBAR_RUNS){await checkSidebarRuns();assert.deepEqual(errors,[]);console.log('SIDEBAR_RUNS_OK');return;}
  if(process.env.COWORK_TEST_SETTINGS){await checkSettings();assert.deepEqual(errors,[]);console.log('SETTINGS_OK');return;}
  if(process.env.COWORK_TEST_TASK_NOTICES){await checkTaskNotifications();console.log('TASK_NOTICES_OK');return;}
  if(process.env.COWORK_NAVIGATION_PROJECT_FOLDERS_ONLY){await checkWorkspaceFolders();assert.deepEqual(errors,[]);console.log('PROJECT_FOLDERS_OK');return;}
  if(process.env.COWORK_NAVIGATION_ENTERPRISE_LOGIN_ONLY){
    await checkEnterpriseModelSync();
    await checkEnterpriseLogin();
    assert.deepEqual(errors,[]);
    console.log('ENTERPRISE_LOGIN_OK');
    return;
  }
  assert.deepEqual(Menu.getApplicationMenu().items.map(item=>item.label),['文件','编辑','视图','帮助']);
  assert.equal(Menu.getApplicationMenu().getMenuItemById('edit').submenu.items[0].role,'undo');
  assert.equal(window.isMenuBarVisible(),false);
  assert.equal(await read('document.querySelectorAll(".window-titlebar").length'),1);
  const docs=await rpc('conversation.create');await rpc('conversation.rename',{conversation_id:docs.id,title:'整理项目文档'});
  const review=await rpc('conversation.create');await rpc('conversation.rename',{conversation_id:review.id,title:'检查文件预览问题'});
  const report=await rpc('conversation.create');await rpc('conversation.rename',{conversation_id:report.id,title:'汇总本周工作进展'});
  const examples=['通用对话','长文档分析','快速问答','代码助手','数据分析','任务规划','文本整理','推理模型'];
  for(const [index, display_name] of examples.entries()) {
    await rpc('settings.save_model',{channel_id:'demo',model_id:'demo-'+index,name:'示例服务',model_name:'chat-'+index,display_name,base_url:'http://127.0.0.1:1/v1'});
  }
  await rpc('settings.select_model',{model_id:'demo-0'});
  window.webContents.send('cowork:events',[{event:'settings_changed'}]);
  const input=await rpc('workspace.attach_data',{conversation_id:docs.id,name:'需求说明.txt',base64:Buffer.from('先介绍项目的启动流程。').toString('base64')});
  const output=await rpc('workspace.create',{conversation_id:docs.id,name:'快速开始.md',text:'# 快速开始\n\n从工作台打开项目。'});
  const messages=[
    {id:'user',role:'user',content:'整理项目文档，让新同事能更快上手。',meta:{desktop_attachments:[input]}},
    {id:'answer',role:'assistant',content:'已把项目的快速开始、使用指南和开发说明整理到快速开始.md。',
      file_references:[{path:output.path,url:pathToFileURL(output.path).href,name:'快速开始.md',kind:'markdown',label:'Markdown',references:['快速开始.md']}]},
  ];
  const counts={user:1432,assistant:12128,results:15940,system:6230,tools:3500,injected:1220};
  const usageEvents=[
    {type:'observability',data:{type:'system_prompt',context_usage:{status:'available',counts,total:40450},
      context_capacity:{status:'available',used_tokens:40830,effective_tokens:300000,target_tokens:300000}}},
    {type:'observability',data:{type:'provider_request_start',request_id:'example-provider'},created_at:100},
    {type:'content',delta:messages[1].content,source_message_id:'answer',created_at:101},
    {type:'observability',data:{type:'llm_usage',usage:{request_id:'example-provider',input_tokens:38520,output_tokens:2090,cached_input_tokens:26520}}},
    {type:'observability',data:{type:'provider_request_finish',request_id:'example-provider',status:'completed'},created_at:102.1},
  ].map((event,index)=>({...event,run_id:'example-usage',sequence:index+1}));
  const priorUsage={type:'observability',run_id:'earlier-usage',sequence:1,data:{type:'llm_usage',
    usage:{request_id:'earlier-provider',input_tokens:54500,output_tokens:4200,cached_input_tokens:30000}}};
  snapshots.set(docs.id,{has_messages:true,messages,render_messages:messages,events:[priorUsage,...usageEvents]});
  window.webContents.send('cowork:events',[{event:'conversation_changed',conversation_id:docs.id}]);
  await until('Array.from(document.querySelectorAll(".history-select > span")).some(label=>label.textContent==="检查文件预览问题")');
  assert.match(await read('document.querySelector(".history-select time").textContent'),/^\d{2}:\d{2}$/);
  await checkSidebarWidth();
  await checkSidebar();
  await checkHomeProjectMenu();
  const projects=await rpc('project.list');
  async function projectChat(name,title) {
    const chat=await rpc('conversation.create',{workspace_dir:projects.find(item=>item.name===name).path});
    await rpc('conversation.rename',{conversation_id:chat.id,title});
    return chat;
  }
  const guests=await projectChat('客户档案','核对参会名单');
  const preview=await projectChat('cross-platform-cowork','验证预览功能');
  command('search');await until('!!document.querySelector(".global-search input")');
  await until('document.activeElement===document.querySelector(".global-search input")');
  await fill('.global-search input','整理项目文档');await until('document.querySelectorAll(".global-search-result").length===1');
  await read('document.querySelector(".global-search input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');
  await until('document.querySelector(".title-button")?.textContent==="整理项目文档"&&!!document.querySelector("[aria-label=消息输入]")');
  await fill('[aria-label="消息输入"]','按这个结构继续完善快速开始部分。');
  command('sidebar');await until('!document.querySelector(".sidebar")');
  assert.equal(await read('!!document.querySelector(".navigation-tools [aria-label=搜索聊天与项目]")'),true);
  command('sidebar');await until('!!document.querySelector(".sidebar")');
  await until('getComputedStyle(document.querySelector(".app-navigation")).fontFamily.includes("Microsoft YaHei UI")');
  await read('document.fonts.ready.then(()=>true)');
  assert.equal(await read(`(()=>{
    const title=document.querySelector(".window-titlebar").getBoundingClientRect(), content=document.querySelector(".window-content");
    const native=navigator.windowControlsOverlay?.getTitlebarAreaRect();
    return getComputedStyle(content).borderTopWidth!=="0px" && content.getBoundingClientRect().top===title.bottom &&
      title.bottom >= (native?.y||0)+(native?.height||0);
  })()`),true);
  await snap('navigation');
  // The native popup is the same menu, and closing it resolves the toolbar state.
  await read('document.querySelector(".application-menus button").click()');
  await until('document.querySelector(".application-menus button").getAttribute("aria-expanded")==="true"');
  Menu.getApplicationMenu().getMenuItemById('file').submenu.closePopup(window);
  await until('document.querySelector(".application-menus button").getAttribute("aria-expanded")==="false"');
  command('search');await until('!!document.querySelector(".global-search input")');
  preparingSearch=true;
  await fill('.global-search input','初始查询');
  await until('document.querySelector(".navigation-empty")?.textContent.includes("正在准备聊天搜索")');
  await fill('.global-search input','旧查询');
  await wait(()=>preparedTerms.includes('旧查询'));
  assert.deepEqual([...new Set(preparedTerms)],['初始查询','旧查询']);
  preparingSearch=false;
  await wait(()=>Boolean(slowSearch));
  await fill('.global-search input','新查询');await wait(()=>Boolean(fastSearch));
  const result={id:review.id,title:'新查询匹配的聊天',meta:{},updated_at:1};fastSearch([result]);
  await until('document.querySelector(".global-search-results").textContent.includes("新查询匹配")');slowSearch([{...result,title:'旧查询不应出现'}]);await delay(120);
  assert.equal(await read('document.querySelector(".global-search-results").textContent.includes("旧查询不应出现")'),false);
  searchFailure=true;await fill('.global-search input','失败');await until('!!document.querySelector(".navigation-search-error")');
  assert.equal(await read('document.querySelector(".global-search input").value'),'失败');
  searchFailure=false;await read('document.querySelector(".navigation-search-error button").click()');await until('!document.querySelector(".navigation-search-error") && !document.querySelector(".global-search-results[aria-busy=true]")');
  assert.equal(retryRequested,true);
  await fill('.global-search input','多结果');await until('document.querySelectorAll(".global-search-result").length===40');
  await read('document.querySelector(".global-search-results .sidebar-more").click()');await until('document.querySelectorAll(".global-search-result").length===65');
  await fill('.global-search input','文档');await until('document.querySelectorAll(".global-search-result").length>0');await snap('search');
  await read('document.querySelector(".global-search .section-heading button").click()');
  assert.equal(await read('document.querySelector("[aria-label=消息输入]").value'),'按这个结构继续完善快速开始部分。');
  await snap('desktop');
  await openRow('cross-platform-cowork 项目操作');await clickText('.sidebar-context-menu button','移到分组');await snap('sidebar-groups');
  await read('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));');
  await until('!document.querySelector(".sidebar-group-menu")');
  await read('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));');
  await until('!document.querySelector(".sidebar-context-menu")');
  await checkChatHeader();
  await checkRunningTasks({docs,review,report,guests,preview});
  // A real native webpage must park behind the global search, then resume.
  const localFile=await rpc('workspace.attach_data',{conversation_id:review.id,name:'navigation.html',base64:Buffer.from('<h1>Local navigation test</h1>').toString('base64')});
  const opened=await rpc('browser.open',{conversation_id:review.id,path:localFile.path});
  const webTab='[...document.querySelectorAll(".navigator-tab")].find(button=>button.textContent.includes("navigation"))';
  await until(webTab+'?.checkVisibility()');
  await read(webTab+'.click()');
  await wait(()=>browserHost?.visible?.id===opened.tab.id);
  // A dock changing sides moves the native surface without resizing it.
  const leftBounds=browserHost.visible.view.getBounds();
  await read('document.querySelector(".tab-navigator [title=移到右侧]").click()');
  await wait(()=>browserHost.visible?.view.getBounds().x<leftBounds.x);
  assert.equal(browserHost.visible.view.getBounds().width,leftBounds.width);
  await read('document.querySelector("[title=取消固定标签页导航]").click()');
  await wait(()=>browserHost.visible===null);
  await read('document.querySelector("[title=固定标签页导航]").click()');
  await wait(()=>browserHost.visible?.id===opened.tab.id);
  command('tasks');await until('!!document.querySelector(".sidebar .running-tasks")');
  await delay(120);assert.equal(browserHost.visible?.id,opened.tab.id);
  command('tasks');
  await read('document.querySelector(".sidebar-utilities > button").click()');
  await wait(()=>browserHost.visible===null);
  await read('document.querySelector(".account-menu button").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await wait(()=>browserHost.visible?.id===opened.tab.id);
  await openRow('cross-platform-cowork 项目操作');await wait(()=>browserHost.visible===null);
  await clickText('.sidebar-context-menu button','编辑项目');await until('!!document.querySelector(".project-dialog[open]")');
  assert.equal(browserHost.visible,null);
  await clickText('.project-dialog button','取消');
  await wait(()=>browserHost.visible?.id===opened.tab.id);
  command('search');await until('!!document.querySelector(".global-search input")');await wait(()=>browserHost.visible===null);
  await read('document.querySelector(".global-search .section-heading button").click()');await wait(()=>browserHost.visible?.id===opened.tab.id);
  await read('document.querySelector("[title=收起工作区]").click()');
  window.setSize(1000,720);window.webContents.setZoomFactor(1.25);
  await until('innerWidth<=801&&innerHeight<=577');
  await rpc('settings.theme',{theme:'light'});await until('document.documentElement.dataset.theme==="light"');
  command('appearance');await until('document.documentElement.dataset.theme==="dark"');
  assert.equal(await read('(()=>{const brand=document.querySelector(".brand strong").getBoundingClientRect(),tools=document.querySelector(".brand .navigation-tools").getBoundingClientRect();return tools.left>=brand.right-1&&Math.abs((brand.top+brand.bottom)-(tools.top+tools.bottom))<=2;})()'),true);
  command('search');await until('!!document.querySelector(".global-search input")');await snap('search-dark-scaled');
  assert.equal(await read('document.documentElement.scrollWidth<=innerWidth+1'),true);
  assert.equal(await read('(()=>{const r=document.querySelector(".global-search").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight})()'),true);
  assert.equal(await read('(()=>{const buttons=[...document.querySelectorAll(".app-navigation button")];return buttons.every(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth})})()'),true);
  await read('document.querySelector(".global-search .section-heading button").click()');
  await openRow('cross-platform-cowork 项目操作');
  await clickText('.sidebar-context-menu button','编辑项目');
  await until('!!document.querySelector(".project-dialog[open]")');
  assert.equal(await read('(()=>{const form=document.querySelector(".project-dialog").getBoundingClientRect();const path=document.querySelector(".project-directory-row");return form.left>=0&&form.right<=innerWidth&&form.top>=0&&form.bottom<=innerHeight&&path.scrollWidth<=path.clientWidth+1})()'),true);
  await snap('project-edit-dark-scaled');
  await clickText('.project-dialog button','取消');
  await until('!document.querySelector(".project-dialog")');
  await clickText('.history-select > span','整理项目文档');
  await until('document.querySelectorAll(".chat-header-tools button").length===3&&!!document.querySelector("#message-user")&&!!document.querySelector(".composer")');
  assert.equal(await read('(()=>{const buttons=[...document.querySelectorAll(".chat-header-tools button")].map(button=>button.getBoundingClientRect());return buttons.every(rect=>rect.top===buttons[0].top&&rect.left>=0&&rect.right<=innerWidth);})()'),true);
  const beforeUsage = await composerBounds();
  await read('document.querySelector(".chat-header-tools [aria-label=用量统计]").click()');
  await until('!!document.querySelector(".usage-overview")');
  assert.equal(await read('document.querySelector(".usage-overview").scrollWidth<=document.querySelector(".usage-overview").clientWidth+1'),true);
  await checkUsageLayout('overlay');
  assert.deepEqual(await composerBounds(), beforeUsage);
  await read('document.querySelector(".usage-files summary").click()');
  await until('document.querySelectorAll(".usage-files li").length===2');
  await checkUsageLayout('overlay');
  assert.deepEqual(await composerBounds(), beforeUsage);
  await snap('usage-overview-dark-scaled');
  await read('document.querySelector(".usage-reveal").scrollIntoView({block:"nearest"})');
  await clickText('.usage-reveal','详情');
  await until('document.querySelector(".usage-capacity")?.getAttribute("aria-valuemax")==="300000"');
  await checkUsageLayout('overlay');
  assert.deepEqual(await composerBounds(), beforeUsage);
  assert.equal(await read('(()=>{const r=document.querySelector(".usage-popover").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight;})()'),true);
  await snap('usage-dark-scaled');
  const usageSnapshot = snapshots.get(docs.id);
  const stamp=Date.now()/1000;
  const usageRun = {id:'usage-layout-run',conversation_id:docs.id,status:'running',created_at:stamp,updated_at:stamp};
  const history = Array.from({length: 8}, (_, index) => messages.map(message => ({
    id: 'usage-history-' + index + '-' + message.id, role: message.role, content: message.content
  }))).flat().concat(messages,{id:'usage-live-user',role:'user',content:'继续整理项目文档。',meta:{turn_id:usageRun.id}});
  snapshots.set(docs.id,{...usageSnapshot,messages:history,render_messages:history});
  window.webContents.send('cowork:events',[{event:'conversation_changed',conversation_id:docs.id}]);
  await until('!!document.querySelector("#message-usage-history-0-user")');
  runs.set(docs.id,usageRun);
  window.webContents.send('cowork:events',[
    {event:'run_started',conversation_id:docs.id,run:usageRun},
    {event:'runtime',conversation_id:docs.id,data:{type:'turn_started',run_id:usageRun.id,created_at:stamp,sequence:1}},
    {event:'runtime',conversation_id:docs.id,data:{type:'thinking',delta:'核对项目说明。',source_message_id:'usage-live-reply',run_id:usageRun.id,sequence:2}},
    {event:'runtime',conversation_id:docs.id,data:{type:'content',delta:'正在整理项目文档。',source_message_id:'usage-live-reply',run_id:usageRun.id,sequence:3}},
  ]);
  await until('!!document.querySelector(".message-scroll .process-summary .sr-only")');
  assert.equal(await read('document.scrollingElement.scrollHeight<=innerHeight+1'),true);
  assert.deepEqual(await composerBounds(), beforeUsage);
  await read('document.querySelector(".usage-popover [aria-label=关闭用量]").click()');
  snapshots.set(docs.id,usageSnapshot);
  runs.delete(docs.id);
  window.webContents.send('cowork:events',[{event:'run_finished',conversation_id:docs.id,run:{...usageRun,status:'completed',updated_at:Date.now()/1000}}]);
  command('new-chat');await until('!!document.querySelector(".workbench-home .home-project-trigger")&&document.activeElement===document.querySelector("[aria-label=消息输入]")');
  window.setSize(850,620);
  window.webContents.setZoomFactor(1.5);
  await until('innerHeight<440');
  await checkModelPicker('model-picker-dark-short',true);
  await checkHomeModeMenu('home-modes-dark-short');
  window.setSize(1000,720);
  window.webContents.setZoomFactor(1.25);
  await read('document.querySelector(".home-project-trigger").click()');
  await until('!!document.querySelector(".home-project-menu")');
  assert.equal(await read('(()=>{const r=document.querySelector(".home-project-menu").getBoundingClientRect();return r.top>=0&&r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&document.documentElement.scrollWidth<=innerWidth+1;})()'),true);
  await snap('home-projects-dark-scaled');
  await read('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await until('!document.querySelector(".home-project-menu")');
  await openAccountMenu('settings');await until('!!document.querySelector(".management-nav")');
  assert.equal(await read('document.querySelector(".management-nav").textContent.includes("实验")'),false);
  await read('[...document.querySelectorAll(".sidebar-destinations button")].find(e=>e.textContent==="能力").click()');
  await until('[...document.querySelectorAll(".tool-open")].some(e=>e.textContent.includes("BrowserSkill"))');
  await read('[...document.querySelectorAll(".tool-open")].find(e=>e.textContent.includes("BrowserSkill")).click()');
  await until('document.body.textContent.includes("准备或修复组件")&&!document.querySelector(".settings-section input[type=checkbox]").disabled');
  assert.equal((await rpc('skills.browser_status')).enabled,false);
  await read('document.querySelector(".settings-section input[type=checkbox]").click()');
  await until('document.querySelector(".settings-section input[type=checkbox]").checked&&!document.querySelector(".settings-section input[type=checkbox]").disabled');
  assert.equal((await rpc('skills.browser_status')).enabled,true);
  const recovery=await rpc('skills.browser_action',{command:'recover'});assert(recovery.job_id);
  await snap('browser-skill-dark-scaled');
  await read('document.querySelector(".settings-section input[type=checkbox]").click()');
  await until('!document.querySelector(".settings-section input[type=checkbox]").checked&&!document.querySelector(".settings-section input[type=checkbox]").disabled');
  await checkUsagePersistence(report);
  await checkEnterpriseCapabilities();
  assert.deepEqual(errors,[]);
  console.log('NAVIGATION_OK '+JSON.stringify({native:Boolean(process.env.COWORK_NAVIGATION_NATIVE),scale:screen.getPrimaryDisplay().scaleFactor,zoom:window.webContents.getZoomFactor(),size:window.getSize()}));
}
require('../electron/main.cjs');

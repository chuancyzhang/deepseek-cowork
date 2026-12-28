const electron = require('electron'), Module = require('node:module');
const {app} = electron, fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const {Backend} = require('../electron/backend.cjs');
const call = Backend.prototype.call, load = Module._load;
let win, backend, clipboard = '', downloaded = false;
const appSource = path.join(process.env.COWORK_APP_DATA_DIR, 'test-page');
const dialog = Object.create(electron.dialog);
let chosenSource = appSource;
dialog.showOpenDialog = async () => ({canceled:false,filePaths:[chosenSource]});
const errors = [];
app.getVersion = () => require('../package.json').version;
app.commandLine.appendSwitch('disable-gpu');
class HiddenWindow extends electron.BrowserWindow {
  constructor(options) {super({...options,show:false,webPreferences:{...options.webPreferences,offscreen:true,backgroundThrottling:false}});}
  show() {}
  showInactive() {}
}
Module._load = function(name, ...args) {
  return name === 'electron' ? {...electron, dialog, BrowserWindow: HiddenWindow, clipboard: {writeText: value => {clipboard = value;}}} : load.call(this, name, ...args);
};
Backend.prototype.call = function(method, params) {
  backend = this;
  if (method === 'conversation.send') throw Error('Selecting a team must never send a message.');
  return call.call(this, method, params);
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const read = code => win.webContents.executeJavaScript(code, true);
const rpc = (method, params = {}) => read('window.cowork.call(' + JSON.stringify(method) + ',' + JSON.stringify(params) + ')');
async function until(code) {
  for (let i = 0; i < 300; i++) {
    if (await read(code)) return;
    await delay(40);
  }
  throw Error('Timeout ' + code + '\n' + await read('document.body.innerText'));
}
async function click(text, selector = 'button') {
  const item = '[...document.querySelectorAll(' + JSON.stringify(selector) + ')].find(e => !e.disabled && e.textContent.trim()===' + JSON.stringify(text) + ')';
  await until('(()=>{const e=' + item + ';if(!e)return false;e.click();return true;})()');
}
async function fill(selector, value) {
  await until('!!document.querySelector(' + JSON.stringify(selector) + ')');
  await read('(()=>{const e=document.querySelector(' + JSON.stringify(selector) + ');Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),"value").set.call(e,' +
    JSON.stringify(value) + ');e.dispatchEvent(new Event("input",{bubbles:true}));})()');
}
async function snap(name) {
  if (!process.env.COWORK_CAPABILITY_SHOTS) return;
  win.webContents.invalidate();
  await delay(160);
  await fs.writeFile(path.join(process.env.COWORK_CAPABILITY_SHOTS, name + '.png'), (await win.webContents.capturePage()).toPNG());
}
async function run() {
  const download = path.join(process.env.COWORK_APP_DATA_DIR, 'method.json');
  win.webContents.session.on('will-download', (_event, item) => {
    item.setSavePath(download);
    item.once('done', (_event, status) => {downloaded = status === 'completed';});
  });
  await click('能力', '.sidebar-destinations button');
  await until('document.querySelectorAll(".tool-tile").length>=6');
  await snap('tools');
  assert.equal(await read('document.querySelectorAll(".capabilities-layout .management-nav button:not(.connection-link)").length'),3);
  await read('document.querySelector(".tool-tile [aria-label=启用AKShare]").click()');
  await until('!!document.querySelector(".tool-tile [aria-label=停用AKShare]")');
  await read('document.querySelector(".tool-tile [aria-label=启用东方财富妙想]").click()');
  await until('!!document.querySelector(".tool-connection input[type=password]")');
  await snap('tool-connection');
  await fill('.tool-connection input[type=password]','example-only-credential');
  assert.equal(await read('JSON.stringify(localStorage).includes("example-only-credential")'),false);
  await click('保存并启用');
  await until('!!document.querySelector(".page-head [aria-label=停用东方财富妙想]")');
  await until('document.querySelector(".tool-connection input[type=password]").value===""');
  await click('断开连接','.tool-connection button');
  await click('断开','dialog button');
  await until('!!document.querySelector(".page-head [aria-label=启用东方财富妙想]")');
  await click('返回','.page-head button');
  await click('添加','.tools-add button');
  await click('接入 MCP 服务','.tool-options button');
  await until('!!document.querySelector(".mcp-json-import")');
  await read('document.querySelector(".mcp-json-import summary").click()');
  await snap('mcp-import');
  await click('返回','.mcp-form button');
  const source=path.join(process.env.COWORK_APP_DATA_DIR,'weekly-brief');
  await fs.mkdir(source);
  const standard='---\nname: weekly-brief\ndisplay_name: 周报整理\ndescription: >-\n  整理本周完成的工作，\n  汇总下周计划。\nmetadata:\n  version: "1.0"\n---\n\n按项目分组，每项列出负责人。';
  await fs.writeFile(path.join(source,'SKILL.md'),standard);
  chosenSource=source;
  await click('添加','.tools-add button');
  await click('导入技能','.tool-options button');
  await until('!!document.querySelector("[aria-label=查看周报整理]")');
  chosenSource=appSource;
  await read('document.querySelector("[aria-label=查看周报整理]").click()');
  await until('document.querySelector(".tool-files textarea")?.readOnly===false');
  await snap('skill-edit');
  await fill('.tool-files textarea',standard.replace('周报整理','项目周报'));
  await click('保存文件','.tool-files button');
  await until('document.querySelector(".page-head")?.textContent.includes("项目周报")');
  await click('返回','.page-head button');
  await until('!!document.querySelector("[aria-label=查看项目周报]")');
  await click('内置技能');
  await until('!!document.querySelector(".tool-locked")');
  await read('document.querySelector(".tool-open").click()');
  await until('document.querySelector(".tool-files textarea")?.readOnly');
  await click('返回','.page-head button');
  await click('专家', '.management-nav button');
  await click('新建','.tools-add button');
  await click('新建专家');
  await fill('.expert-page .form-grid input', '编辑');
  await fill('.expert-page .form-grid textarea', '核对文稿');
  await click('保存专家');
  await until('!!document.querySelector("[aria-label=\\"编辑 编辑\\"]")');
  const editor = (await rpc('experts.list')).find(item => item.name === '编辑');
  assert.deepEqual(editor.skill_names, []);
  assert.equal(editor.enabled, true);
  await click('新建','.tools-add button');
  await click('新建团队');
  await fill('.expert-page .form-grid input', '评审组');
  await read('(()=>{const element=document.querySelector(".expert-member select");element.value=' + JSON.stringify(editor.id) + ';element.dispatchEvent(new Event("change",{bubbles:true}));})()');
  await until('document.querySelector("[aria-label=\\"成员 1 分工\\"]").value==="核对文稿"');
  await fill('[aria-label="成员 2 名称"]', '审校');
  await fill('[aria-label="成员 2 分工"]', '列出错别字');
  await click('添加成员');
  await until('document.querySelectorAll(".expert-member").length===3');
  await read('document.querySelector("[aria-label=\\"移除成员 3\\"]").click()');
  await until('document.querySelectorAll(".expert-member").length===2');
  await click('依次协作');
  await read('document.querySelector("[aria-label=\\"上移成员 2\\"]").click()');
  await until('document.querySelector("[aria-label=\\"成员 1 名称\\"]").value==="审校"');
  await snap('team-edit');
  await click('保存专家团队');
  await until('!!document.querySelector("[aria-label=\\"编辑 评审组\\"]")');
  const list = await rpc('experts.list'), team = list.find(item => item.name === '评审组');
  assert.deepEqual(team.skill_names, ['agent-manager']);
  assert.match(team.system_prompt, /依次协作[\s\S]*1\. 审校[\s\S]*2\. 编辑/);
  await click('团队试用');
  await until('!!document.querySelector("[aria-label=团队试用]")');
  const reviews=[];
  const server=require('node:http').createServer(async(req,res)=>{
    const body=[];for await(const part of req)body.push(part);
    const request=JSON.parse(Buffer.concat(body));
    reviews.push(request);
    res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'close'});
    const delta={content:'审阅意见'+reviews.length};
    res.end('data: '+JSON.stringify({id:'local',model:'fixture',choices:[{index:0,delta,finish_reason:null}]})+
      '\n\ndata: {"id":"local","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    await rpc('settings.save_model',{name:'评审试用',model_name:'fixture',api_key:'test-only',base_url:'http://127.0.0.1:'+server.address().port+'/v1'});
    win.webContents.send('cowork:events',[{event:'settings_changed'}]);
    await until('document.querySelector("[aria-label=团队试用]")?.innerText.includes("评审试用")');
    await fill('[aria-label=团队试用] textarea','这是一份虚构的审阅材料。');
    await click('按分工试用');
    await until('document.querySelector(".studio-panel")?.innerText.includes("审阅意见3")');
    assert.equal(reviews.length,3);assert.ok(reviews.every(r=>!r.tools?.length));
    assert.ok(reviews[1].messages[0].content.includes('审阅意见1'));
    await fill('[aria-label=给审校补充要求]','请简短');
    await click('重试这一步');
    await until('document.querySelector(".studio-panel")?.innerText.includes("审阅意见4")');
    assert.ok(reviews[3].messages[0].content.includes('请简短'));
    assert.ok(await read('document.querySelector(".studio-panel").innerText.includes("需要重试")'));
  }catch(error){console.error('team member response count',reviews.length);throw error;}
  finally{server.close();}
  await read('document.querySelector("[title=返回专家]").click()');
  await click('评审组', '.resource-title');
  await until('document.querySelector("[aria-label=\\"成员 2 名称\\"]")?.value==="编辑"');
  await rpc('themes.appearance',{value:{mode:'dark',reading:{}}});
  win.setSize(900,720); win.webContents.setZoomFactor(1.25); await delay(180);
  assert.ok(await read('Array.from(document.querySelectorAll(".expert-member,.expert-page,.management-content,.management-nav")).every(el=>el.scrollWidth<=el.clientWidth+1)'));
  assert.ok(await read('Array.from(document.querySelectorAll(".management-nav button")).every(el=>el.getBoundingClientRect().bottom<=document.querySelector(".management-nav").getBoundingClientRect().bottom+1)'));
  await snap('team-narrow');
  await click('返回', '.expert-page .form-actions button');
  await until('!!document.querySelector("[aria-label=\\"分享做法 评审组\\"]")');
  await snap('experts');
  await read('document.querySelector("[aria-label=\\"分享做法 评审组\\"]").click()');
  await click('复制做法');
  await until('document.body.innerText.includes("做法已复制")');
  assert.deepEqual(Object.keys(JSON.parse(clipboard)), ['format','name','instructions']);
  await click('导出文件');
  for (let i = 0; i < 100 && !downloaded; i++) await delay(40);
  assert.equal(downloaded,true);
  assert.equal(await fs.readFile(download,'utf8'),clipboard);
  await read('document.querySelector(".expert-page .item-editor-heading button").click()');
  await click('新建','.tools-add button');
  await click('导入做法');
  await fill('.expert-page textarea', clipboard);
  await click('查看做法');
  await click('另存为新副本');
  await until('document.body.innerText.includes("评审组（副本）")');
  const duplicate = (await rpc('experts.list')).find(item => item.name === '评审组（副本）');
  assert.notEqual(duplicate.id,team.id);
  assert.equal(duplicate.enabled,false);
  assert.equal(duplicate.system_prompt,team.system_prompt);
  await click('新建','.tools-add button');
  await click('导入做法');
  await fill('.expert-page textarea', JSON.stringify({format:'cowork.expert.v1',name: editor.name,instructions:'检查文字和数据'}));
  await click('查看做法');
  await click('更新我的版本');
  await click('更新工作指引');
  await until('document.body.innerText.includes("工作指引已更新")');
  const firstUpdate = await rpc('experts.list'), changedEditor = firstUpdate.find(item => item.id === editor.id);
  assert.equal(changedEditor.enabled,editor.enabled);
  assert.deepEqual(changedEditor.skill_names,editor.skill_names);
  assert.equal(changedEditor.system_prompt,'检查文字和数据');
  assert.equal(firstUpdate.find(item => item.id === team.id).system_prompt,team.system_prompt);
  await click('新建','.tools-add button');
  await click('导入做法');
  await fill('.expert-page textarea', clipboard.replace('核对文稿', '复查原文'));
  await click('查看做法');
  await click('更新我的版本');
  await click('更新工作指引');
  await until('document.body.innerText.includes("工作指引已更新")');
  const refreshed = await rpc('experts.list'), updated = refreshed.find(item => item.id === team.id);
  assert.equal(updated.enabled,team.enabled);
  assert.deepEqual(updated.skill_names,team.skill_names);
  assert.match(updated.system_prompt,/复查原文/);
  assert.equal(refreshed.find(item => item.id === duplicate.id).system_prompt, duplicate.system_prompt);
  await fs.mkdir(appSource);
  await fs.writeFile(path.join(appSource,'manifest.json'),JSON.stringify({id:'test.notebook',name:'独立笔记',version:'1.0.0',hostApi:2,
    stateVersion:1,entry:'index.html',capabilities:[],contributes:[{kind:'page',id:'home',target:'notes'}]}));
  await fs.writeFile(path.join(appSource,'index.html'),'<p>New note</p><script>parent.postMessage({channel:"cowork-plugin-v2",method:"ready",id:"init"},"*")</script>');
  await click('应用', '.management-nav button');
  await click('导入应用');
  await until('!!document.querySelector(".preview-modal .plugin-surface[data-ready=true]")');
  await click('应用这个版本');
  await until('!document.querySelector(".preview-modal")');
  await click('打开', '.plugin-manager .plugin-card button');
  await until('!!document.querySelector(".plugin-surface[data-ready=true] iframe[title^=独立笔记]")');
  await click('能力', '.sidebar-destinations button');
  await click('停用', '.plugin-manager .plugin-card button');
  await until('document.querySelector(".plugin-card")?.innerText.includes("预览并启用")');
  await click('工具','.management-nav button');
  await click('添加','.tools-add button');
  await click('Cowork 插件','.tool-options button');
  await until('document.querySelector(".plugin-manager")?.innerText.includes("写作工作台")');
  await snap('plugins');
  await click('DSH 插件');
  await until('document.querySelector(".settings-content")?.innerText.includes("准备 DeepSeek Harness")||!!document.querySelector(".dsh-plugins")');
  await snap('dsh');
  await click('外观与阅读', '.settings-nav button');
  await until('!!document.querySelector(".appearance-page")');
  await snap('appearance');
  await rpc('studio.set',{kind:'kits',scope:'personal',revision:-1,value:[
    {id:'old',name:'QA Group',parts:[{kind:'expert',key:editor.id,name:'早期名称'}]},
  ]});
  await click('能力','.sidebar-destinations button');
  await click('工具','.management-nav button');
  await click('添加','.tools-add button');
  await click('管理组合','.tool-options button');
  await fill('[aria-label="跨类别搜索"]','qa group');
  await until('[...document.querySelectorAll(".studio-tip")].some(e=>e.innerText.includes("QA Group")&&e.innerText.includes("编辑"))');
  await click('选用组合');
  await until('document.querySelector(".composer-toolbar")?.textContent.includes("编辑")');
  await click('能力', '.sidebar-destinations button');
  await until('!!document.querySelector(".studio-panel")');
  await fill('[aria-label="跨类别搜索"]','评审组');
  await until('document.querySelector(".studio-panel")?.innerText.includes("专家团队")');
  await read('[...document.querySelectorAll(".studio-entry")].find(e=>e.querySelector("strong").textContent==="评审组").querySelector(".text-link").click()');
  await fill('[aria-label="组合名称"]','本周审核');
  await click('保存组合');
  await until('document.querySelector(".studio-panel")?.innerText.includes("选用组合")');
  await snap('catalog');
  await click('选用组合');
  await until('document.querySelector(".composer-toolbar")?.textContent.includes("评审组")');
  await click('能力', '.sidebar-destinations button');
  await click('专家', '.management-nav button');
  await until('!!document.querySelector("[aria-label=\\"在聊天中使用 评审组\\"]")');
  await read('document.querySelector("[aria-label=\\"在聊天中使用 评审组\\"]").click()');
  await until('document.querySelector(".composer-toolbar")?.textContent.includes("评审组")');
  assert.deepEqual(errors, []);
  console.log('EXPERT_METHOD_OK');
}
const timer = setTimeout(() => void finish(1), 55000);
async function finish(code) {
  clearTimeout(timer);
  try {await backend?.stop(); backend?.detach();} finally {win?.destroy(); app.exit(code);}
}
app.once('browser-window-created', (_event, window) => {
  win = window;
  win.webContents.on('console-message', details => {if (details.level === 'error') errors.push(details.message);});
  win.webContents.once('did-finish-load', () => void run().then(() => finish(0)).catch(async error => {
    console.error(error.stack, errors); await snap('failure'); await finish(1);
  }));
});
require('../electron/main.cjs');

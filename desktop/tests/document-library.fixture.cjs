// Production shell, preload, FileHost, view persistence and filesystem. Only
// remote library responses are controlled to reproduce slow/late requests.
const electron=require('electron'),Module=require('node:module');
const {app}=electron,fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const originalLoad=Module._load;app.getVersion=()=>require('../package.json').version;
class HiddenWindow extends electron.BrowserWindow{constructor(options){super({...options,show:false,webPreferences:{...options.webPreferences,offscreen:true,backgroundThrottling:false}});}show(){}showInactive(){}}
Module._load=function(name,...rest){return name==='electron'?{...electron,BrowserWindow:HiddenWindow}:originalLoad.call(this,name,...rest);};
app.commandLine.appendSwitch('disable-gpu');
const {Backend}=require('../electron/backend.cjs'),backendCall=Backend.prototype.call;
let holdRead=false,readSequence=0,createDelay=0;const libraryRequests=[];const jobs=new Map(),cancelled=[],errors=[],officeDetections=[];
let tencentAccount='fixture', weknoraConnected=true, sampleKB=null;
let pendingReviewPath='',pendingReviewResult,finishReview;
const nativeReleases=[];
const pdfPath=path.join(process.env.COWORK_APP_DATA_DIR,'remote.pdf');
Backend.prototype.call=async function(method,p={}){
  if(method==='file.renderers')officeDetections.push(p);
  if(method==='file.release_native')nativeReleases.push(p.lease);
  if(method==='reviews.open'&&pendingReviewPath){
    pendingReviewResult=await backendCall.call(this,'file.open',{conversation_id:p.conversation_id,path:pendingReviewPath});
    await new Promise(resolve=>finishReview=resolve);return pendingReviewResult;
  }
  if(method==='workspace.create'&&createDelay){const result=await backendCall.call(this,method,p);await delay(createDelay);return result;}
  if(method==='library.kb_options')return {models:[{type:'Embedding',name:'向量模型',id:'vector'},{type:'KnowledgeQA',name:'对话模型',id:'summary'}]};
  if(method==='library.compose'){assert.equal(p.items[0].title,'outside.md');return {text:'## 自动整理\n\n已引用选中的原文。'}}
  if(method==='library.logout' && p.source==='weknora'){weknoraConnected=false;return null;}
  if(method==='library.status')return {active:'weknora',weknora_account:{url:'https://library.example',username:'employee'},sources:Object.fromEntries(['weknora','tencent-docs','lexiang'].map(source=>[source,source==='weknora'&&!weknoraConnected?null:{source,user_id:source==='tencent-docs'?tencentAccount:'fixture'}]))};
  if(method==='library.scan_upload'){
    assert.equal(p.paths.length,1);assert.equal(p.collection,'research');
    if(p.paths[0].endsWith('.YML'))return {skipped:[],unsupported:['配置.YML'],files:[]};
    return {skipped:[],unsupported:['行业研究/报告/配置.yaml'],files:[['产品白皮书.pdf','行业研究/报告'],['访谈提纲.docx','行业研究/走访'],['调研进度表.xlsx','行业研究/走访'],['白皮书副本.pdf','行业研究/报告']].map(([name,folder],n)=>({name,folder,path:path.join(p.paths[0],folder,name),size:42000,digest:'hash',duplicate:n===3}))}
  }
  if(method==='library.upload_batch'){
    assert.deepEqual(p.files.map(file=>file.name),['产品白皮书.pdf','访谈提纲.docx']);
    return {submitted:p.files.map((file,i)=>({id:String(i),path:file.path})),failed:[]};
  }
  if(method==='library.uploads')return [{id:'task',path:'产品白皮书.pdf',status:'completed'}];
  if(method==='library.kb_create'){
    assert.equal(p.mode,'wiki');assert.equal(p.summary_model_id,'summary');assert.equal(p.embedding_model_id,'vector');
    sampleKB={id:'research',name:p.name,type:'document',indexing_strategy:{wiki_enabled:true}};
    return sampleKB;
  }
  if(method==='library.kb_delete'){assert.equal(p.collection,'research');sampleKB=null;return {deleted:'research'}}
  if(method==='library.catalog'&&p.source==='weknora')return {mine:[{id:'own',name:'个人资料'},...(sampleKB?[sampleKB]:[])],shared:[{id:'own',name:'个人资料',organization_name:'产品团队'},{id:'shared',name:'团队资料',organization_name:'产品团队'},{id:'shared',name:'团队资料',organization_name:'研究团队'}]};
  if(method==='library.catalog'&&p.source==='tencent-docs')return {mine:[{id:'@personal',name:'个人文件'}],others:[{id:'space',name:'产品协作'}]};
  if(method==='library.catalog'&&p.source==='lexiang')return {shared:[{id:'space',name:'团队知识库',organization_id:'team',writeable:false}],organizations:[{id:'team',name:'产品团队'}]};
  if(method==='library.children'&&p.source!=='local'){
    assert.ok(p.collection,'file pagination requires collection');libraryRequests.push(p);
    const url=p.source==='tencent-docs'?'https://docs.qq.com/doc/example':'https://example.test/knowledge/space';
    const files=[{id:'document',title:'培训说明.pdf',file_type:'pdf',knowledge_base_id:p.collection,url},{id:'text',title:'工作说明',file_type:'md',knowledge_base_id:p.collection,url}];
    if(p.source==='lexiang'){
      if(p.parent==='text')return [[{id:'child',title:'协作流程',knowledge_base_id:p.collection,url}],false];
      files[1].has_children=true;
    }
    if(p.source==='weknora'){
      if(p.collection==='research'){
        const samples=['大模型应用实践与趋势.pptx','深圳全球大模型应用开发者大会演讲稿.docx','AI 芯片设计思路与挑战.pdf','算力产业观察.pdf','研发进度表.xlsx','行业调研纪要.md',
          '湾区金科沙龙.docx','公司治理研究报告.pdf','产品设计手册.docx','智能应用架构.pptx'];
        const groups=['行业研究','公司调研','会议纪要','策略周报','AI 应用','政策法规'].map(name=>({
          name,is_folder:true,path:name,item_id:name,folder_path:name,knowledge_base_id:p.collection,
          children:name==='行业研究'?['半导体','证券科技','人工智能'].map(part=>({name:part,path:name+'/'+part})):[]
        }));
        const documents=samples.map((title,index)=>({title,id:'sample-'+index,knowledge_base_id:p.collection,parse_status:'completed',url}));
        return {items:[...groups,...documents],has_more:false,total:samples.length};
      }
      const stages=['阶段一','阶段二','阶段三','阶段四'].map(name=>({name,path:'项目交付/'+name}));
      const roots=[{name:'项目交付',path:'项目交付',children:stages},{name:'团队规范',path:'团队规范'}];
      const folders=(!p.parent?roots:p.parent==='项目交付'?stages:[]).map(row=>({
        ...row,item_id:row.path,folder_path:row.path,is_folder:true,knowledge_base_id:p.collection,url
      }));
      const documents=!p.parent?files:p.parent==='项目交付'?['项目概览.pdf','交付清单.xlsx','验收说明.docx'].map((title,i)=>
        ({id:'project-'+i,title,folder_path:p.parent,knowledge_base_id:p.collection,url})):[];
      return {items:[...folders,...documents],folder_tree:p.parent?roots:[],has_more:false,total:documents.length};
    }
    if(p.source==='tencent-docs'&&p.collection==='@personal')return [[...files.map(row=>({...row,file_type:'document'})),...Array.from({length:22},(_,i)=>({
      title:['从赋能到重塑 · 人工智能应用实践路径与治理体系探索','全球智能应用开发与架构大会演讲稿','湾区金科沙龙','数字员工体系'][i%4]+' '+(i+1),
      id:'tencent-'+i,item_type:'document',url
    }))],false];
    return [files,false];
  }
  if(method==='library.references'&&p.source!=='local')return p.items.map(item=>({
    source:p.source, connection_id:'fixture', user_id:'fixture', tenant_id:'fixture',
    collection_id:item.collection, item_id:item.item, title:item.title,
  }));
  if(method==='library.read'&&p.source!=='local'){
    if(p.item==='text')return {text:'# 工作说明\n\n正文内容可见',format:'markdown'};
    const id='remote-'+(++readSequence);jobs.set(id,{id,status:holdRead?'running':'completed',result:{kind:'library_preview'}});return {job_id:id};
  }
  if(method==='jobs.get'&&jobs.has(p.id))return jobs.get(p.id);
  if(method==='jobs.cancel'&&jobs.has(p.id)){cancelled.push(p.id);return {...jobs.get(p.id),status:'cancelled'};}
  if(method==='library.read_result')return {path:pdfPath,payload:{kind:'preview',preview_kind:'pdf',read_only:true}};
  return backendCall.call(this,method,p);
};
let window;const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const read=code=>window.webContents.executeJavaScript(code);
const until=async code=>{const start=Date.now();while(Date.now()-start<15000){if(await read(code))return;await delay(40);}throw Error('Timed out '+code+' '+errors.join('\n'));};
const rpc=(method,params={})=>read(`window.cowork.call(${JSON.stringify(method)},${JSON.stringify(params)})`);
const click=async(text,scope='')=>{const label=JSON.stringify(text);const selector=`[...document.querySelectorAll(${JSON.stringify(scope?scope+' button':'button')})].find(el=>!el.disabled&&!el.closest('[hidden]')&&(el.textContent.trim()===${label}||el.getAttribute('aria-label')===${label}||el.matches('[role=menuitem]')&&el.querySelector('span')?.textContent===${label}))`;await until(`Boolean(${selector})`);await read(`${selector}.click()`);};
const fileButton=name=>`[...document.querySelectorAll('.library-item-name')].find(el=>el.getAttribute('aria-label')===${JSON.stringify(name)})`;
const open=async name=>{const el=fileButton(name);await until(`Boolean(${el}&&!${el}.disabled)`);await read(`${el}.click()`);};
const mark=async(name,shift=false)=>read(`[...document.querySelectorAll('.library-check input')].find(el=>el.getAttribute('aria-label')===${JSON.stringify('选择 '+name)}).dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:${shift}}))`);
const rightClick=async name=>{const el=fileButton(name);await until(`Boolean(${el}&&!${el}.disabled)`);await read(`${el}.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:420,clientY:290}))`);};
const input=async(selector,text)=>read(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
const typeBody=text=>read(`(()=>{const el=document.querySelector('.library-editor textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
const frame=()=>window.webContents.mainFrame.framesInSubtree.find(item=>item.url.startsWith('cowork-plugin:'));
const readyEditor=async()=>{await until('Boolean(document.querySelector(".plugin-surface iframe"))');const start=Date.now();while(Date.now()-start<10000){if(frame()&&await frame().executeJavaScript('Boolean(document.querySelector("#text"))&&document.querySelector("#status").textContent!=="正在加载…"'))return;await delay(40);}throw Error('Writing frame unavailable');};
const snapshot=async(name,selector)=>{
  if(!process.env.COWORK_FIX_SCREENSHOTS)return;
  await fs.mkdir(process.env.COWORK_FIX_SCREENSHOTS,{recursive:true});await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');await window.webContents.capturePage();await delay(160);
  const rect=selector?await read(`(()=>{const {x,y,width,height}=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:Math.ceil(x),y:Math.ceil(y),width:Math.floor(width),height:Math.floor(height)};})()`):undefined;
  const capture=rect?await window.webContents.capturePage(rect):await window.webContents.capturePage();
  await fs.writeFile(path.join(process.env.COWORK_FIX_SCREENSHOTS,name+'.png'),capture.toPNG());
};
async function checkLibraryHover(){
  const debug=window.webContents.debugger;
  debug.attach('1.3');
  try {
    await debug.sendCommand('DOM.enable');await debug.sendCommand('CSS.enable');
    const {root}=await debug.sendCommand('DOM.getDocument');
    const trigger=async(selector,states)=>{
      const {nodeId}=await debug.sendCommand('DOM.querySelector',{nodeId:root.nodeId,selector});
      await debug.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:states});
    };
    const check='getComputedStyle(document.querySelector(".library-row .library-check input")).opacity';
    const colors='(()=>{const style=getComputedStyle(document.querySelector(".library-toolbar .primary"));return [style.color,style.backgroundColor];})()';
    const base=await read(colors);
    assert.equal(await read(check),'0');
    await trigger('.library-row',['hover']);
    assert.equal(await read(check),'1');
    await trigger('.library-row',[]);
    assert.equal(await read(check),'0');
    await trigger('.library-toolbar .primary',['hover']);
    assert.deepEqual(await read(colors),base);
    await trigger('.library-toolbar .primary',[]);
  } finally {debug.detach();}
}
const deadline=setTimeout(()=>{console.error('DOCUMENT_TIMEOUT',errors);app.exit(1);},80000);
app.once('browser-window-created',(_event,win)=>{window=win;win.webContents.on('console-message',details=>{if(details.level==='error')errors.push(details.message);});win.webContents.once('did-finish-load',()=>void run().catch(async error=>{console.error(error.stack,errors);await snapshot('failure');try{const backend=new Backend({root:path.resolve(__dirname,'../..'),dataDir:process.env.COWORK_APP_DATA_DIR,publish:()=>{}});await backend.ready;await backend.stop();backend.detach();}catch{}app.exit(1);}));});
async function run(){
  await until('Boolean(document.querySelector("[aria-label=消息输入]"))');await read('document.querySelector(".chat-header-tools [aria-label=工作区]").click()');
  const newTab = 'document.querySelector(".workspace-tabs [role=tab][title=新标签页]")';
  await until(`Boolean(${newTab}) && document.querySelectorAll(".workspace-tabs [role=tab]").length===1`);
  await click('新建页面');await readyEditor();
  assert.equal(await read(`Boolean(${newTab})`),false);
  await read('document.querySelector(".workspace-bar > button[title=新标签页]").click()');
  await until(`Boolean(${newTab}) && Boolean(document.querySelector(".workspace-start"))`);
  await read('document.querySelector(".navigator-tab:not([aria-current])").click()');
  await readyEditor();
  assert.equal(await read(`Boolean(${newTab})`),false);
  const cid=(await rpc('conversation.list'))[0].id;
  assert.equal((await rpc('workspace.list',{conversation_id:cid})).files.length,0);
  assert.equal(await frame().executeJavaScript('document.querySelector("#text").hidden'),false);
  await frame().executeJavaScript('dispatchEvent(new KeyboardEvent("keydown",{key:"s",ctrlKey:true}));');await delay(100);
  assert.match(await frame().executeJavaScript('document.querySelector("#status").textContent'),/空白草稿/);
  assert.equal((await rpc('workspace.list',{conversation_id:cid})).files.length,0);
  await snapshot('writing-empty');
  await read('document.querySelector(".navigator-tab-close").click()');
  await until('!document.querySelector(".draft-file-name")');
  assert.equal(await read(`Boolean(${newTab}) && document.querySelectorAll(".workspace-tabs [role=tab]").length===1`),true);
  assert.equal((await rpc('workspace.list',{conversation_id:cid})).files.length,0);
  await click('新建页面');await readyEditor();
  await click('移到右侧','.tab-navigator');
  await input('[aria-label=文稿文件名]','工作笔记.md');
  await until('Boolean(document.querySelector(".file-toolbar [aria-label=预览文档]"))');
  await read('document.querySelector(".file-toolbar [title=更多文件操作]").click()');await click('标题');
  await until('Boolean(document.querySelector(".file-toolbar .primary"))');
  assert.equal(await frame().executeJavaScript('document.querySelector("#text").value'),'## ','new writing drafts keep their formatting menu');
  await frame().executeJavaScript('document.querySelector("#text").value="# 工作笔记\\n\\n整理本周资料，记录下一步计划。";document.querySelector("#text").dispatchEvent(new Event("input"));');
  await until('Boolean(document.querySelector(".file-toolbar .primary"))');await delay(700);
  const before=await rpc('view.get',{conversation_id:cid});assert.ok(JSON.stringify(before).includes('下一步计划'));
  assert.equal((await rpc('workspace.list',{conversation_id:cid})).files.length,0);
  window.webContents.reload();await until('Boolean(document.querySelector("[aria-label=消息输入]"))');await readyEditor();
  assert.equal(await read('document.querySelector(".tab-navigator.pinned.right .navigator-tab[aria-current]")?.textContent'),'工作笔记.md •');
  assert.match(await frame().executeJavaScript('document.querySelector("#text").value'),/下一步计划/);
  assert.equal(await frame().executeJavaScript('document.querySelector("#text").hidden'),false);
  await snapshot('writing-draft');
  createDelay=500;await click('保存');
  await frame().executeJavaScript('document.querySelector("#text").value+="\\n保存期间继续输入";document.querySelector("#text").dispatchEvent(new Event("input"));');
  await until('!document.querySelector(".draft-file-name")');await readyEditor();createDelay=0;
  const files=(await rpc('workspace.list',{conversation_id:cid})).files;assert.equal(files.length,1);assert.equal(files[0].name,'工作笔记.md');
  assert.match(await fs.readFile(files[0].path,'utf8'),/下一步计划/);assert.equal(await frame().executeJavaScript('document.querySelector("#text").hidden'),false);
  assert.match(await frame().executeJavaScript('document.querySelector("#text").value'),/保存期间继续输入/);
  assert.ok(await read('Boolean(document.querySelector(".file-toolbar .primary"))'));
  await frame().executeJavaScript('dispatchEvent(new KeyboardEvent("keydown",{key:"s",ctrlKey:true}));');await until('!document.querySelector(".file-toolbar .primary")');
  assert.match(await fs.readFile(files[0].path,'utf8'),/保存期间继续输入/);
  const external=path.join(process.env.COWORK_APP_DATA_DIR,'outside.md');await fs.writeFile(external,'工作目录外的正文');
  const opened=await rpc('file.open',{conversation_id:cid,path:external});assert.match(opened.payload.url,/^cowork-local:/);assert.equal(opened.payload.content,'工作目录外的正文');
  const stream='BT /F1 18 Tf 35 150 Td (Library preview content) Tj ET';
  const objects=['<</Type/Catalog/Pages 2 0 R>>','<</Type/Pages/Kids[3 0 R]/Count 1>>','<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 240]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>','<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',`<</Length ${stream.length}>>\nstream\n${stream}\nendstream`];
  let pdf='%PDF-1.4\n';const offsets=[0];for(const [i,obj] of objects.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${obj}\nendobj\n`;}
  const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  await fs.writeFile(pdfPath,pdf);
  await click('资料库');await until('Boolean(document.querySelector(".library-source-select"))');
  await until('document.querySelector(".library-heading")?.textContent.includes("公共资料")');
  const copySource=path.join(process.env.COWORK_APP_DATA_DIR,'交接笔记.log');
  await fs.writeFile(copySource,'可编辑的交接笔记','utf8');
  const imported=await rpc('library.import',{source:'local',collection:'public',paths:[external,copySource]});
  await until('window.cowork.call("jobs.get",{id:'+JSON.stringify(imported.job_id)+'}).then(job=>job.status==="completed")');
  await click('资料库操作');await click('刷新资料','.library-menu');
  await until('Boolean('+fileButton('outside.md')+' && '+fileButton('交接笔记.log')+')');
  await checkLibraryHover();
  assert.equal(await read('document.querySelectorAll(".library-gallery .library-cover").length'),2);
  await click('清单管理');await until('Boolean(document.querySelector(".library-columns"))');
  await click('立体书架');await mark('outside.md');await click('AI 整理','.library-toolbar');
  await click('生成草稿');await until('document.querySelector(".lib-paper article")?.textContent.includes("已引用选中的原文")');
  await snapshot('library-ai');
  await click('撤销整理');await click('对照原文');await until('document.querySelector(".lib-original article")?.textContent.includes("工作目录外的正文")');
  await snapshot('library-compare');
  await read('(()=>{const s=window.getSelection(),r=document.createRange();r.selectNodeContents(document.querySelector(".lib-original article"));s.removeAllRanges();s.addRange(r)})()');
  await click('摘录到笔记');
  await until('document.querySelector(".lib-paper textarea")?.value.includes("工作目录外的正文")');
  await click('撤销整理');
  await click('返回列表');
  await click('添加','.library-toolbar');
  await click('文件夹','.library-menu');
  await until('Boolean(document.querySelector(".library-naming input"))');
  await input('.library-naming input','交接资料');
  await click('确认名称');
  await until('Boolean('+fileButton('交接资料')+')');
  const folderPath=(await rpc('library.folder',{source:'local',collection:'public'})).path;
  const libraryFolder=path.join(folderPath,'交接资料');
  for(const name of ['attachments','conversation-references','website','third_party','tests','src','scripts','licenses','native','docs','bridge']){
    await fs.mkdir(path.join(libraryFolder,name));
  }
  await fs.mkdir(path.join(libraryFolder,'docs','guides'));
  for(const name of ['README','README_zh','README_zh-TW','README_ja','README_en','README_fr','README_es','README_pt-BR','README_ko','README_it','README_de','README_ru','SECURITY','CONTRIBUTING','CHANGELOG']){
    await fs.writeFile(path.join(libraryFolder,name+'.md'),'# '+name);
  }
  await click('展开交接资料','.lib-folder-tree');
  await until('document.querySelector(".lib-folder-tree")?.textContent.includes("conversation-references")');
  assert.equal(await read('document.querySelector(".library-heading h2").textContent'),'公共资料');
  await open('交接资料');
  await until('document.querySelectorAll(".lib-books .library-cover").length===15');
  assert.equal(await read('document.querySelectorAll(".lib-folder-tree .library-item-name").length'),11);
  await click('展开docs','.lib-folder-tree');
  await until('document.querySelector(".lib-folder-tree")?.textContent.includes("guides")');
  await snapshot('library-local-tree');
  await click('guides','.lib-folder-tree');
  await until('document.querySelector(".library-heading h2")?.textContent==="guides"');
  await click('交接资料','.library-breadcrumb');
  await until('document.querySelectorAll(".lib-books .library-cover").length===15');
  await click('添加','.library-toolbar');
  await click('Markdown 文档','.library-menu');
  await input('[aria-label=文件名]','验收记录.md');
  await typeBody('# 进度\n\n已保存到当前文件夹。');
  await click('保存','.library-heading');
  await until('document.querySelector(".library-document-content")?.textContent.includes("已保存到当前文件夹")');
  await click('返回列表');
  await click('返回上一级');
  await until('document.querySelector(".library-heading h2")?.textContent==="公共资料"');
  await click('最近','.library-spaces');
  assert.ok(await read('document.querySelector(".library-recent-list").textContent.includes("验收记录.md")'));
  await click('验收记录.md','.library-recent-list');
  await until('document.querySelector(".library-document-content")?.textContent.includes("已保存到当前文件夹")');
  await click('返回列表');
  await until('document.querySelector(".library-breadcrumb h2")?.textContent==="交接资料"');
  await click('切换目录');await click('公共资料','.library-collections');
  await rightClick('交接笔记.log');
  await click('重命名');
  await until('document.querySelector(".library-naming input")?.selectionEnd==="交接笔记".length');
  await input('.library-naming input','工作说明.log');
  await click('确认名称');
  await until('Boolean('+fileButton('工作说明.log')+')');
  await snapshot('library-public');
  await mark('outside.md');
  await mark('工作说明.log');
  await until('document.querySelectorAll(".library-row.library-selected").length===2');
  await snapshot('library-multi');
  await rightClick('outside.md');
  await until('Boolean(document.querySelector(".library-menu"))');
  assert.deepEqual(await read('[...document.querySelectorAll(".library-menu [role=menuitem] span")].map(span=>span.textContent)'),['添加到当前对话','剪切','复制','移到回收站']);
  await read('document.querySelector(".library-menu [role=menuitem]").click()');
  await until('document.querySelector(".library-notice")?.textContent.includes("已添加 2 份资料")');
  const chat=await rpc('conversation.get',{conversation_id:cid});
  const uploads=path.join(process.env.COWORK_APP_DATA_DIR,'chat_history','attachments',cid,'uploads');
  assert.equal((await fs.readdir(uploads)).length,2);
  assert.equal(await fs.access(path.join(chat.meta.workspace_dir,'attachments')).then(()=>true,()=>false),false);
  await click('将所选项移到回收站');
  await until('document.querySelector("dialog[open]")?.textContent.includes("移到回收站")');
  await click('移到回收站');
  await until('!'+fileButton('工作说明.log'));
  await click('撤销');
  await until('Boolean('+fileButton('工作说明.log')+')');
  await rightClick('工作说明.log');
  await click('移到回收站','.library-menu');
  await click('资料库操作');await click('公共资料回收站','.library-menu');
  await click('还原');
  await until('document.querySelector("[aria-label=公共资料回收站]")?.textContent.includes("回收站为空")');
  await click('返回列表');
  await until('Boolean('+fileButton('工作说明.log')+')');
  await open('outside.md');
  await until('document.querySelector(".library-document-content")?.textContent.includes("工作目录外的正文")');
  await click('返回列表');
  await click('切换目录');await click('项目资料','.library-collections');
  await until('document.querySelector(".library-heading")?.textContent.includes("项目资料")');
  assert.equal(await read('Boolean(document.querySelector(".library-load-more"))'),false);
  const source=async(name,button)=>{
    if(await read('document.querySelector(".library-source-select").offsetWidth>0')){
      await click('选择资料空间 · '+await read('document.querySelector(".library-source-select span").textContent'));
      await click({local:'本地资料库',weknora:'WeKnora','tencent-docs':'腾讯文档',lexiang:'腾讯乐享'}[name],'.library-source-menu');
    }else await click({local:'本地资料',weknora:'WeKnora','tencent-docs':'腾讯文档',lexiang:'腾讯乐享'}[name],'.library-source-tabs');
    await until('document.querySelector(".library-main")?.getAttribute("aria-label")==='+JSON.stringify({local:'本地资料库',weknora:'WeKnora','tencent-docs':'腾讯文档',lexiang:'腾讯乐享'}[name])+' && !!document.querySelector(".library-picker:not(:disabled)")');
    await click('切换目录');await until('[...document.querySelectorAll(".library-collections button")].some(el=>el.textContent.trim()==='+JSON.stringify(button)+')');
    await read('document.querySelector(".library-picker").click()');
  };
  await source('weknora','全部知识库');
  await until('document.querySelectorAll(".library-row").length===2');
  await snapshot('library-grouped');
  await click('新建知识库','.library-heading');
  await until('!!document.querySelector(".lib-choice[aria-pressed=true]")');
  assert.match(await read('document.querySelector(".lib-choice[aria-pressed=true]").textContent'),/RAG \+ Wiki/);
  await snapshot('library-kb');
  await click('更多设置','.library-dialog');await click('完成','.library-dialog');
  await input('[aria-label=知识库名称]','团队研究资料');
  await click('创建','.library-dialog');
  await until('document.querySelectorAll(".library-gallery .library-cover").length===10');
  await click('关闭提示');
  await click('展开行业研究','.lib-folder-tree');
  await snapshot('library-gallery');
  const previous=electron.dialog.showOpenDialog;
  electron.dialog.showOpenDialog=async(_window,options)=>{
    if(options.properties.includes('openFile'))return {canceled:false,filePaths:[path.join(process.env.COWORK_APP_DATA_DIR,'配置.YML')]};
    assert.deepEqual(options.properties,['openDirectory']);return {canceled:false,filePaths:[process.env.COWORK_APP_DATA_DIR]};
  };
  try{
    await click('添加','.library-heading');await click('上传文件','.library-menu');
    await until('document.querySelector(".lib-unsupported")?.textContent.includes("配置.YML")');
    assert.equal(await read('document.querySelectorAll(".panel-scan .form-actions .primary").length'),0);
    await click('关闭','.library-dialog .form-actions');
    await until('!document.querySelector(".library-dialog")');
    await click('添加','.library-heading');await click('上传文件夹','.library-menu');
    await until('document.querySelectorAll(".lib-file-check input").length===4');
    assert.match(await read('document.querySelector(".lib-unsupported").textContent'),/已跳过 1 项.*配置\.yaml.*UTF-8/);
    assert.equal(await read('document.querySelectorAll(".lib-file-check input:checked").length'),3);
    assert.equal(await read('document.querySelectorAll(".lib-file-check input:disabled").length'),1);
    await read('document.querySelectorAll(".lib-file-check input")[2].click()');
    await snapshot('library-upload');
    await click('上传 2 项','.library-dialog');
    await until('document.querySelector(".lib-transfer-entry")?.textContent.includes("已完成")');
    await read('document.querySelector(".library-dialog button[title=关闭]").click()');
    await until('!document.querySelector(".library-dialog")');
  }finally{electron.dialog.showOpenDialog=previous;}
  await rightClick('研发进度表.xlsx');await click('收藏资料','.library-menu');
  await click('收藏','.library-spaces');await until('document.querySelector(".library-recent-list")?.textContent.includes("研发进度表.xlsx")');
  await click('收藏','.library-spaces');await click('资料库操作');await click('删除知识库','.library-menu');
  await click('删除知识库','dialog[open]');await until('document.querySelectorAll(".library-row").length===2');
  await click('关闭提示');
  assert.equal(sampleKB,null);
  const collection=async name=>{
    await click('切换目录');await click('全部知识库','.library-collections');
    await click(name);
    await until('Boolean('+fileButton('培训说明.pdf')+')');
  };
  await click('切换目录');await click('共享空间','.library-collections');
  await snapshot('library-spaces');
  await click('产品团队','.library-list-view');
  await until('document.querySelectorAll(".library-row").length===2');
  assert.equal(await read('Boolean(document.querySelector(".library-load-more"))'),false);
  await snapshot('library-shared');
  await click('团队资料','.library-list-view');
  await click('展开项目交付','.lib-folder-tree');
  await until('document.querySelector(".lib-folder-tree")?.textContent.includes("阶段一")');
  assert.equal(await read('document.querySelectorAll(".lib-books .library-cover").length'),2);
  await open('项目交付');
  await until('Boolean('+fileButton('阶段一')+')');
  const projectRows='[...document.querySelectorAll(".library-list-view .library-item-name .library-name")].map(el=>el.textContent)';
  const expected=['阶段一','阶段二','阶段三','阶段四','项目概览.pdf','交付清单.xlsx','验收说明.docx'];
  assert.deepEqual(await read(projectRows),expected);
  assert.equal(await read('document.querySelector(".lib-folder-tree [aria-current=location]").textContent'),'项目交付');
  assert.equal(await read('document.querySelectorAll(".lib-books .library-cover").length'),3);
  await click('清单管理');
  assert.deepEqual(await read(projectRows),expected);
  await click('立体书架');
  await snapshot('library-folders');
  await click('资料库操作');await click('刷新资料','.library-menu');
  await open('阶段一');
  await until('document.querySelector(".library-breadcrumb h2")?.textContent==="阶段一"');
  assert.equal(libraryRequests.at(-1).parent,'项目交付/阶段一');
  await click('最近','.library-spaces');
  await click('阶段一','.library-recent-list');
  await until('document.querySelector(".library-breadcrumb h2")?.textContent==="阶段一"');
  assert.equal(libraryRequests.at(-1).parent,'项目交付/阶段一');
  await click('返回上一级');
  await until('document.querySelector(".library-breadcrumb h2")?.textContent==="项目交付"');
  assert.deepEqual(await read(projectRows),expected);
  await collection('个人资料');
  holdRead=true;
  await open('培训说明.pdf');
  await until('document.querySelector(".library-document-content")?.textContent.includes("正在读取")');
  assert.equal(await read('document.querySelector(".lib-reading-head .library-picker").disabled'),false);
  await collection('团队资料');
  await until('!document.querySelector(".library-document")');
  await delay(100);
  assert.equal(cancelled.length,1);
  holdRead=false;
  await open('培训说明.pdf');
  await until('Boolean(document.querySelector(".library-document .pdf-reader .pdf-page-wrap[data-ready=true] canvas"))');
  assert.equal(await read('document.querySelectorAll(".library-document iframe").length'),0);
  assert.equal(await read('document.querySelectorAll(".lib-reading-scroll button").length'),2);
  await delay(800);
  await snapshot('library-pdf');
  await click('工作说明','.lib-reading-scroll');
  await until('document.querySelector(".library-document-content")?.textContent.includes("正文内容可见")');
  await click('返回列表');
  await click('资料库操作');await click('断开连接','.library-menu');
  await click('断开','dialog[open]');
  await until('document.querySelector(".library-connection input[type=text]")?.value==="employee"');
  assert.equal(await read('document.querySelector(".library-connection input[type=url]").value'),'https://library.example');
  assert.equal(await read('document.querySelector(".library-connection [aria-pressed=true]").textContent'),'LDAP 账号');
  await snapshot('library-ldap-reconnect');
  await click('邮箱账号','.library-connection');
  await until('document.querySelector(".library-connection input[type=email]")?.value==="employee"');
  await source('tencent-docs','个人文件');
  await click('切换目录');await click('个人文件','.library-collections');
  await until('Boolean('+fileButton('培训说明.pdf')+')');
  assert.ok(libraryRequests.some(request=>request.source==='tencent-docs'&&request.collection==='@personal'));
  await until('document.querySelectorAll(".lib-books .library-cover").length===24');
  assert.ok(await read('(()=>{const h=document.querySelector(".library-breadcrumb h2");return h.clientWidth>=h.scrollWidth})()'));
  assert.ok(await read(`(()=>{
    const covers=[...document.querySelectorAll(".lib-books .library-cover")].map(el=>el.getBoundingClientRect());
    return covers.every((r,i)=>r.height>r.width && covers.slice(i+1).every(b=>r.right<=b.left||r.bottom<=b.top));
  })()`),'shelf rows must not overlap');
  await snapshot('library-tencent');
  await click('清单管理');
  assert.equal(await read('document.querySelectorAll(".library-columns .library-date,.library-columns .library-item-meta").length'),0);
  await click('立体书架');
  await rightClick('工作说明');
  assert.match(await read('document.querySelector(".library-menu").textContent'),/在原平台打开/);
  assert.doesNotMatch(await read('document.querySelector(".library-menu").textContent'),/重命名|回收站/);
  await click('切换目录');await click('协作空间','.library-collections');
  await click('产品协作');
  await until('Boolean('+fileButton('培训说明.pdf')+')');
  await click('清单管理');
  assert.deepEqual(await read('[...document.querySelectorAll(".library-row .library-item-meta")].map(e=>e.textContent)'),['pdf','md']);
  await click('立体书架');
  await mark('培训说明.pdf');
  await mark('工作说明',true);
  await until('document.querySelectorAll(".library-selected").length===2');
  await click('添加到当前对话');
  await until('document.querySelector(".library-notice")?.textContent.includes("已添加 2 份资料")');
  const refs=(await rpc('conversation.get',{conversation_id:cid})).meta.knowledge_refs;
  assert.deepEqual(refs.map(ref=>[ref.source,ref.collection_id,ref.item_id]),[['tencent-docs','space','document'],['tencent-docs','space','text']]);
  await source('lexiang','团队');
  await click('切换目录');await click('团队','.library-collections');
  await click('产品团队','.library-list-view');
  await click('团队知识库');
  await until('Boolean('+fileButton('工作说明')+')');
  assert.equal(await read('[...document.querySelectorAll(".library-toolbar button")].some(el=>el.textContent.trim()==="上传文件")'),false);
  await open('工作说明');
  await until('document.querySelector(".library-document-content")?.textContent.includes("正文内容可见")');
  await snapshot('library-document');
  await click('浏览子页面','.library-document-tools');
  await until('Boolean('+fileButton('协作流程')+')');
  assert.ok(libraryRequests.some(request=>request.source==='lexiang'&&request.parent==='text'));
  tencentAccount='alternate-account';
  await source('tencent-docs','个人文件');
  await until('document.querySelector(".library-heading")?.textContent.includes("协作空间")');
  assert.equal(await read('Boolean('+fileButton('工作说明')+')'),false);
  await source('lexiang','团队');
  window.setMinimumSize(0,0);
  window.setSize(980,760);
  window.webContents.setZoomFactor(1.25);
  await rpc('themes.appearance',{value:{mode:'dark',reading:{}}});
  await until('document.documentElement.dataset.theme==="dark"');
  await snapshot('library-narrow-dark');
  await source('local','公共资料');
  await click('切换目录');await click('公共资料','.library-collections');
  await open('交接资料');
  await until('document.querySelectorAll(".lib-books .library-cover").length===16');
  assert.ok(await read(`(()=>{
    const tree=document.querySelector(".lib-folder-tree").getBoundingClientRect();
    const books=document.querySelector(".lib-books").getBoundingClientRect();
    return tree.bottom<=books.top && tree.height>0 && books.height>0;
  })()`));
  await snapshot('library-local-narrow');
  await click('返回上一级');
  await until('document.querySelector(".library-heading h2")?.textContent==="公共资料"');
  await rightClick('工作说明.log');
  await click('编辑','.library-menu');
  await until('document.querySelector(".library-editor textarea")?.value.includes("可编辑的交接笔记")');
  await typeBody('已直接在资料库更新。');
  await click('保存','.library-heading');
  await until('document.querySelector(".library-document-content")?.textContent.includes("已直接在资料库更新")');
  await click('返回列表');
  await rightClick('工作说明.log');
  await click('复制','.library-menu');
  await rightClick('交接资料');
  await click('粘贴到此文件夹','.library-menu');
  await open('交接资料');
  await until('Boolean('+fileButton('工作说明.log')+')');
  await click('返回上一级');
  await until('document.querySelector(".library-heading h2")?.textContent==="公共资料"');
  window.webContents.setZoomFactor(1);
  window.setSize(1400,932);
  await rpc('themes.appearance',{value:{mode:'light',reading:{}}});
  await until('document.documentElement.dataset.theme==="light"');
  await click('返回聊天');
  await click('添加上下文');
  await click('浏览资料库');
  await until('Boolean(document.querySelector(".workspace-library .library-spaces") && '+fileButton('工作说明.log')+')');
  await read(fileButton('工作说明.log')+'.focus()');
  await read(fileButton('工作说明.log')+'.dispatchEvent(new KeyboardEvent("keydown",{key:"a",bubbles:true,ctrlKey:true}))');
  await until('document.querySelectorAll(".workspace-library .library-selected").length===3');
  await rightClick('outside.md');
  await click('取消选择','.workspace-library');
  await rightClick('工作说明.log');
  await click('添加到当前对话','.library-menu');
  await until('document.querySelector(".workspace-library .library-notice")?.textContent.includes("已添加到当前对话")');
  await snapshot('workspace-library','.workspace');
  await rpc('settings.save_model',{channel_id:'local-qa',model_id:'fixture-chat',name:'测试服务',model_name:'example-chat',api_key:'fixture',base_url:'http://127.0.0.1:1/v1'});
  await rpc('settings.select_model',{model_id:'fixture-chat'});
  await read('document.querySelector(".sidebar-utilities > button").click()');
  await until('!!document.querySelector(".account-menu [data-route=settings]")');
  await read('document.querySelector(".account-menu [data-route=settings]").click()');
  await click('模型与服务','.management-nav');
  await until('Boolean(document.querySelector(\'.model-service .model-row[aria-current="true"]\'))');
  const modelLayout=await read(`(() => {
    const row=document.querySelector('.model-service .model-row[aria-current="true"]');
    const edit=document.querySelector('.model-service button[title=编辑服务]');
    return {border:getComputedStyle(row).borderBottomWidth, edit:edit.textContent, current:row.getAttribute('aria-current')};
  })()`);
  assert.deepEqual(modelLayout,{border:'0px',edit:'',current:'true'});
  await snapshot('model-services');
  await click('编辑服务 测试服务','.model-services');
  await until('document.querySelector(".page-head h2")?.textContent==="编辑模型服务"');
  assert.equal(errors.filter(error=>/workbench_render_failed|Uncaught|Maximum update|same key/.test(error)).length,0,errors.join('\n'));
  if(process.env.COWORK_NATIVE_TEST_DATA){
    const inputs=JSON.parse(await fs.readFile(path.join(process.env.COWORK_NATIVE_TEST_DATA,'inputs.json'),'utf8'));
    const source=inputs.findLast(file=>file.payload.native_format==='docx'),deck=inputs.findLast(file=>file.payload.native_format==='pptx');
    for(const page of ['office-preview.html','sheet.html','html.html']){
      const response=await electron.net.fetch('cowork-editor://builtin/'+page);
      const csp=response.headers.get('content-security-policy');
      assert.match(csp,/default-src 'none'/);assert.match(csp,/object-src 'none'/);
      assert.equal(csp.includes('https:'),page==='html.html','only the HTML editor permits remote page assets');
    }
    await click('返回聊天');const tree=await rpc('workspace.list',{conversation_id:cid});
    const docPath=path.join(tree.root,source.name),deckPath=path.join(tree.root,deck.name);
    await fs.copyFile(source.path,docPath);await fs.copyFile(deck.path,deckPath);
    const openTimings=[];
    for(const name of [source.name,deck.name]){
      if(!await read('Boolean(document.querySelector(".file-navigator"))'))await click('工作区文件');
      await until(`[...document.querySelectorAll('.file-row')].some(row=>row.textContent===${JSON.stringify(name)})`);
      const started=performance.now();
      await read(`[...document.querySelectorAll('.file-row')].find(row=>row.textContent===${JSON.stringify(name)}).click()`);
      await until(`[...document.querySelectorAll('.workspace-tabs [role=tab]')].some(tab=>tab.getAttribute('aria-selected')==='true'&&tab.textContent.includes(${JSON.stringify(name)}))`);
      await until(`Boolean([...document.querySelectorAll('.native-office-frame[data-pending=false]')].find(frame=>!frame.closest('[hidden]')&&frame.title===${JSON.stringify('预览 '+name)}))`);
      openTimings.push({format:path.extname(name).slice(1),click_to_ready_ms:performance.now()-started});
    }
    await fs.writeFile(path.join(process.env.COWORK_NATIVE_TEST_DATA,'native-open-metrics.json'),JSON.stringify(openTimings,null,2));
    assert.equal(await read('document.querySelectorAll(".workspace-tabs").length'),1,'native preview must reuse workspace tabs');
    assert.equal(await read(`Boolean([...document.querySelectorAll('button')].find(button=>!button.closest('[hidden]')&&button.textContent==='打开应用编辑'))`),true);
    await snapshot('native-ppt-split','.workspace');
    await read('document.querySelector(".workspace-bar [title=展开工作区]").click()');
    await snapshot('native-office-workspace','.workspace');
    window.setSize(900,820);window.webContents.setZoomFactor(1.25);await rpc('themes.appearance',{value:{mode:'dark',reading:{}}});
    await until('document.documentElement.dataset.theme==="dark"');await snapshot('native-office-narrow');
    const activeTitle=await read('document.querySelector(".workspace-tabs [role=tab][aria-selected=true]").title');assert(activeTitle.includes(deck.name),'full file name remains available on the workspace tab');
    window.setSize(1400,932);window.webContents.setZoomFactor(1);await rpc('themes.appearance',{value:{mode:'light',reading:{}}});
    await click('资料库');await until('Boolean(document.querySelector(".library-source-select"))');
    await click('切换目录');await click('公共资料','.library-collections');
    const imported=await rpc('library.import',{source:'local',collection:'public',paths:[docPath,deckPath]});
    await until('window.cowork.call("jobs.get",{id:'+JSON.stringify(imported.job_id)+'}).then(job=>job.status==="completed")');
    await click('资料库操作');await click('刷新资料','.library-menu');await open(source.name);
    await until('Boolean(document.querySelector(".library-document-content .native-office-frame[data-pending=false]"))');
    await snapshot('native-office-library');
    const reader=window.webContents.mainFrame.frames.find(frame=>frame.url.includes('office-preview.html'));
    const readerUrl=reader.url;let blocked=false;
    window.webContents.on('will-frame-navigate',event=>{if(event.url==='cowork-local://file/navigation-probe/probe.html')blocked=event.defaultPrevented;});
    await reader.executeJavaScript("location.href='cowork-local://file/navigation-probe/probe.html';true");
    for(let i=0;i<100&&!blocked;i++)await delay(20);
    assert.equal(blocked,true,'native reader cross-origin navigation must be blocked');assert.equal(reader.url,readerUrl);
    await click('返回列表');assert.equal(officeDetections.length,0,'normal workspace/library preview must not detect Office');
    await open(deck.name);
    await until('Boolean(document.querySelector(".library-document-content .native-office-frame[data-pending=false]"))');
    await read('document.querySelector(".library-document-content [aria-label=阅读亮度]").click()');
    await until('Boolean(document.querySelector(".library-document-content .pdf-reader-options input"))');
    assert.equal(await read('Boolean(document.querySelector(".library-document-content .native-print-button"))'),false);
    await click('返回列表');
    pendingReviewPath=docPath;
    await read(`window.lateReview=window.cowork.call('reviews.open',{conversation_id:${JSON.stringify(cid)},id:'late-review'}).catch(()=>{});true`);
    for(let i=0;i<300&&!finishReview;i++)await delay(20);
    assert.equal(typeof finishReview,'function','review open must reach the backend');
    const loaded=new Promise(resolve=>window.webContents.once('did-finish-load',resolve));window.webContents.reload();await loaded;
    finishReview();
    for(let i=0;i<300&&!nativeReleases.includes(pendingReviewResult.payload.native_lease);i++)await delay(20);
    assert(nativeReleases.includes(pendingReviewResult.payload.native_lease),'a review result arriving after reload must release its native lease');
    console.log('NATIVE_OFFICE_WORKSPACE_LIBRARY_OK');
  }
  clearTimeout(deadline);console.log('DOCUMENT_LIBRARY_OK');await rpc('app.quit');
}
require('../electron/main.cjs');

const {app,BrowserWindow,protocol,net,session}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url');
const {FileHost}=require('../electron/files.cjs');
const root=path.resolve(__dirname,'../..'),data=process.env.COWORK_NATIVE_TEST_DATA,host=new FileHost(),delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
protocol.registerSchemesAsPrivileged(['cowork-editor','cowork-local'].map(scheme=>({scheme,privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true}})));
app.setPath('userData',path.join(data,'browser'));const deadline=setTimeout(()=>{console.error('Native fixture timeout');app.exit(2);},100000);
app.whenReady().then(async()=>{
  protocol.handle('cowork-editor',request=>net.fetch(pathToFileURL(path.join(root,'web/editors/dist',new URL(request.url).pathname.slice(1))).href));
  let pendingFile;
  protocol.handle('cowork-local',async request=>{if(pendingFile)await pendingFile;return host.response(request,net.fetch);});
  const external=[];session.defaultSession.webRequest.onBeforeRequest((details,callback)=>{if(/^https?:/.test(details.url)){external.push(details.url);callback({cancel:true});}else callback({});});
  // Test normal compositing as well: offscreen mode runs animation frames in
  // visibility:hidden iframes and masks the pending-preview readiness deadlock.
  const offscreen=process.env.COWORK_NATIVE_OFFSCREEN==='1';
  const window=new BrowserWindow({width:1200,height:850,show:false,webPreferences:{offscreen,backgroundThrottling:false}}),read=code=>window.webContents.executeJavaScript(code);
  window.webContents.on('console-message',(_event,...args)=>{if(/native_preview_ready|Uncaught|Error/.test(String(args)))console.log(String(args));});
  await window.loadFile(path.join(data,'dist/index.html'));
  const inputs=JSON.parse(await fs.readFile(path.join(data,'inputs.json'),'utf8')).map(file=>host.register(file));
  async function until(code,timeout=20000){const start=Date.now();while(Date.now()-start<timeout){if(await read(code))return;await delay(20);}throw Error('timeout '+code+' '+JSON.stringify(await read('({events,calls})')));}
  async function frameFor(index){const id=inputs[index].id;const frames=window.webContents.mainFrame.frames.filter(frame=>frame.url.includes('cowork-editor://'));for(const frame of frames){if(await frame.executeJavaScript(`window.coworkEditor.getViewState().session===${JSON.stringify(id)}`))return frame;}throw Error('frame missing '+index);}
  async function ready(index){await until(`events.some(e=>['previewLoaded','editorLoaded'].includes(e.method)&&e.args[0]===${JSON.stringify(inputs[index].id)})`);await until(`[...document.querySelectorAll('.native-office-surface:not([hidden])>.file-preview iframe[data-pending=false]')].some(frame=>frame.title===${JSON.stringify('预览 '+inputs[index].name)})`);}
  async function snapshot(name){await delay(80);await fs.writeFile(path.join(data,name+'.png'),(await window.webContents.capturePage()).toPNG());}
  if(!offscreen){
    // A normal hidden window supplies no paints. All format engines must still
    // acknowledge initialized content so the parent can reveal the ready frame.
    const timings=[];
    await read('window.loadFiles('+JSON.stringify(inputs)+')');
    for(let i=0;i<inputs.length;i++){
      const started=performance.now();if(i)await read('window.selectFile('+i+')');await ready(i);
      const frame=await frameFor(i);
      if(['docx','pptx'].includes(inputs[i].payload.native_format)){
        const rendered=await frame.executeJavaScript('({text:document.getElementById("document").textContent,body:document.body.dataset.slideMode,width:document.documentElement.clientWidth,height:document.getElementById("viewport").clientHeight})');
        assert(rendered.text.trim().length>20,JSON.stringify(rendered));
      }
      else assert(await frame.executeJavaScript('Boolean(window.coworkEditor.getViewState().session)'));
      timings.push({format:inputs[i].payload.native_format,total_ms:performance.now()-started});
    }
    assert.equal(await read('calls.some(c=>c.method==="file.renderers")'),false);assert.deepEqual(external,[]);
    await fs.writeFile(path.join(data,'metrics-normal.json'),JSON.stringify(timings,null,2));
    clearTimeout(deadline);window.destroy();console.log('NATIVE_OFFICE_PREVIEW_OK '+JSON.stringify({offscreen,data,timings}));app.exit(0);return;
  }
  await read('window.loadFiles('+JSON.stringify(inputs)+')');await ready(0);
  assert.equal(await read('calls.some(c=>c.method==="file.renderers")'),false);
  let word=await frameFor(0);assert.match(await word.executeJavaScript('document.body.textContent'),/正文验证/);
  await word.executeJavaScript(`window.coworkEditor.command({type:'find',query:'正文验证'});`);
  await until(`events.some(e=>e.method==='previewState'&&e.args[0]===${JSON.stringify(inputs[0].id)}&&e.args[1].matches===32)`);
  await snapshot('word-native');
  await word.executeJavaScript('document.getElementById("viewport").scrollTop=500');await delay(150);
  const wordScroll=await word.executeJavaScript('window.coworkEditor.getViewState().scrollY');assert(wordScroll>100);
  let releaseFile;
  pendingFile=new Promise(resolve=>{releaseFile=resolve;});
  const panel='.native-office-surface:not([hidden])>.file-preview';
  const narrowStyle=await window.webContents.insertCSS('.file-preview:has(iframe[title="预览 slides.pptx"]){max-width:380px!important}');
  await read('window.selectFile(1)');
  await until(`Boolean(document.querySelector("${panel} iframe[data-pending=true]")&&document.querySelector("${panel} [aria-label=页面总览]"))`);
  assert.equal(await read(`document.querySelector("${panel} .native-office-reader").clientWidth`),380);
  assert.equal(await read(`document.querySelector("${panel} [aria-label=页面总览]").textContent`),'');
  assert.equal(await read(`Boolean(document.querySelector("${panel} .native-print-button"))`),false);
  await window.webContents.removeInsertedCSS(narrowStyle);
  releaseFile();pendingFile=undefined;
  await ready(1);const ppt=await frameFor(1);
  await ppt.executeJavaScript('window.nativeTestRetained=true');
  assert.match(await ppt.executeJavaScript('document.getElementById("document").textContent'),/第 1 页/);
  await ppt.executeJavaScript(`document.getElementById('viewport').dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true,cancelable:true}));`);
  assert.equal(await ppt.executeJavaScript('window.coworkEditor.getViewState().page'),2);
  await ppt.executeJavaScript(`document.getElementById('viewport').dispatchEvent(new WheelEvent('wheel',{deltaY:-100,ctrlKey:true,bubbles:true,cancelable:true,clientX:500,clientY:300}));`);
  assert.equal(typeof await ppt.executeJavaScript('window.coworkEditor.getViewState().zoom'),'number');
  await snapshot('ppt-native');
  const slideState=()=>ppt.executeJavaScript('window.coworkEditor.getViewState()');
  const command=value=>ppt.executeJavaScript('window.coworkEditor.command('+JSON.stringify(value)+')');
  async function panelWidth(width,mode) {
    await read('document.querySelector(".native-office-surface:not([hidden])>.file-preview .native-office-reader").style.width='+JSON.stringify(width+'px'));
    await read('document.querySelector(".native-office-surface:not([hidden])>.file-preview .native-office-reader").style.flex="none"');
    await until('events.filter(e=>e.method==="previewState"&&e.args[0]===fileInputs[1].id).at(-1)?.args[1].mode==='+JSON.stringify(mode));
  }
  await command({type:'zoom',value:'fit'});
  const stageHeight=()=>ppt.executeJavaScript('document.querySelector("#document .slide-surface").getBoundingClientRect().height');
  const withStrip=await stageHeight();
  await command({type:'strip'});
  assert((await stageHeight())>withStrip+10,'height-limited slide grows when its filmstrip closes');
  await command({type:'strip'});

  await panelWidth(639,'flow');
  assert.equal(await ppt.executeJavaScript('document.querySelector("#document .slide-caption").textContent'),'第 1 页　演示文稿 第 1 页');
  await command({type:'page',value:3});
  await ppt.executeJavaScript('document.querySelector("#viewport").scrollTop+=100');
  await delay(120);
  const anchor=await slideState();assert.equal(anchor.page,3);assert(anchor.offset>0.1);
  await panelWidth(640,'stage');assert.equal((await slideState()).page,3);
  await panelWidth(639,'flow');assert(Math.abs((await slideState()).offset-anchor.offset)<0.01);
  await panelWidth(640,'stage');await command({type:'page',value:4});
  await panelWidth(639,'flow');assert.equal((await slideState()).page,4);assert.equal((await slideState()).offset,0);
  await command({type:'overview'});
  await ppt.executeJavaScript('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  assert.equal((await slideState()).mode,'flow');assert.equal((await slideState()).page,4);
  for(const selector of ['.ppt-layout','.native-office-footer .ppt-page-number']){
    await command({type:'overview'});
    await until(`document.querySelector("${panel} [aria-label=页面总览]").getAttribute("aria-pressed")==="true"`);
    await read(`document.querySelector("${panel} ${selector}").focus()`);
    window.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});
    window.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});
    await until(`document.querySelector("${panel} [aria-label=页面总览]").getAttribute("aria-pressed")==="false"`);
    assert.equal((await slideState()).page,4);
  }
  await command({type:'find',query:'正文验证'});
  await command({type:'find',query:'正文验证',step:1});
  assert.equal(await ppt.executeJavaScript('Array.from(CSS.highlights.get("office-current"))[0]?.startContainer.parentElement.closest("[data-slide-index]")?.dataset.slideIndex'),'1');
  await command({type:'find',query:''});
  await command({type:'jump'});
  await ppt.executeJavaScript('document.querySelector("#slide-jump").lastElementChild.click()');
  assert.equal((await slideState()).page,5);
  await panelWidth(380,'flow');
  await until('!Array.from(document.querySelectorAll("button.native-print-button")).some(b=>b.offsetParent)');
  await read('document.querySelector(".native-office-surface:not([hidden])>.file-preview [title=更多文件操作]").click()');
  await until('Array.from(document.querySelectorAll("[role=menuitem]")).some(b=>b.textContent==="打印版式")');
  await read('Array.from(document.querySelectorAll("[role=menuitem]")).find(b=>b.textContent.startsWith("阅读亮度")).click()');
  await until('Boolean(document.querySelector(".pdf-reader-options input[aria-label=阅读亮度]"))');
  await read('document.querySelector(".pdf-reader-options button").click()');
  await read('document.querySelector(".native-office-surface:not([hidden])>.file-preview .native-office-reader").removeAttribute("style")');

  const count=await read('events.filter(e=>e.method==="previewLoaded").length'),start=performance.now();
  await read('window.selectFile(0)');await until(`document.querySelector('nav button[aria-current=true]').textContent===${JSON.stringify(inputs[0].name)}`);
  const warm=performance.now()-start;assert(warm<500,`warm return ${warm} ms`);assert.equal(await read('events.filter(e=>e.method==="previewLoaded").length'),count);
  assert.equal((await frameFor(0)).routingId,word.routingId,'cached tab must retain the iframe');
  await delay(100);assert(Math.abs(await word.executeJavaScript('window.coworkEditor.getViewState().scrollY')-wordScroll)<2,'cached document must retain its reading position');
  assert.equal(await ppt.executeJavaScript('window.nativeTestRetained'),true,'cache recency must not move and reload hidden iframes');
  const broken=structuredClone(inputs[0]);broken.id='failed-refresh';broken.payload.url='cowork-local://file/missing/file.docx';
  await read('window.replaceFile('+JSON.stringify(broken)+')');await until('document.querySelector(".file-update-notice")?.textContent.includes("当前内容已保留")');
  assert.equal((await frameFor(0)).routingId,word.routingId);assert.match(await word.executeJavaScript('document.getElementById("document").textContent'),/正文验证/);
  await snapshot('refresh-retained');await read('window.replaceFile('+JSON.stringify(inputs[0])+')');
  await read('window.selectFile(2)');await ready(2);const sheet=await frameFor(2);
  await sheet.executeJavaScript(`window.coworkEditor.command({type:'find',query:'预算'});`);
  await until(`events.some(e=>e.method==='previewState'&&e.args[0]===${JSON.stringify(inputs[2].id)}&&e.args[1].matches===1)`);
  await snapshot('sheet-native');
  for(let i=3;i<inputs.length;i++){
    await read('window.selectFile('+i+')');await ready(i);const frame=await frameFor(i);
    if(['xls','xlsx'].includes(inputs[i].payload.native_format))assert(await frame.executeJavaScript('Boolean(document.querySelector("#sheet-root canvas"))'));
    else assert((await frame.executeJavaScript('document.getElementById("document").textContent')).trim().length>20);
    if(inputs[i].name==='long.pptx'){
      const longCommand=value=>frame.executeJavaScript('window.coworkEditor.command('+JSON.stringify(value)+')');
      assert(await frame.executeJavaScript('document.querySelector("#document .slide-surface").clientWidth > 768'),'fit can enlarge beyond the slide’s native width');
      await longCommand({type:'layout',value:'flow'});
      await longCommand({type:'page',value:75});await delay(120);
      const mounted=await frame.executeJavaScript('({stages:document.querySelectorAll("#document .pptxv-stage").length,slots:document.querySelectorAll("#document .slide-surface").length,page:window.coworkEditor.getViewState().page,first:!!document.querySelector("#document figure:first-child .pptxv-stage")})');
      assert.equal(mounted.slots,80);assert(mounted.stages>0&&mounted.stages<10);assert.equal(mounted.first,false);assert.equal(mounted.page,75);
      await longCommand({type:'layout',value:'auto'});
    }
    await snapshot('real-'+inputs[i].payload.native_format);
  }
  const themedIndex=inputs.findLastIndex(file=>file.payload.native_format==='pptx');
  await read('window.selectFile('+themedIndex+')');await ready(themedIndex);
  window.setSize(620,780);window.webContents.setZoomFactor(1.25);await read('document.documentElement.dataset.theme="dark"');
  await until('events.filter(e=>e.method==="previewState"&&e.args[0]===fileInputs['+themedIndex+'].id).at(-1)?.args[1].mode==="flow"');
  await snapshot('narrow-dark');
  const themed=await frameFor(themedIndex);
  const canvasColor=await themed.executeJavaScript('getComputedStyle(document.getElementById("viewport")).backgroundColor');
  assert.equal(canvasColor,await read('getComputedStyle(document.querySelector(".native-office-surface:not([hidden])>.file-preview .native-office-pages")).backgroundColor'),'reader canvas follows the host theme');
  window.webContents.setZoomFactor(1.5);
  await until(`document.querySelector("${panel} [aria-label=页面总览]").textContent===""`);
  assert.equal(await themed.executeJavaScript('document.querySelector("#viewport").scrollWidth<=document.querySelector("#viewport").clientWidth+1'),true,'fit width stays within the narrow canvas');
  window.webContents.setZoomFactor(1.25);
  await until(`document.querySelector("${panel} [aria-label=页面总览]").textContent==="总览"`);
  assert.equal(await read('calls.some(c=>c.method==="file.renderers")'),false);assert.deepEqual(external,[],'native preview must make no network requests');
  await read(`[...document.querySelectorAll('button')].find(button=>button.offsetParent&&button.textContent==='打印版式').click()`);await until('calls.some(c=>c.method==="file.renderers")');
  await read('window.showReview()');await until('Boolean(document.querySelector(".review-file iframe[data-pending=false]"))');
  const releases=()=>read(`calls.filter(c=>c.method==='file.release_preview'&&c.params.url===${JSON.stringify(inputs[0].payload.url)}).length`);
  const beforeClose=await releases();
  await read(`[...document.querySelectorAll('button')].find(button=>button.textContent==='调整要求').click()`);
  await until('!document.querySelector(".review-file iframe")');
  assert.equal(await releases(),beforeClose,'switching review settings must retain the snapshot');
  await read(`[...document.querySelectorAll('button')].find(button=>button.textContent==='返回审阅').click()`);
  await until('Boolean(document.querySelector(".review-file iframe[data-pending=false]"))');
  await read('window.closeReview()');await until(`calls.filter(c=>c.method==='file.release_preview'&&c.params.url===${JSON.stringify(inputs[0].payload.url)}).length===${beforeClose+1}`);
  await read('window.holdReviewOpen=true;window.showReview()');await until('Boolean(window.resolveReviewOpen)');
  const beforeLate=await releases();
  await read('window.closeReview();window.resolveReviewOpen()');
  await until(`calls.filter(c=>c.method==='file.release_preview'&&c.params.url===${JSON.stringify(inputs[0].payload.url)}).length===${beforeLate+1}`);
  await read('window.reviewSlide=true;window.holdReviewOpen=false;window.showReview()');
  await until('Boolean(document.querySelector(".review-file .ppt-layout"))');
  await read('document.querySelector(".review-file [aria-label=阅读亮度]").click()');
  await until('Boolean(document.querySelector(".review-file .pdf-reader-options input"))');
  assert(await read('Boolean(document.querySelector(".review-file .native-print-button"))'));
  await fs.writeFile(path.join(data,'metrics.json'),JSON.stringify({offscreen,warm_ms:warm,events:await read('events.filter(e=>e.method==="previewLoaded")'),network_requests:external.length},null,2));
  clearTimeout(deadline);window.destroy();console.log('NATIVE_OFFICE_PREVIEW_OK '+JSON.stringify({offscreen,warm_ms:warm,data}));app.exit(0);
}).catch(error=>{console.error(error?.stack||error);clearTimeout(deadline);app.exit(1);});

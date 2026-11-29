import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';

test('SkillHub keeps publisher identity through selection, install and links', {timeout:60000}, async () => {
  const require=createRequire(import.meta.url), desktop=fileURLToPath(new URL('../',import.meta.url));
  const qa=path.resolve(desktop,'../.tmp/ai-skills-update/ui');
  await fs.mkdir(qa,{recursive:true});
  const data=await fs.mkdtemp(path.join(qa,'case-'));
  const source=name=>JSON.stringify(path.join(desktop,'src',name).replaceAll('\\','/'));
  try {
    await fs.writeFile(path.join(data,'entry.tsx'),`
import React from 'react';import {createRoot} from 'react-dom/client';
import SkillHub from ${source('management/SkillHub.tsx')};
import ${source('styles.css')};import ${source('management.css')};
window.calls=[];
const installed={'publisher-one/sample':{name:'first',slug:'sample',namespace:'publisher-one',version:'1.0',source_status:'verified'},'/legacy':{name:'旧版本技能',slug:'legacy',namespace:'',version:'0.9',source_status:'unresolved'}};
window.cowork={call:async(method,p)=>{
  window.calls.push({method,p});
  if(method==='skillhub.search')return {installed,categories:[],list:{total:2,skills:[
    {slug:'sample',namespace:'publisher-one',name:'文档助手',description:'第一位发布者维护的文档处理技能。',version:'1.0'},
    {slug:'sample',namespace:'publisher-two',name:'文档助手',description:'另一位发布者维护的同名技能，独立查看和安装。',version:'2.0'}]}};
  if(method==='skillhub.detail')return {installed,namespace:p.namespace,skill:{displayName:'文档助手',summary:'所选发布者：'+p.namespace},latestVersion:{version:p.namespace==='publisher-one'?'1.0':'2.0'},versions:[]};
  if(method==='skillhub.install'){installed[p.namespace+'/'+p.slug]={name:'second',slug:p.slug,namespace:p.namespace,version:p.version,source_status:'verified'};return {installed:{...installed},message:'已安装'};}
  if(method==='external.open'||method==='skillhub.refresh')return {};
  throw Error(method);
}};
createRoot(document.getElementById('root')).render(<main className="management-content" style={{height:'100vh',overflow:'auto',background:'var(--bg)',color:'var(--text)'}}><SkillHub back={()=>{}} mine={()=>{}} onError={message=>{throw Error(message)}}/></main>);
`);
    await fs.writeFile(path.join(data,'index.html'),'<meta charset="utf-8"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
    await build({configFile:false,root:data,base:'./',logLevel:'silent',resolve:{alias:{react:path.join(desktop,'node_modules/react'),'react-dom':path.join(desktop,'node_modules/react-dom')}},esbuild:{jsx:'automatic'},build:{outDir:path.join(data,'dist')}});
    await fs.writeFile(path.join(data,'fixture.cjs'),`
const {app,BrowserWindow}=require('electron'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
app.setPath('userData',path.join(__dirname,'profile'));let w;const deadline=setTimeout(()=>app.exit(1),25000);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
app.whenReady().then(async()=>{
 w=new BrowserWindow({show:false,width:1080,height:760,webPreferences:{offscreen:true}});await w.loadFile(path.join(__dirname,'dist/index.html'));
 const run=code=>w.webContents.executeJavaScript(code);
 async function waitFor(code){for(let i=0;i<100;i++){if(await run(code))return;await delay(20);}throw Error('UI did not settle: '+code);}
 async function screenshot(name){if(!process.env.COWORK_SKILLHUB_SCREENSHOTS)return;await delay(150);await fs.mkdir(process.env.COWORK_SKILLHUB_SCREENSHOTS,{recursive:true});await fs.writeFile(path.join(process.env.COWORK_SKILLHUB_SCREENSHOTS,name+'.png'),(await w.webContents.capturePage()).toPNG());}
 await waitFor("document.querySelectorAll('.resource-card').length===2");
 assert.deepEqual(await run("Array.from(document.querySelectorAll('.resource-actions button'),b=>b.textContent)"),['查看','安装']);
 assert.equal(await run("document.body.innerText.includes('发布者待核对')"),true);
 await screenshot('skillhub-publishers');
 await run("document.querySelectorAll('.resource-title')[1].click()");
 await waitFor("Boolean(document.querySelector('.skillhub-detail'))");
 assert.equal(await run("window.calls.findLast(c=>c.method==='skillhub.detail').p.namespace"),'publisher-two');
 assert.equal(await run("document.querySelector('.page-head .primary').disabled"),false);
 await run("document.querySelector('.skillhub-detail > button').click()");await delay(20);
 assert.equal(await run("window.calls.findLast(c=>c.method==='external.open').p.url"),'https://skillhub.cn/skills/publisher-two/sample');
 await run("document.querySelector('.page-head .primary').click()");
 await waitFor("document.querySelector('.page-head .primary').textContent==='已安装'");
 assert.deepEqual(await run("window.calls.findLast(c=>c.method==='skillhub.install').p"),{slug:'sample',namespace:'publisher-two',version:'2.0',explicit_version:false});
 await screenshot('skillhub-detail');
 await run("document.querySelector('.back-link').click()");await waitFor("document.querySelectorAll('.resource-card').length===2");
 assert.deepEqual(await run("Array.from(document.querySelectorAll('.resource-actions small'),e=>e.textContent)"),['已安装 1.0','已安装 2.0']);
 w.setSize(860,640);w.webContents.setZoomFactor(1.5);await run("document.documentElement.dataset.theme='dark'");await delay(150);
 assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'),true);
 await screenshot('skillhub-dark-narrow');
 console.log('SKILLHUB_UI_OK');
}).then(()=>{clearTimeout(deadline);w?.destroy();app.exit(0);}).catch(error=>{console.error(error);clearTimeout(deadline);w?.destroy();app.exit(1);});
`);
    const env={...process.env,TEMP:data,TMP:data};delete env.ELECTRON_RUN_AS_NODE;
    const child=spawn(require('electron'),[path.join(data,'fixture.cjs')],{env,windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe']});
    let output='';child.stdout.on('data',v=>output+=v);child.stderr.on('data',v=>output+=v);
    const code=await new Promise((resolve,reject)=>{child.on('exit',resolve);child.on('error',reject);});
    assert.equal(code,0,output);assert.match(output,/SKILLHUB_UI_OK/);
  } finally {
    assert.ok(path.resolve(data).startsWith(qa+path.sep));
    await fs.rm(data,{recursive:true,force:true,maxRetries:3,retryDelay:100});
  }
});

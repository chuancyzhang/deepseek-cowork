import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),directory=path.dirname(fileURLToPath(import.meta.url));

async function runFixture({longHistory=false,chatSources=false,sidebarRunsOnly=false,enterpriseLoginOnly=false,projectFoldersOnly=false,taskNoticesOnly=false,settingsOnly=false,setup}={}) {
  const root=process.env.COWORK_QA_ROOT||path.resolve(directory,'../../.tmp/navigation-tests');await mkdir(root,{recursive:true});
  const data=await mkdtemp(path.join(root,'case-'));
  try{
    const env={...process.env,COWORK_APP_DATA_DIR:data,APPDATA:path.join(data,'roaming'),LOCALAPPDATA:path.join(data,'local'),TEMP:data,TMP:data};delete env.ELECTRON_RUN_AS_NODE;
    if(longHistory)env.COWORK_TEST_LONG_HISTORY='1';
    if(chatSources)env.COWORK_TEST_CHAT_SOURCES='1';
    if(setup)env.COWORK_TEST_SETUP=setup;
    if(sidebarRunsOnly) env.COWORK_TEST_SIDEBAR_RUNS='1';
    if(settingsOnly) env.COWORK_TEST_SETTINGS='1';
    if(projectFoldersOnly) env.COWORK_NAVIGATION_PROJECT_FOLDERS_ONLY='1';
    if(taskNoticesOnly) env.COWORK_TEST_TASK_NOTICES='1';
    if(enterpriseLoginOnly){
      env.COWORK_NAVIGATION_ENTERPRISE_LOGIN_ONLY='1';
      const {PluginHost}=require('../electron/plugins.cjs');
      const host=new PluginHost(data,path.resolve(directory,'../plugins/writing'));
      const preview=await host.preview(path.resolve(directory,'../examples/workbench'));
      await host.apps.save({token:preview.token});
    }
    const child=spawn(require('electron'),[path.join(directory,'navigation.fixture.cjs')],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let output='';child.stdout.on('data',chunk=>output+=chunk);child.stderr.on('data',chunk=>output+=chunk);
    const code=await new Promise((resolve,reject)=>{child.on('exit',resolve);child.on('error',reject);});
    const marker=setup?/SETUP_OK[^\r\n]*/:longHistory?/LONG_HISTORY_OK[^\r\n]*/:sidebarRunsOnly?/SIDEBAR_RUNS_OK/:settingsOnly?/SETTINGS_OK/:taskNoticesOnly?/TASK_NOTICES_OK/:projectFoldersOnly?/PROJECT_FOLDERS_OK/:enterpriseLoginOnly?/ENTERPRISE_LOGIN_OK/:/NAVIGATION_OK[^\r\n]*/;
    const expected=chatSources ? /CHAT_SOURCES_OK[^\r\n]*/ : marker;
    assert.equal(code,0,output);assert.match(output,expected);
    console.log(output.match(expected)?.[0]);
  }finally{await rm(data,{recursive:true,force:true,maxRetries:5,retryDelay:300});}
}
for (const setup of ['personal','enterprise']) {
  test(setup+' first-use setup preserves the original chat',{skip:!process.env.COWORK_PYTHON,timeout:60000},()=>runFixture({setup}));
}
test('scheduled history opens without taking over the sidebar and batch moves undo together',{skip:!process.env.COWORK_PYTHON,timeout:90000},()=>runFixture({sidebarRunsOnly:true}));
test('task notifications keep independent unread marks and reveal their own reply',{skip:!process.env.COWORK_PYTHON || process.platform!=='win32',timeout:90000},()=>runFixture({taskNoticesOnly:true}));
test('navigation keeps native menus, fences search replies and targets background runs without moving drafts',{skip:!process.env.COWORK_PYTHON,timeout:90000},()=>runFixture());
test('project folders recover inline and open same-name files independently',{skip:!process.env.COWORK_PYTHON,timeout:90000},()=>runFixture({projectFoldersOnly:true}));
test('packaged enterprise login, personal binding and in-place enterprise model sync',{skip:!process.env.COWORK_PYTHON,timeout:30000},()=>runFixture({enterpriseLoginOnly:true}));
test('settings routes preserve drafts, field targets and the visible diagnostic result',{skip:!process.env.COWORK_PYTHON,timeout:90000},()=>runFixture({settingsOnly:true}));

test('chat sources jump to saved answers and return with the draft intact',{skip:!process.env.COWORK_PYTHON,timeout:90000},()=>runFixture({chatSources:true}));
test('long history scrolls in both directions, jumps to a question and copies a complete large answer',{skip:!process.env.COWORK_PYTHON,timeout:90000},()=>runFixture({longHistory:true}));

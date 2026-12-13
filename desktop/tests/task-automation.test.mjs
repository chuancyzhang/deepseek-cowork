import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';
const require=createRequire(import.meta.url),directory=path.dirname(fileURLToPath(import.meta.url));

test('automation editor preserves drafts, distinguishes launch sources and keeps paused plans editable',{timeout:60000},async()=>{
  const desktop=path.resolve(directory,'..'),root=path.resolve(process.env.COWORK_QA_ROOT || path.join(desktop,'../.tmp/task-automation'),'renderer');
  await mkdir(root,{recursive:true});const data=await mkdtemp(path.join(root,'case-'));
  assert.ok(data.startsWith(root+path.sep));
  try {
    const modulePath=name=>JSON.stringify(path.join(desktop,'src',name).replaceAll('\\','/'));
    await writeFile(path.join(data,'entry.tsx'),`
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import RunHistory from ${modulePath('management/RunHistory.tsx')};
import Capabilities from ${modulePath('management/Capabilities.tsx')};
import MessageBubble from ${modulePath('MessageBubble.tsx')};
import {ReusableTaskDialog,TaskReview} from ${modulePath('ReusableTask.tsx')};
import {TeamTrial} from ${modulePath('management/TeamTrial.tsx')};
import {taskInProject} from ${modulePath('reusableTasks.ts')};
import {StoreContext} from ${modulePath('host/context.tsx')};
import {HostStore} from ${modulePath('host/store.ts')};
import ${modulePath('styles.css')};
import ${modulePath('management.css')};
const store=new HostStore(),listeners=new Set(),clone=value=>JSON.parse(JSON.stringify(value));
let task={id:'weekly-report',model_id:'A',revision:2,name:'周报整理',description:'每周归纳项目进展与待办事项。',prompt:'整理项目进展，列出已完成事项与下周计划。',skill_names:[],execution_mode:'chat',workspace_dir:'',schedule:{enabled:false,schedule_type:'weekly',schedule_summary:'每周一 09:00',weekdays:[0],time_of_day:'09:00',timezone:'Asia/Shanghai',timezone_label:'Asia/Shanghai',prompt_mode:'custom',custom_prompt:'汇总过去一周的进展，保存为周报。'},configuration_issues:[]};
window.calls=[];window.opened=[];window.failSave=false;window.taskInProject=taskInProject;
store.set('settings',{models:[{id:'A',label:'企业服务 / 周报助手'},{id:'B',label:'个人服务 / 通用模型'}],selected_model_id:'B',projects:[{name:'销售',path:'D:/sales'}]});
store.set('navigation:selected','source');
store.set(store.sessionKey('current','source'),{id:'source',meta:{selected_model_id:'A'}});
const shelves=new Map();
const legacy='form:examples:'+JSON.stringify(['run','d:/sales','shared']);
store.set(legacy,[{sample:'只在销售项目出现',expected:'老例子'}]);
window.legacyExample=()=>store.values.get(legacy);
window.openGlobal=path=>{
  task={...task,id:'shared',workspace_dir:'',name:'通用任务',requires_files:false};
  store.set('reusableTask:dialog',{kind:'run',task,project:{path,name:path.split('/').at(-1)}});
};
window.emit=event=>listeners.forEach(listener=>listener([event]));
window.cowork={onEvents:listener=>{listeners.add(listener);return()=>listeners.delete(listener);},call:async(method,p={})=>{
  window.calls.push({method,p:clone(p)});
  if(method==='favorites.list')return task?[clone(task)]:[];
  if(method==='reviews.save'){
    const draft=p.value;
    task={name:draft.name,prompt:draft.prompt,reusable:true,requires_files:draft.requires_files,model_id:'A',
      execution_mode:'workspace',workspace_dir:'D:/sales',skill_names:[],id:'method',revision:1};
    window.emit({event:'schedule_changed'});return clone(task);
  }
  if(method==='dialog.choose')return ['D:/new.csv'];
  if(method==='studio.get')return shelves.get(p.scope)||{revision:-1,value:[]};
  if(method==='studio.set'){
    const saved={revision:p.revision+1,value:clone(p.value)};
    shelves.set(p.scope,saved);
    return saved;
  }
  if(method==='studio.simplify')return {changes:'合并地区统计',prompt:'精简地区统计'};
  if(method==='studio.trial'){
    if(p.sample==='PENDING')return {job_id:'pending'};
    if(!window.tried){window.tried=true;throw Error('样例失败');}
    return {before:'华东销售额 20 万元',after:'华东销售额 20 万元，退款率 2%',source:'所选文件'};
  }
  if(method==='jobs.get')return {id:'pending',status:'running'};
  if(method==='jobs.cancel')return {};
  if(method==='favorites.reuse')return {status:'queued',conversation_id:'fresh-chat',run_id:'fresh-result'};
  if(method==='skills.list')return [{name:'data-analysis',display_name:'数据分析'}];
  if(method==='favorites.save'){
    if(window.failSave){window.failSave=false;task={...task,revision:task.revision+1,name:'另一处修改的名称',description:'最新版本的用途'};throw Error('任务已变化，请重新读取后合并修改；当前输入尚未保存。');}
    if(p.value.id&&p.value.revision!==task.revision)throw Error('任务已变化，请读取最新版本。');
    const value=clone(p.value);
    if(value.reusable || task?.reusable){
      task={...(value.id?task:{skill_names:[]}),...value,id:'method',revision:(value.id?task.revision:0)+1};
      window.emit({event:'schedule_changed'});return clone(task);
    }
    task={...task,...value,id:value.id||'new-task',revision:(task?.revision||0)+1,
      schedule:value.schedule===null?null:{...task?.schedule,...value.schedule},configuration_issues:[]};return clone(task);
  }
  if(method==='favorites.run')return {status:'queued',conversation_id:p.source==='schedule'?'scheduled-chat':'task-chat',run_id:'fixture'};
  if(method==='favorites.delete'){task=null;return {deleted:true};}
  if(method==='favorites.history')return [
    {id:'failure',favorite_id:'weekly-report',favorite_name:'周报整理',status:'completed',delivery_status:'failed',delivery_error:'消息渠道暂不可用',issue:true,session_id:'failed-chat',started_at:1794906100},
    {id:'history',favorite_id:'weekly-report',favorite_name:'周报整理',status:'running',waiting_for_input:true,session_id:'scheduled-chat',started_at:1794906000}
  ].filter(row=>p.result_filter!=='issue'||row.issue);
  throw Error(method);
}};
function Fixture(){const [kind,setKind]=useState('favorites'),[failure,setFailure]=useState('');window.setKind=setKind;
  if(kind.startsWith('team-'))return <TeamTrial id={kind} team={{goal:kind,order:'sequential',roles:[{name:'校对',duty:'检查'}]}}/>;
  return <StoreContext.Provider value={store}><div className="management-layout" style={{height:'100vh',background:'var(--bg)',color:'var(--text)'}}><nav className="management-nav"><button className={kind==='favorites'?'selected':''} onClick={()=>setKind('favorites')}>常用任务</button><button className={kind==='schedule_history'?'selected':''} onClick={()=>setKind('schedule_history')}>运行记录</button></nav><main className="management-content">{failure&&<p role="alert">{failure}</p>}{kind==='schedule_history'?<RunHistory openConversation={id=>window.opened.push(id)}/>:<Capabilities key={kind} kind={kind} onError={setFailure} onDirty={()=>{}} confirm={async()=>1} openConversation={id=>window.opened.push(id)}/>}</main></div></StoreContext.Provider>;
}
function Answer(){
  const [value,setValue]=useState(null);
  const open=(action,message)=>{if(action==='task')setValue({name:'整理周报',prompt:'按地区汇总，核对退款。',requires_files:true,local:true})};
  return <><MessageBubble cid="source" active={false} message={{id:'answer',role:'assistant',content:'本周华东区销售额为 20 万元。'}} onAction={open} onFile={()=>{}}/>
    {value&&<div className="review-workspace"><TaskReview cid="source" modelId="A" project={{path:'D:/sales',name:'销售'}}
      value={value} change={setValue} disabled={false} save={async()=>{await window.cowork.call('reviews.save',{value});setValue(null)}}/>
      <button onClick={()=>setValue(null)}>关闭草稿</button></div>}</>;
}
createRoot(document.getElementById('root')).render(<StoreContext.Provider value={store}>
  <Fixture/><Answer/>
  <ReusableTaskDialog openConversation={id=>window.opened.push(id)}/>
</StoreContext.Provider>);`);
    await writeFile(path.join(data,'index.html'),'<meta charset="utf-8"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
    await build({configFile:false,root:data,base:'./',logLevel:'silent',resolve:{alias:{react:path.join(desktop,'node_modules/react'),'react-dom':path.join(desktop,'node_modules/react-dom')}},esbuild:{jsx:'automatic'},build:{outDir:path.join(data,'dist'),rollupOptions:{input:path.join(data,'index.html')}}});
    const env={...process.env,COWORK_AUTOMATION_TEST_DATA:data,TEMP:data,TMP:data};delete env.ELECTRON_RUN_AS_NODE;
    const child=spawn(require('electron'),[path.join(directory,'task-automation.fixture.cjs')],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let output='';child.stdout.on('data',chunk=>output+=chunk);child.stderr.on('data',chunk=>output+=chunk);
    const code=await new Promise((resolve,reject)=>{child.on('exit',resolve);child.on('error',reject);});
    assert.equal(code,0,output);assert.match(output,/TASK_AUTOMATION_FIXTURE_OK/);
  } finally {await rm(data,{recursive:true,force:true,maxRetries:3});}
});

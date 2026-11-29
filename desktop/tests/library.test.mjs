import test from 'node:test';
import assert from 'node:assert/strict';
import {libraryCollections,librarySpaces,appendLibraryRows} from '../src/management/libraryCatalog.ts';
import {operation} from '../src/managementApi.ts';

test('a library shared through multiple spaces is listed once with its memberships',()=>{
  const items=libraryCollections({mine:[{id:'a',name:'个人库'}],others:[{id:'b',name:'共享库'}],shared:[{id:'a',organization_id:'one'},{id:'b',name:'共享库',organization_id:'one'},{id:'b',organization_id:'two'}],organizations:[{id:'one',name:'团队一'},{id:'two',name:'团队二'}]});
  assert.equal(items.length,2);assert.equal(items[0].group,'mine');assert.equal(items[1].group,'shared');
  assert.deepEqual(items[1].sharedWith,['团队一','团队二']);
  assert.equal(libraryCollections({mine:[{id:'personal'}],others:[{id:'space'}]})[1].group,'shared');
});

test('leaving a file cancels its job even if the receipt arrives after navigation',async()=>{
  let receipt;const cancelled=[];let listeners=0;
  global.window={cowork:{call:async(method,p)=>{
    if(method==='library.read')return new Promise(resolve=>receipt=resolve);
    if(method==='jobs.cancel'){cancelled.push(p.id);return {};}
    throw Error(method);
  },onEvents:()=>{listeners++;return ()=>listeners--;}}};
  const controller=new AbortController();const pending=operation('library.read',{},undefined,controller.signal);
  controller.abort();receipt({job_id:'old'});
  await assert.rejects(pending,{name:'AbortError'});
  assert.deepEqual(cancelled,['old']);assert.equal(listeners,0);
});

test('binary preview results are authorized by the host and storage errors settle observers',async()=>{
  const calls=[];let listener;let listeners=0;
  global.window={cowork:{call:async(method,p)=>{
    calls.push([method,p]);
    if(method==='library.read')return {job_id:'pdf'};
    if(method==='jobs.get')return {id:'pdf',status:'completed',result:{kind:'library_preview'}};
    if(method==='library.read_result')return {payload:{url:'cowork-local://authorized'}};
  },onEvents:callback=>{listener=callback;listeners++;return ()=>listeners--;}}};
  const result=await operation('library.read',{source:'weknora'});
  assert.equal(result.payload.url,'cowork-local://authorized');assert.equal(listeners,0);
  assert.deepEqual(calls.at(-1),['library.read_result',{source:'weknora',job_id:'pdf'}]);
  window.cowork.call=async method=>method==='library.read'?{job_id:'failed'}:{id:'failed',status:'running'};
  const pending=operation('library.read',{});await new Promise(resolve=>setImmediate(resolve));
  listener([{event:'job',data:{id:'failed',status:'failed',error:'无法保存'}}]);
  await assert.rejects(pending,/无法保存/);assert.equal(listeners,0);
});

test('cancelled local and remote native previews release results that arrive after navigation',async()=>{
  for(const source of ['local','weknora']) {
    let deliver;const released=[];
    global.window={cowork:{call:async(method,p)=>{
      if(method==='file.release_preview'){released.push(p.url);return {};}
      if(source==='local'&&method==='library.read'||method==='library.read_result')return new Promise(resolve=>deliver=resolve);
      if(method==='library.read')return {job_id:'native'};
      if(method==='jobs.get')return {id:'native',status:'completed',result:{kind:'library_preview'}};
      throw Error(method);
    },onEvents:()=>()=>{}}};
    const controller=new AbortController(),pending=operation('library.read',{source},undefined,controller.signal);
    await new Promise(resolve=>setImmediate(resolve));controller.abort();
    deliver({payload:{native_snapshot:true,url:'cowork-local://native'}});
    await assert.rejects(pending,{name:'AbortError'});
    assert.deepEqual(released,['cowork-local://native']);
  }
});


test('space membership survives a resource also owned by the user',()=>{
  const catalog={mine:[{id:'a',name:'我的库'}],shared:[{id:'a',organization_id:'finance',name:'我的库'},{id:'a',organization_id:'hr',name:'我的库'}],organizations:[{id:'finance',name:'财务部'},{id:'hr',name:'人力资源'},{id:'empty',name:'空空间'}]};
  assert.equal(libraryCollections(catalog).length,1);
  assert.equal(libraryCollections(catalog,'org:finance').length,1);
  assert.equal(libraryCollections(catalog,'org:hr').length,1);
  assert.equal(librarySpaces(catalog).length,3);
  assert.equal(libraryCollections(catalog,'org:empty').length,0);
  assert.equal(appendLibraryRows([{id:'a'}],[{id:'a'},{id:'b'}]).length,2);
});

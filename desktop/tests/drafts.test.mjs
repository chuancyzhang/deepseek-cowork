import assert from 'node:assert/strict';
import test from 'node:test';
import { Drafts } from '../src/drafts.ts';
import { WorkspaceSaves } from '../src/host/workspaceSaves.ts';

function fixture() {
  const journal = new Map();
  const storage = { getItem: key => journal.get(key), setItem: (key, value) => journal.set(key, value), removeItem: key => journal.delete(key) };
  let remote = { value: { text: '', attachments: [] }, revision: -1 };
  const receipts = new Map();
  const calls = [];
  const rpc = async (method, params) => {
    calls.push({ method, params });
    if (method.startsWith('draft.')) throw Error('input must stay local');
    if (method === 'conversation.send') {
      if (!receipts.has(params.request_id)) {
        if (params.draft_revision === remote.revision) remote = { value: { text: '', attachments: [] }, revision: remote.revision + 1 };
        receipts.set(params.request_id, { accepted: true, draft: structuredClone(remote) });
      }
      return receipts.get(params.request_id);
    }
    if (method === 'conversation.receipt') return receipts.get(params.request_id) || { accepted: false };
  };
  return { store: new Drafts(rpc, storage), storage, rpc, calls, setRemote: value => {remote=structuredClone(value);}, remote: () => structuredClone(remote) };
}

test('a late send receipt keeps typing that started during the request', async () => {
  const f = fixture();
  f.store.restore('a', f.remote());
  f.store.change('a', { text: '第一条', attachments: [] });
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  f.store.rpc = async (method, params) => { if (method === 'conversation.send') await wait; return f.rpc(method, params); };
  const sent = f.store.submit('a', { text: '第一条', attachments: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.store.get('a').pending);
  assert.equal(f.store.needsRecovery('a'), false, 'a normal slow submission is not an unresolved send');
  f.store.change('a', { text: '继续输入', attachments: [] });
  const saved = f.store.save('a');
  release();
  await Promise.all([sent, saved]);
  assert.equal(f.store.get('a').value.text, '继续输入');
  assert.equal(new Drafts(f.rpc, f.storage).get('a').value.text, '继续输入');
  assert.equal(f.calls.some(call => call.method.startsWith('draft.')), false);
});

test('an uncertain accepted send recovers without a second submission after reload', async () => {
  const f = fixture();
  f.store.restore('a', f.remote()); f.store.change('a', { text: '已发送', attachments: [] });
  f.store.rpc = async (method, params) => {
    if (method === 'conversation.receipt') throw new Error('still disconnected');
    const result = await f.rpc(method, params); if (method === 'conversation.send') throw new Error('lost receipt'); return result;
  };
  await assert.rejects(f.store.submit('a', { text: '已发送', attachments: [] }));
  const restored = new Drafts(f.rpc, f.storage);
  restored.restore('a', f.remote());
  assert.equal(restored.needsRecovery('a'), true);
  await restored.recoverSubmission('a');
  assert.equal(restored.get('a').value.text, '');
  assert.equal(restored.get('a').pending, undefined);
  assert.equal(f.calls.filter(call => call.method === 'conversation.send').length, 1);
});

test('a definitive rejection releases the command but preserves input', async () => {
  const f = fixture();
  f.store.restore('a', f.remote()); f.store.change('a', { text: '保留输入', attachments: [] });
  f.store.rpc = async (method, params) => {
    if (method === 'conversation.send') throw new Error('missing model');
    if (method === 'conversation.receipt') return { accepted: false, rejected: true };
    return f.rpc(method, params);
  };
  await assert.rejects(f.store.submit('a', { text: '保留输入', model_id: 'missing', attachments: [] }));
  assert.equal(f.store.get('a').pending, undefined);
  assert.equal(f.store.get('a').value.text, '保留输入');
  f.store.rpc = f.rpc;
  await f.store.submit('a', { text: '保留输入', model_id: 'configured', attachments: [] });
  assert.equal(f.store.get('a').value.text, '');
});

test('an immediately queryable receipt completes without resubmitting', async () => {
  const f = fixture();
  f.store.restore('a', f.remote()); f.store.change('a', { text: '一次发送', attachments: [] });
  f.store.rpc = async (method, params) => { const result = await f.rpc(method, params); if (method === 'conversation.send') throw new Error('lost reply'); return result; };
  const result = await f.store.submit('a', { text: '一次发送', attachments: [] });
  assert.equal(result.accepted, true);
  assert.equal(f.calls.filter(call => call.method === 'conversation.send').length, 1);
  assert.equal(f.store.get('a').pending, undefined);
});

test('legacy conflicts cannot replace current input or require backend synchronization', async () => {
  const f = fixture();
  const value = {text:'当前输入', attachments:[{name:'附件.txt', path:'a.txt', size:2}]};
  f.storage.setItem(f.store.key('a'), JSON.stringify({value, revision:0, dirty:true, conflict:true, error:'旧版本冲突'}));
  assert.equal(f.store.recovery('a').initialized,true);
  const restored = new Drafts(f.rpc, f.storage);
  restored.get('a'); // React may read before the conversation snapshot arrives.
  for (let i=0;i<3;i++) {
    restored.restore('a', {value:{text:'后台旧内容', attachments:[]}, revision:9+i});
    await restored.save('a');
    assert.deepEqual(restored.get('a').value, value);
  }
  assert.equal(restored.get('a').conflict, undefined);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(new Drafts(f.rpc,f.storage).get('a').value, value);
});

test('legacy input imports once and stays cleared after restart', async () => {
  const f=fixture(),legacy={value:{text:'旧版未发送',attachments:[]},revision:7};
  f.store.get('a');f.store.restore('a',legacy);
  assert.equal(f.store.get('a').value.text,'旧版未发送');
  f.store.change('a',{text:'',attachments:[]});
  const restored=new Drafts(f.rpc,f.storage);restored.restore('a',legacy);
  assert.equal(restored.get('a').value.text,'');
  assert.equal(f.calls.length,0);
});

test('new chat carries input and attachments, while ordinary switching remains isolated', async () => {
  const f=fixture(),value={text:'继续编辑',attachments:[{name:'材料.txt',path:'a.txt',size:2}]};
  f.store.change('a',value);await f.store.carry('a','new');
  assert.deepEqual(f.store.get('new').value,value);
  assert.deepEqual(f.store.get('a').value,{text:'',attachments:[]});
  f.store.change('a',{text:'另一件事',attachments:[]});
  const restored=new Drafts(f.rpc,f.storage);
  assert.equal(restored.get('a').value.text,'另一件事');
  assert.deepEqual(restored.get('new').value,value);
  assert.equal(f.calls.length,0);
});

test('failed attachment carry preserves original input; late typing is not removed by a transfer', async () => {
  const f=fixture(),first={text:'新聊天内容',attachments:[{name:'材料',path:'a.txt',size:2}]};
  f.store.change('a',first);
  await assert.rejects(f.store.carry('a','new',async()=>{throw Error('copy failed');}),/copy failed/);
  assert.deepEqual(f.store.get('a').value,first);
  await f.store.carry('a','new',async input=>{
    f.store.change('a',{text:'转交期间继续输入',attachments:[]});
    return {...input,attachments:[{name:'材料',path:'new/a.txt',size:2}]};
  });
  assert.equal(f.store.get('a').value.text,'转交期间继续输入');
  assert.equal(f.store.get('new').value.attachments[0].path,'new/a.txt');
});

test('new chat never carries an in-flight submission, only later input', async () => {
  const f=fixture(),sent={text:'提交内容',attachments:[{name:'旧附件',path:'old.txt',size:2}]};
  f.store.change('a',sent);
  let release;const gate=new Promise(resolve=>release=resolve);
  f.store.rpc=async(method,p)=>{if(method==='conversation.send')await gate;return f.rpc(method,p);};
  const sending=f.store.submit('a',sent);await new Promise(resolve=>setImmediate(resolve));
  await f.store.carry('a','blank');assert.equal(f.store.get('blank').value.text,'');
  f.store.change('a',{text:'下一条内容',attachments:[...sent.attachments,{name:'新附件',path:'new.txt',size:3}]});
  await f.store.carry('a','new');
  assert.deepEqual(f.store.get('new').value,{text:'下一条内容',attachments:[{name:'新附件',path:'new.txt',size:3}]});
  release();await sending;
  assert.equal(f.store.get('a').value.text,'');assert.equal(f.store.get('new').value.text,'下一条内容');
  assert.equal(f.calls.filter(call=>call.method==='conversation.send').length,1);
});

test('history resubmission does not consume current composer input', async () => {
  const f=fixture();f.store.change('a',{text:'当前内容',attachments:[]});
  await f.store.submit('a',{text:'历史内容',attachments:[],consume_draft:false});
  assert.equal(f.store.get('a').value.text,'当前内容');
});

test('failed local storage preserves visible input and blocks transfer or sending', async () => {
  const f=fixture();let notified=0;f.store.subscribe('a',()=>notified++);
  f.storage.setItem=()=>{throw Error('disk full');};
  assert.throws(()=>f.store.change('a',{text:'不能丢',attachments:[]}),/disk full/);
  assert.equal(notified,1);assert.equal(f.store.get('a').value.text,'不能丢');
  await assert.rejects(f.store.carry('a','new'),/原内容仍保留/);
  assert.equal(f.store.get('a').value.text,'不能丢');
  await assert.rejects(f.store.submit('a',{text:'不能丢',attachments:[]}),/disk full/);
  assert.equal(f.calls.length,0);
  assert.equal(f.store.needsRecovery('a'),false,'a local write failure never becomes an uncertain send');
});

test('a failure releasing the old input never publishes a transfer or leaves a duplicate on restart',async()=>{
  const f=fixture(), value={text:'仍在原聊天',attachments:[]};
  f.store.change('a',value);
  const write=f.storage.setItem;
  f.storage.setItem=(key,data)=>{
    if(key===f.store.key('a'))throw Error('disk full');
    write(key,data);
  };
  await assert.rejects(f.store.carry('a','new'),/原内容仍保留/);
  for(const store of [f.store,new Drafts(f.rpc,f.storage)]) {
    assert.deepEqual(store.get('a').value,value);
    assert.equal(store.get('new').initialized,false);
  }
});

test('initial input is acknowledged only after local persistence, including an intentional clear', () => {
  const f=fixture(),initial={revision:7,value:{text:'团队任务',attachments:[{path:'ref'}]}};
  const write=f.storage.setItem;
  f.storage.setItem=()=>{throw Error('disk full')};
  assert.throws(()=>f.store.importInput('a',initial),/disk full/);
  assert.equal(f.calls.length,0);
  assert.deepEqual(f.store.get('a').value,initial.value);
  f.storage.setItem=write;
  f.store.importInput('a',initial);
  assert.deepEqual(f.calls,[{method:'input.imported',params:{conversation_id:'a',revision:7}}]);
  f.store.change('a',{text:'',attachments:[]});
  const after=new Drafts(f.rpc,f.storage);after.importInput('a',initial);
  assert.equal(after.get('a').value.text,'');
});

test('leaving a chat before opening does not mark its unimported input as cleared',async()=>{
  const f=fixture();
  await f.store.carry('a','new');
  f.store.importInput('a',{revision:0,value:{text:'原始输入',attachments:[]}});
  assert.equal(f.store.get('a').value.text,'原始输入');
  assert.equal(f.store.get('new').value.text,'');
});

const snapshot=(text='',scrollTop=0)=>({
  editors:[{path:'file',name:'file',text,saved:'',fingerprint:'f'}],
  workspace:{task:{section:'calls'},selected:'new'},scrollTop
});

test('unrestored work is never sampled and slow or failed layout writes do not block saving edits',async()=>{
  const layout=Promise.withResolvers(),warned=Promise.withResolvers(),calls=[];
  const saves=new WorkspaceSaves(async(method,p)=>{
    calls.push([method,p]);
    if(method==='view.layout')return layout.promise;
    return {revision:p.revision+1};
  },warned.resolve);
  saves.opening('a');
  await saves.save('a',()=>assert.fail('partial state sampled'));
  saves.restore('a',7,snapshot('未保存'));
  await saves.save('a',async()=>snapshot('未保存',90));
  assert.deepEqual(calls.map(c=>c[0]),['view.layout']);
  assert.equal(JSON.stringify(calls[0]).includes('未保存'),false);
  await saves.save('a',async()=>snapshot('新的文字',100));
  assert.equal(calls[1][0],'view.save');
  assert.equal(calls[1][1].revision,7);
  assert.equal(calls[1][1].value.editors[0].text,'新的文字');
  assert.equal('scrollTop' in calls[1][1].value,false);
  layout.reject(Error('layout failed'));assert.equal(await warned.promise,'a');
  saves.opening('a');
  await saves.save('a',()=>assert.fail('an earlier revision does not make a new activation writable'));
});

test('captures serialize per chat, real conflicts retain their base and clean files do not carry text',async()=>{
  const first=Promise.withResolvers(),writes=[];
  const saves=new WorkspaceSaves(async(method,p)=>{
    if(method==='view.layout')return {};
    writes.push([p.conversation_id,p.revision,p.value.editors[0]?.text]);
    if(p.revision===8)throw Error('conflict');
    return {revision:p.revision+1};
  },assert.fail);
  saves.restore('a',7,snapshot());
  saves.restore('b',-1,snapshot());
  const slow=saves.save('a',()=>first.promise);
  const newer=saves.save('a',async()=>snapshot('第二次'));
  await saves.save('b',async()=>snapshot('其他会话'));
  first.resolve(snapshot('第一次'));await slow;
  await assert.rejects(newer,/conflict/);
  await assert.rejects(saves.save('a',async()=>snapshot('重试')),/conflict/);
  await saves.save('b',async()=>snapshot());
  assert.deepEqual(writes,[['b',-1,'其他会话'],['a',7,'第一次'],['a',8,'第二次'],['a',8,'重试'],['b',0,undefined]]);
  saves.restore('unknown',undefined,snapshot());
  await assert.rejects(saves.save('unknown',async()=>snapshot('未确认')),/版本/);
});

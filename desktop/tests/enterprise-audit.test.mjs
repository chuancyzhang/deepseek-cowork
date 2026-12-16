import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const ui = {URLSearchParams};
vm.runInNewContext(readFileSync(new URL('../../web/platform/ui/audit.js',import.meta.url),'utf8'),ui);

test('请求审阅按原顺序展示并行工具和乱序返回，仅折叠本次提问前的对话', () => {
  const params = {messages:[
    {role:'system',content:'指令'},
    {role:'user',content:'之前的问题'},
    {role:'assistant',content:'之前的答复'},
    {role:'user',content:[{type:'text',text:'核对两份报表'}]},
    {role:'assistant',content:null,tool_calls:[
      {id:'a',function:{name:'report_A',arguments:'{"sheet":"A"}'}},
      {id:'b',function:{name:'report_B',arguments:'[参数不完整'}},
    ]},
    {role:'tool',tool_call_id:'b',content:'B'},
    {role:'tool',tool_call_id:'a',content:'[{"金额":7}]'},
  ]};
  const original = structuredClone(params);
  const parts = structuredClone(ui.auditMessages(params,'chat_completions'));
  assert.deepEqual(parts.map(x=>x.kind),['system','history','user','call','call','result','result']);
  assert.deepEqual(parts[1].value.map(x=>x.value),['之前的问题','之前的答复']);
  assert.equal(parts[4].caption,parts[5].caption);
  assert.equal(parts[3].caption,parts[6].caption);
  assert.notEqual(parts[3].caption,parts[4].caption);
  assert.equal(ui.auditToolValue(parts[4].value),'[参数不完整');
  assert.equal(ui.auditToolValue(parts[6].value)[0].金额,7);
  assert.deepEqual(original,params);
});

test('Responses 支持文本输入、开发者消息、媒体省略标记及按 call_id 关联的返回', () => {
  assert.equal(ui.auditMessages({input:'整理纪要'},'responses')[0].value,'整理纪要');
  const input = [
    {role:'developer',content:[{type:'input_text',text:'请核对'}]},
    {role:'user',content:[{type:'input_text',text:'提问'},{type:'input_image',content:'[文件或媒体内容已省略]'}]},
    {type:'function_call',id:'msg_1',call_id:'call_id',name:'search',arguments:'{}'},
    {type:'function_call_output',call_id:'call_id',output:[{type:'input_text',text:'结果'}]},
  ];
  const parts = structuredClone(ui.auditMessages({instructions:'系统',input},'responses'));
  assert.deepEqual(parts.map(p=>p.kind),['system','developer','user','call','result']);
  assert.deepEqual(parts[2].value,input[1].content);
  assert.match(parts[4].caption,/search/);
  assert.deepEqual(parts[4].value,input[3].output);
});

test('图表分段与查询共用半开时间范围，自定义的起止分钟不被整日边界替代', () => {
  const now = new Date();
  now.setDate(now.getDate()-15);
  now.setHours(10,23,0,0);
  const since = now.getTime()/1000;
  const until = since + 12*86400 + 60;
  const buckets = ui.auditPeriods(new URLSearchParams({since,until}));
  assert.ok(buckets.length>1 && buckets.length<=7);
  assert.equal(buckets[0].from,since);
  assert.equal(buckets.at(-1).until,until);
  for(let i=1;i<buckets.length;i++) {
    assert.equal(buckets[i].from,buckets[i-1].until);
    assert.equal(new Date(buckets[i].from*1000).getHours(),0);
  }
});

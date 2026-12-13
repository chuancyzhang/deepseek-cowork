import test from 'node:test';
import assert from 'node:assert/strict';
import {homeScope,homeChats,moveModule} from '../src/homeLayout.ts';
import {availableRows,boardChanges,boardIssues} from '../src/board.ts';
import {shareBoard,encodeShare,decodeShare,shareDiff} from '../src/management/studioTransfer.ts';
import {exportTask,importTask} from '../src/management/expertMethod.ts';
import {sameExample,ruleImpact,reviewDesign} from '../src/plugins/creation/designPlan.ts';

test('design review and comparisons retain undecided outcomes and identify impacted examples',()=>{
  const impact=(a,b)=>ruleImpact({before:{decision:a},after:{decision:b}});
  assert.deepEqual(['选入','排除','待确认'].map(v=>impact('排除',v)),['新增','未变化','待确认']);
  assert.equal(impact('选入','排除'),'移除');
  assert.equal(impact('待确认','选入'),'待确认');
  const base={goal:'原版',directions:[{selected:true,text:'查看明细'}],rules:[],cases:[{condition:'客户甲',button:'明细'}]};
  const plan={...base,versions:[base]};
  assert.deepEqual(reviewDesign(plan),[]);
  assert.equal(reviewDesign({...plan,goal:'新版',directions:[]}).length,2);
  const app={kind:'app',name:'研究助手',version:'1.0.0',hash:'f'.repeat(64),sha256:'a'.repeat(64),count:3,permissions:['runs.control']};
  assert.deepEqual(decodeShare(encodeShare({...app,chatId:'private'})),app);
  assert.match(shareDiff(app,{...app,permissions:['files.read']}),/读取文件/);
});

test('validation accepts rebuilt rows but rejects edited input or newer results',()=>{
  const row={id:'A',condition:'点击',expected:'详情',button:'展开',practice:{instructions:'核对',output:'旧结果'}};
  const rebuilt=JSON.parse(JSON.stringify(row));
  assert.ok(sameExample(rebuilt,row));
  for(const difference of [{id:'B'},{condition:'其他'},{expected:'摘要'},{button:'收起'},
    {result:{target:'new',ok:true,method:'manual'}},{practice:{instructions:'核对',output:'新结果'}}]){
    assert.equal(sameExample({...rebuilt,...difference},row),false);
  }
});

test('home follows moved projects without mixing independent, hidden or scheduled chats',()=>{
  const projects=[{path:'D:/Work',name:'新目录',previous_paths:['C:/Old']},{path:'X:/Old',archived:true}];
  const row=(id,workspace_dir,meta={})=>({id,updated_at:id,meta:{workspace_dir,...meta}});
  const chats=[row(1,'C:\\Old\\'),row(2,'d:/work'),row(3,'D:/Work',{archived:true}),
    row(4,'D:/work',{sidebar_visibility:'schedule_only'}),row(5,'D:/work',{creation_session:true}),
    row(6,'X:/Old'),row(7,'C:/Other'),row(8,'',{workspace_source:'team_space'}),
    row(9,'C:/Chat',{workspace_source:'chat'}),row(10,'D:/work',{team_space_required:true})];
  const {scope}=homeScope(chats[1],projects);
  assert.equal(scope,'project:c:/old');
  assert.deepEqual(homeChats([...chats,chats[0]],projects,scope).map(x=>x.id),[2,1]);
  assert.deepEqual(homeChats(chats,projects,scope,1).map(x=>x.id),[2]);
  assert.deepEqual(homeChats(chats,projects,'personal').map(x=>x.id),[9]);
  assert.deepEqual(homeChats(chats,projects,'project:x:/old'),[]);
  const modules=['tasks','pinned','recent'];
  assert.deepEqual(moveModule(modules,'recent',-1),['tasks','recent','pinned']);
  assert.deepEqual(modules,['tasks','pinned','recent']);
});

test('share only a reviewed task template and import no workspace, schedule, secrets or attachments',()=>{
  const task={name:'周报',prompt:'生成三条摘要',requires_files:true};
  const saved={...task,workspace_dir:'D:/work',attachments:['表.xlsx'],schedule:{enabled:true},id:'123'};
  assert.deepEqual(importTask(exportTask(saved)),task);
  assert.throws(()=>importTask(JSON.stringify({...JSON.parse(exportTask(saved)),schedule:saved.schedule})));
  assert.throws(()=>importTask('[]'));
  assert.throws(()=>exportTask({...saved,prompt:'用 C:\\Users\\Alice\\files 下的表'}));
  assert.throws(()=>exportTask({...saved,prompt:'token=private'}));
});

test('board rule changes use identical records and preserve boundaries, empty cells and duplicate rows',()=>{
  const grid={name:'客户表',columns:['客户','天数'],rows:[['甲','7'],['乙','10'],['丙','16'],['空',''],['乙','10']]};
  const filter={column:'天数',op:'gt',value:'7'};
  const next={...filter,value:'14'};
  assert.deepEqual(availableRows(grid,filter).map(row=>row[0]),['乙','丙','乙']);
  assert.deepEqual(boardChanges(grid,filter,next).map(item=>item.row[0]),['乙','乙']);
  assert.equal(boardIssues([],{...filter,value:'下周'}).length,1);
  assert.equal(availableRows(grid,{...filter,op:'lt'}).length,0);
});

test('versioned team sharing binds no project, secret, automatic schedule, sample data or account',()=>{
  const draft={kind:'task',name:'周报',prompt:'统计',requires_files:true,schedule:{enabled:true},id:'private'};
  const task=decodeShare(encodeShare(draft));
  assert.deepEqual(Object.keys(task).sort(),['kind','name','prompt','requires_files']);
  assert.match(shareDiff(task,{...task,prompt:'按地区统计'}),/＋ 按地区统计/);
  const board={file:'C:/private',title:'客户',sample:[['private']],filter:{value:'private'},columns:['阶段'],
    options:[{title:'阶段',field:'阶段',kind:'summary',why:'统计',cost:'隐藏详情'}]};
  const body=encodeShare(shareBoard(board));
  assert.ok(!body.includes('private'));
  assert.equal(decodeShare(body).options.length,1);
  const {format,kind,payload}=JSON.parse(body);
  const sorted=JSON.stringify({payload:{options:payload.options,name:payload.name,columns:payload.columns},kind,format},null,2);
  assert.deepEqual(decodeShare(sorted),decodeShare(body));
  assert.throws(()=>decodeShare(JSON.stringify({format,kind,payload:{...payload,private:'hidden'}})));
  assert.equal(decodeShare(encodeShare({...draft,prompt:'统计 token: 数量'})).prompt,'统计 token: 数量');
  assert.throws(()=>encodeShare({...draft,prompt:'access_token: confidential'}));
  assert.throws(()=>encodeShare({...draft,prompt:'auth_token=confidential'}));
  assert.throws(()=>decodeShare(body.replace('summary','script')));
  assert.throws(()=>encodeShare({...draft,prompt:'token=private'}));
  const kit={kind:'kit',name:'审核',parts:[{kind:'expert',key:'private',name:'编辑'}]};
  assert.deepEqual(decodeShare(encodeShare(kit)).parts,[{kind:'expert',name:'编辑'}]);
  assert.throws(()=>decodeShare(encodeShare(kit).replace('编辑','C:/private')));
});

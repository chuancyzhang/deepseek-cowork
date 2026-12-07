import test from 'node:test';
import assert from 'node:assert/strict';
import {brandedModel,enterpriseIdentity} from '../src/host/enterpriseIdentity.ts';

const connection={platform_name:'星河科技',platform_url:'https://example.test'};
const member={name:'林远'};
test('企业包的模型来源与选择器使用同一品牌名',()=>{
  const model={id:'enterprise:demo:chat',display_name:'分析模型',label:'旧平台 / 分析模型'};
  const branded=brandedModel(model,'星河科技');
  assert.equal(branded.channel_display_name,'星河科技 · 企业');
  assert.equal(branded.label,'星河科技 · 企业 / 分析模型');
  assert.equal(brandedModel(model),model);
  const personal={...model,id:'local-model'};
  assert.equal(brandedModel(personal,'星河科技'),personal);
});
const cases=[
  ['读取中',null,'',false,{heading:'正在读取企业账号',unconnected:false}],
  ['读取失败',null,'读取失败',false,{heading:'账号状态暂不可用',unconnected:false}],
  ['安装包错误',{connection_error:'无效配置'},'',false,{heading:'账号状态暂不可用',showLogout:false}],
  ['本地',{},'',false,{title:'账号与设置',detail:'',unconnected:true}],
  ['已绑定',{connection},'',false,{detail:'未登录 · 星河科技',action:'登录企业账号'}],
  ['已登录',{connection,member},'',true,{title:'林远',subtitle:'星河科技 · 已登录',initial:'林',authorized:true,showLogout:true}],
  ['已过期',{connection,member},'',false,{detail:'登录已过期',action:'重新登录企业账号',warning:true,showLogout:true}],
  ['待切换优先于旧身份',{connection,previous_connection:connection,member},'',true,{title:'账号与设置',switching:true,showLogout:false,action:'处理企业连接'}],
  ['空企业名',{connection:{platform_name:'  '},member},'',true,{detail:'',subtitle:'已登录'}],
  ['无可见姓名',{connection,member:{name:' \u200b ',username:'  '}},'',true,{title:'企业成员',initial:''}],
  ['显示名备用',{member:{name:' ',display_name:'  alice  '}},'',false,{title:'alice',initial:'A',subtitle:'授权已过期'}],
  ['空平台待登录',{connection:{}},'',false,{detail:'未登录',heading:'企业账号'}],
];
for(const [label,state,error,signedIn,expected] of cases){
  test(label,()=>{
    const actual=enterpriseIdentity(state,error,signedIn);
    for(const [field,value] of Object.entries(expected)) assert.equal(actual[field],value,field);
  });
}

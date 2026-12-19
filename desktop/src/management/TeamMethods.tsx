import {useEffect,useRef,useState} from 'react';
import Dialog from '../Dialog';
import type {Plugin} from '../types';
import PluginFrame from '../plugins/PluginFrame';
import {useApps} from '../plugins/useApps';
import {useWorkbench} from '../host/Host';
import {useEnterpriseAccount} from '../host/EnterpriseAccount';
import {operation,rpc} from '../managementApi';
import {useStudioScope,useStudioShelf} from '../studio';
import {openReusableTask,taskInProject,type ReusableTask} from '../reusableTasks';
import type {Board} from '../board';
import {exportMethod,type Expert} from './expertMethod';
import {decodeShare,describe,encodeShare,names,shareBoard,shareDiff,type Kit,type Shared,type SharedApp} from './studioTransfer';
import {TeamPager,useTeamPage} from './TeamPage';
import '../studio.css';

type Share={id:string;title:string;author_name:string;author_id:string;revision:number;latest:number;state:string};
type Detail=Share&{snapshots:{body:string;number:number;assets?:{revision_id:string}[]}[]};
type Seen={id:string;version:number};
type Source={id:string;item:Shared};
type Space={id:string;name:string};
type Transfer={token:string;path:string;info:SharedApp;files:string[]};
type Incoming={plugin:Plugin;item:SharedApp;key:string;version:number};
function release(token:string){
  return rpc('plugins.apps_release',{token}).catch(error=>console.warn('workbench_transfer_release_failed',error.name));
}
function AppReview({value,onClose}:{value:Incoming;onClose:(notice?:string)=>void}){
  const apps=useApps();
  const {plugin,item,key,version}=value;
  const [saving,setSaving]=useState(false),[error,setError]=useState('');
  const linked=apps.list.find(a=>a.teamSource===key);
  const current=linked?.versions[0].hash===item.hash;
  async function save(copy=false){
    if(saving)return;
    setSaving(true);setError('');
    try{
      await apps.save(plugin,{name:item.name,teamSource:copy?undefined:key,target:copy?undefined:linked});
      onClose(!copy&&linked?'已更新「'+linked.name+'」。可在应用的版本中找回旧版。':'已保存到「能力 → 应用」。');
    }catch(reason){setError((reason as Error).message);setSaving(false);}
  }
  return <Dialog title={item.name+' · 第 '+version+' 版'} className="app-version-preview" onClose={()=>{if(!saving)onClose();}}>
    <p className="muted">示例预览 · {current?'和本机版本一致':linked?'更新「'+linked.name+'」会保留本机旧版和聊天。':'保存后可从「能力 → 应用」打开，不改变当前界面。'}</p>
    <div className="preview-frame"><PluginFrame plugin={plugin} mode="preview"
      extension={plugin.contributes.find(e=>e.kind==='workbench'&&e.target==='main')!} scope={{extensionId:'preview'}}/></div>
    {error&&<p role="alert">{error}</p>}
    <div className="button-row">
      <button className="secondary" disabled={saving} onClick={()=>onClose()}>返回</button>
      {linked&&<button className="secondary" disabled={saving||apps.busy} onClick={()=>void save(true)}>另存独立副本</button>}
      {!current&&<button className="primary" disabled={saving||apps.busy} onClick={()=>void save()}>{saving?'正在保存…':linked?'更新本机应用':'保存到我的应用'}</button>}
    </div>
  </Dialog>;
}

export default function TeamMethods({space,canPublish=true}:{space:Space;canPublish?:boolean}){
  const c=useWorkbench();
  const account=useEnterpriseAccount().state;
  const identity=account?.member;
  const member=identity?.id||identity?.member_id;
  const binding=useStudioScope();
  const subscriptions=useStudioShelf<Seen>('subscriptions',JSON.stringify([account?.connection?.platform_url,member||identity?.username,space.id]));
  const boards=useStudioShelf<Board>('boards',binding.scope);
  const kits=useStudioShelf<Kit>('kits','personal');
  const [available,setAvailable]=useState<Source[]>([]);
  const page=useTeamPage<Share>(space.id,'methods');
  const shares=page.items;
  const [detail,setDetail]=useState<Detail>();
  const [index,pick]=useState(0);
  const [choice,choose]=useState('');
  const [update,setUpdate]=useState(false);
  const [busy,setBusy]=useState(false);
  const [localLoading,setLoading]=useState(true);
  const [failure,setFailure]=useState('');
  const [notice,setNotice]=useState('');
  const [attempt,reload]=useState(0);
  const loading=localLoading||page.loading;
  const live=useRef(true);
  const receipts=useRef(new Map<string,string>());
  const board=boards.value[0];
  const sources:Source[]=[...available,...kits.value.map(k=>({id:'kit-'+k.id,item:{kind:'kit' as const,name:k.name,parts:k.parts}})),
    ...(board?.title?[{id:'board',item:shareBoard(board)}]:[])];
  const [revisions,edit]=useState<Record<string,string>>({});
  const apps=useApps();
  const app=apps.list.find(a=>'app-'+a.id===choice);
  const hash=app?.versions[0].hash;
  const [pack,setPack]=useState<Transfer&{id:string}>();
  const [incoming,setIncoming]=useState<Incoming>();
  const uploads=useRef(new Map<string,string>());
  useEffect(()=>{
    if(!app)return;
    let active=true,token:string|undefined;
    setFailure('');
    void rpc<Transfer>('plugins.apps_transfer',{id:app.id,hash}).then(result=>{
      if(!active)return release(result.token);
      token=result.token;setPack({...result,id:app.id});
    }).catch(error=>{if(active)setFailure(error.message);});
    return ()=>{active=false;setPack(undefined);if(token)void release(token);};
  },[app?.id,hash,space.id,attempt]);
  useEffect(()=>()=>{if(incoming)void apps.discard(incoming.plugin).catch(e=>console.warn('shared_preview_release_failed',e.name));},[incoming]);
  const original=app?(pack?.id===app.id&&pack.info.hash===hash?pack.info:undefined):sources.find(s=>s.id===choice)?.item;
  const source=original?.kind==='task'?{...original,prompt:revisions[choice]??original.prompt}:
    original?.kind==='expert'?{...original,instructions:revisions[choice]??original.instructions}:original;
  useEffect(()=>{
    let active=true;live.current=true;
    setLoading(true);setFailure('');
    async function local(){
      const [tasks,experts]=await Promise.all([rpc<ReusableTask[]>('favorites.list'),rpc<Expert[]>('experts.list')]);
      if(!active)return;
      setAvailable([
        ...tasks.filter(t=>t.reusable&&taskInProject(t,binding.project)).map(t=>({id:'task-'+t.id,
          item:{kind:'task' as const,name:t.name,prompt:t.prompt,requires_files:t.requires_files}})),
        ...experts.filter(e=>!e.builtin).map(e=>({id:'expert-'+e.id,item:{kind:'expert' as const,name:e.name,instructions:e.system_prompt}})),
      ]);
    }
    void local().catch(e=>{if(active)setFailure(e.message);}).finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;live.current=false;};
  },[space.id,binding.scope,attempt]);
  async function perform(action:()=>Promise<void>){
    if(busy)return;
    setBusy(true);setFailure('');setNotice('');
    try{await action();}catch(e){setFailure((e as Error).message);}finally{setBusy(false);}
  }
  async function read(share:Share){
    const result:Detail=await operation('team.object',{space_id:space.id,kind:'share',id:share.id});
    if(!result.snapshots?.length||result.state!=='active')throw Error('这份做法已经撤回或暂时不可用。');
    decodeShare(result.snapshots[0].body);
    setDetail(result);pick(0);setUpdate(false);
  }
  const viewed=subscriptions.value.find(x=>x.id===detail?.id);
  const snapshot=detail?.snapshots[index];
  const old=detail?.snapshots.find(s=>s.number===viewed?.version&&s.number!==snapshot?.number)||detail?.snapshots[index+1];
  let selected:Shared|undefined,prior:Shared|undefined,issue='';
  try{
    if(snapshot)selected=decodeShare(snapshot.body);
    if(old)prior=decodeShare(old.body);
  }catch(e){issue=(e as Error).message;}
  async function mark(){
    if(!detail||!snapshot)return;
    await subscriptions.save([{id:detail.id,version:snapshot.number},...subscriptions.value.filter(s=>s.id!==detail.id)]);
    setNotice('已记录关注的版本。本机做法保持原样。');
  }
  async function adopt(item:Shared){
    if(item.kind==='app'){
      const revision=snapshot?.assets?.[0]?.revision_id;
      if(!detail||!revision||snapshot.assets?.length!==1)throw Error('这一版缺少应用文件，请联系分享人重新发布。');
      const temp=await rpc<Transfer>('plugins.apps_transfer');
      try{
        await operation('team.download',{space_id:space.id,revision_id:revision,path:temp.path});
        if(!live.current)return;
        const plugin=await rpc<Plugin>('plugins.apps_receive',{token:temp.token,info:item});
        if(!live.current)return apps.discard(plugin);
        const key=JSON.stringify([account?.connection?.platform_url,member||identity?.username,space.id,detail.id]);
        setIncoming({plugin,item,key,version:snapshot.number});
      }finally{await release(temp.token);}
      return;
    }
    if(item.kind==='task'){
      openReusableTask(c.host,{name:item.name,prompt:item.prompt,requires_files:item.requires_files},binding.project);
      return;
    }
    if(item.kind==='board'){
      if(!binding.scope||c.current?.meta.creation_session)throw Error('请从要使用的个人项目或独立聊天打开团队空间。');
      const path=await rpc<string|null>('dialog.choose',{kind:'board'});
      if(path&&live.current)await c.enterCreation('options',path,item);
      return;
    }
    if(item.kind==='expert'){
      const text=exportMethod(item);
      if(c.host.get('experts:import-source','')&&await c.confirm('替换尚未导入的内容？','已有专家不会改变。',['取消','替换导入内容'])!==1)return;
      c.host.set('experts:import-source',text);c.host.set('experts:review-shared',true);
      c.host.set('management:tab:capabilities','experts');
    }else{
      c.host.set('kit:review-shared',item);c.host.set('management:tab:capabilities','catalog');
    }
    await c.goRoute('capabilities');
  }
  async function publish(item:Shared){
    const body=encodeShare(item);
    const target=update?detail:undefined;
    if(update&&(!target||!selected||selected.kind!==item.kind||index!==0))throw Error('请打开要更新的同类做法的最新版。');
    const title=item.name;
    if(title.length>200)throw Error('名称过长，请先缩短名称。');
    if(await c.confirm(target?'发布新版到「'+space.name+'」？':'分享到「'+space.name+'」？',
      item.kind==='app'?'空间成员可下载「'+item.name+'」的全部应用文件，包括写入代码的内容和示例。请确认其中没有私人资料。':'空间成员可查看「'+item.name+'」的做法和已发布版本。不会替换同事的个人副本。',['取消','确认发布'])!==1||!live.current)return;
    const payload={title,body,content_type:'method',source_state:'manual',...(target?{id:target.id,revision:target.revision}:{})};
    const key=JSON.stringify([space.id,payload]);
    if(item.kind==='app'){
      if(!pack||pack.info!==item)throw Error('应用版本已变化，请重新核对。');
      if(!uploads.current.has(key)){
        const id=await operation('team.upload',{space_id:space.id,path:pack.path,operation_id:crypto.randomUUID()});
        if(!id)throw Error('应用文件未上传，请重试。');
        uploads.current.set(key,id);
      }
      if(!live.current)return;
      Object.assign(payload,{uploads:[uploads.current.get(key)]});
    }
    if(!receipts.current.has(key))receipts.current.set(key,crypto.randomUUID());
    const receipt=await operation('team.execute',{space_id:space.id,action:'share.publish',payload,operation_id:receipts.current.get(key)});
    if(!receipt?.id)throw Error('还没有收到发布回执。请刷新核对。');
    receipts.current.delete(key);uploads.current.delete(key);
    edit(prev=>{const next={...prev};delete next[choice];return next;});
    setNotice('已发布第 '+receipt.revision+' 版。');choose('');setUpdate(false);setDetail(undefined);page.refresh();reload(v=>v+1);
  }
  return <section className="studio-panel" aria-label="团队做法">
    {canPublish&&<><p>分享做法后，同事可以用自己的资料再做一次。原聊天、附件、定时计划和私人例子都留在本机。</p>
    <div className="studio-row">
      <select aria-label="选择要分享的做法" disabled={busy||loading||!!page.failure} value={choice} onChange={e=>{choose(e.target.value);setUpdate(false);}}>
        <option value="">从本机选择要分享的做法</option>
        {apps.list.map(a=><option key={a.id} value={'app-'+a.id}>工作台应用 · {a.name}</option>)}
        {sources.map(({id,item})=><option key={id} value={id}>{names[item.kind]} · {item.name}</option>)}
      </select>
      <button className="secondary" disabled={busy||loading} onClick={()=>{page.refresh();reload(v=>v+1);setDetail(undefined);setUpdate(false);subscriptions.refresh();boards.refresh();kits.refresh();}}>刷新</button>
    </div>
    </>}
    {incoming&&<AppReview value={incoming} onClose={message=>{setIncoming(undefined);if(message)setNotice(message);}}/>}
    {app&&!source&&!failure&&<p role="status">正在核对应用文件…</p>}
    {busy&&<p role="status">正在处理，请稍候…</p>}
    {source&&canPublish&&<div className="studio-tip">
      <strong>核对将要分享的内容 · {names[source.kind]}</strong>
      {source.kind==='task'||source.kind==='expert'?<>
        <small>{source.name} · {source.kind==='expert'?'接收后自行配置技能并启用':source.requires_files?'每次提供新文件':'按做法准备资料'}</small>
        <label>仅编辑分享副本<textarea disabled={busy} value={source.kind==='task'?source.prompt:source.instructions}
          rows={5} onChange={e=>edit({...revisions,[choice]:e.target.value})}/></label>
      </>:<p className="preserve-lines">{describe(source)}</p>}
      {source.kind==='board'&&<small>只发视图和列名。数据、文件路径、筛选值不随看板分享。</small>}
      {source.kind==='app'&&<details><summary>查看要发送的文件 · 包含代码和内置示例</summary><p className="preserve-lines">{pack?.files.join('\n')}</p></details>}
      <small>请确认分享内容里没有私人资料。更新已有做法时，先在下方打开自己的最新版。</small>
      {detail&&index===0&&selected?.kind===source.kind&&(!member||detail.author_id===member)&&<>
        <label className="studio-row"><input type="checkbox" checked={update} disabled={busy} onChange={e=>setUpdate(e.target.checked)}/>更新我发布的「{selected.name}」</label>
        {update&&<p className="preserve-lines">{shareDiff(selected,source)}</p>}
      </>}
      <button className="primary" disabled={busy||loading||!!page.failure} onClick={()=>void perform(()=>publish(source))}>{update?'发布新版':'分享为新做法'}</button>
    </div>}
    {notice&&<p role="status">{notice}</p>}
    {(page.failure||failure||issue||subscriptions.failure||boards.failure||kits.failure)&&<p role="alert">{page.failure||failure||issue||subscriptions.failure||boards.failure||kits.failure}</p>}
    {loading?<p role="status">正在读取空间做法…</p>:!page.failure&&!failure&&!shares.length&&!page.index&&<p>还没有分享的做法。可以从上面选择一项，先核对再分享。</p>}
    {shares.map(s=>{
      const followed=subscriptions.value.find(v=>v.id===s.id);
      return <article key={s.id} className="studio-entry">
        <div className="studio-row">
          <div className="grow"><strong>{s.title}</strong><small>　{s.author_name} · 第 {s.latest} 版</small>
            {followed&&<p>{s.latest>followed.version?'有新版 · ':''}正在关注第 {followed.version} 版</p>}</div>
          <button className="secondary" disabled={busy} onClick={()=>void perform(()=>read(s))}>查看版本</button>
        </div>
        {detail?.id===s.id&&<div className="studio-panel">
          <select aria-label="选择已发布版本" disabled={busy} value={index} onChange={e=>{pick(Number(e.target.value));setUpdate(false);}}>
            {detail.snapshots.map((v,i)=><option key={v.number} value={i}>第 {v.number} 版</option>)}</select>
          {selected&&<>
            <p className="preserve-lines">{describe(selected)}</p>
            {prior&&<div className="studio-tip"><strong>与第 {old?.number} 版相比</strong>
              <p className="preserve-lines">{shareDiff(prior,selected)}</p></div>}
            <div className="studio-row">
              <button disabled={busy} className="secondary" onClick={()=>void perform(()=>adopt(selected))}>{selected.kind==='app'?'预览应用':selected.kind==='board'?'用我的表试用':'导入前核对'}</button>
              <button disabled={!subscriptions.ready||busy} className="text-link" onClick={()=>void perform(mark)}>关注此版本</button>
              {viewed&&<button className="text-link" disabled={busy} onClick={()=>void perform(async()=>{
                await subscriptions.save(subscriptions.value.filter(v=>v.id!==s.id));setNotice('已取消关注，本机副本保留。');
              })}>取消关注</button>}
            </div>
          </>}
        </div>}
      </article>;
    })}
    <TeamPager page={page} disabled={busy} onChange={()=>{setDetail(undefined);setUpdate(false);}}/>
  </section>;
}

import {useEffect,useMemo,useRef,useState} from 'react';
import {Bold,Heading2,List} from 'lucide-react';
import {useFileToolbarContribution} from '../FileToolbar';
import type {MenuAction} from '../MoreActions';
import {renderToStaticMarkup} from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {Extension,Plugin} from '../types';
import {previewInvoke,previewSnapshot,type Lease,type PluginScope} from '../host/sdk';
import {useOptionalWorkbench} from '../host/Host';

export default function PluginFrame({plugin,extension,scope,mode='active',readyKey,hidden=false,previewTheme,picking,onPick}:{
  plugin:Plugin;extension:Extension;scope:PluginScope;mode?:Lease['mode'];readyKey?:string;hidden?:boolean;previewTheme?:string;picking?:boolean;onPick?:(label:string)=>void;
}) {
  const context=useOptionalWorkbench(),frame=useRef<HTMLIFrameElement>(null);
  const {sdk,registry,error,host}=context||{};
  const standalone=mode==='preview'&&previewTheme!==undefined;
  if(!context&&!standalone)throw new Error('宿主尚未启动。');
  const lease=useRef<Lease>({active:true,mode,plugin,scope});lease.current.mode=mode;
  const [ready,setReady]=useState(false),[failure,setFailure]=useState('');
  const [writingPreview,setWritingPreview]=useState<boolean|null>(null);
  const writing=plugin.builtin&&plugin.id==='cowork.writing'&&plugin.hostApi===1;
  const integrated=useFileToolbarContribution(useMemo(()=>{
    if(!writing||mode!=='active'||hidden||writingPreview===null)return null;
    const command=(command:string)=>frame.current?.contentWindow?.postMessage({channel:'cowork-host-v1',event:'document-command',data:{command}},'*');
    const menu:MenuAction[]=writingPreview?[]:[['标题',Heading2,async()=>command('heading')],['加粗',Bold,async()=>command('bold')],['列表',List,async()=>command('list')]];
    return {controls:<button className="secondary" aria-label={writingPreview?'编辑文档':'预览文档'} onClick={()=>command('mode')}>{writingPreview?'编辑':'预览'}</button>,menu};
  },[writing,mode,hidden,writingPreview]));
  const url=`cowork-plugin://${plugin.hash}/${extension.entry||plugin.entry}`+(standalone&&onPick?'?design-pick':'');
  useEffect(()=>{
    if(!standalone||!onPick||!ready)return;
    const target=frame.current?.contentWindow;
    target?.postMessage({channel:'cowork-design-picker',active:!!picking},'*');
    if(!picking)return;
    const picked=(event:MessageEvent)=>{
      if(event.source!==target||event.data?.channel!=='cowork-design-picked'||typeof event.data.label!=='string')return;
      const label=event.data.label.replace(/\s+/g,' ').trim().slice(0,48);
      if(label)onPick(label);
    };
    window.addEventListener('message',picked);
    return ()=>window.removeEventListener('message',picked);
  },[standalone,ready,picking,onPick]);
  const identity=JSON.stringify([plugin.hash,extension.id,scope.conversationId,scope.filePath,scope.tabId]);
  useEffect(()=>{if(ready&&writing)frame.current?.contentWindow?.postMessage({channel:'cowork-host-v1',event:'document-toolbar',data:{integrated:integrated&&mode==='active'&&!hidden}},'*');},[ready,writing,integrated,mode,hidden]);
  if(readyKey)registry?.expect(readyKey,plugin.hash);
  useEffect(()=>{if(ready&&readyKey&&registry?.candidate?.plugin.hash===plugin.hash)registry.ready(readyKey,plugin.hash);},[ready,readyKey,registry?.candidate?.plugin.hash]);
  useEffect(()=>{
    const instance:Lease={active:true,mode:lease.current.mode,plugin,scope,bounds:()=>frame.current?.getBoundingClientRect()};lease.current=instance;
    let raf=0,initialized=false,lastDocument='';
    const post=(value:unknown)=>{if(instance.active)frame.current?.contentWindow?.postMessage(value,'*');};
    const snapshot=()=>{
      if(!initialized||instance.mode==='active'&&sdk?.isolatedApp(instance))return;
      const value=standalone?previewSnapshot(previewTheme!):sdk!.snapshot(instance);
      if(plugin.hostApi===1){
        const data={name:value.editor?.file.name||'文稿',text:value.editor?.text||'',theme:value.theme,saved:!value.editor?.file.payload.untitled&&value.editor?.text===value.editor?.saved,initialEditing:Boolean(value.editor?.file.payload.untitled||value.editor?.file.payload.start_edit)},signature=JSON.stringify(data);
        if(signature!==lastDocument){const contentChanged=!lastDocument||JSON.parse(lastDocument).text!==data.text;lastDocument=signature;post({channel:'cowork-host-v1',event:'document',data:{...data,contentChanged,toolbarIntegrated:writing&&integrated&&instance.mode==='active'&&!hidden}});}
      }
      else post({channel:'cowork-host-v2',event:'state',data:value});
    };
    const schedule=()=>{if(!raf)raf=requestAnimationFrame(()=>{raf=0;snapshot();});};
    const unsubscribe=standalone?undefined:host?.subscribeAll(schedule);
    const commandUnsubscribe=standalone?undefined:host?.subscribe('plugin:command',()=>{
      const command=host.get<any>('plugin:command');
      if(instance.mode==='active'&&command?.pluginId===plugin.id&&command.extensionId===extension.id)post({channel:'cowork-host-v2',event:'command',data:command});
    });
    const draftUnsubscribe=standalone?undefined:scope.conversationId?sdk?.controller.drafts.subscribe(scope.conversationId,schedule):sdk?.controller.drafts.subscribeAll(schedule);
    const fail=(message:string)=>{
      setFailure(message);
      if(readyKey)registry?.failed(message,plugin.hash);
      if(instance.mode==='active'&&registry?.activeApp===plugin){
        console.error('workbench_instance_failed',plugin.id,plugin.hash);
        void registry.appChange('failed',plugin.id,{hash:plugin.hash}).catch(reason=>error?.(reason.message));
      }
    };
    const invoke=async(method:string,params?:unknown)=>standalone?previewInvoke(plugin,previewTheme!,method):sdk!.invoke(instance,method,params);
    const timer=setTimeout(()=>{if(!initialized)fail('界面未能就绪，可停用插件或恢复内置界面。');},15000);
    const listener=async(event:MessageEvent)=>{
      if(event.source!==frame.current?.contentWindow||!instance.active||event.data?.channel!==`cowork-plugin-v${plugin.hostApi}`)return;
      const {method,params,id}=event.data,source=event.source as Window;
      const reply=(result:unknown,reason?:string)=>{if(instance.active)source.postMessage({channel:`cowork-host-v${plugin.hostApi}`,id,result,error:reason},'*');};
      try {
        if(method==='ready'){
          initialized=true;clearTimeout(timer);setReady(true);setFailure('');snapshot();
          if(readyKey)registry?.ready(readyKey,plugin.hash);reply({hostApi:plugin.hostApi});return;
        }
        if(typeof method!=='string'||typeof id!=='string')throw new Error('插件消息格式无效。');
        if(method==='reportError'){
          const message=String(params?.message||'插件操作未完成。').slice(0,2000);
          if(instance.mode!=='active')fail(message);
          else error?.(plugin.name+'：'+message);
          console.error('plugin_command_failed',plugin.id,extension.id,message);reply({reported:true});return;
        }
        if(plugin.hostApi===1){
          if(method==='document.controls'&&writing){
            if(typeof params?.preview!=='boolean')throw new Error('写作视图状态无效。');
            setWritingPreview(params.preview);reply({integrated:integrated&&instance.mode==='active'&&!hidden});return;
          }
          const mapped:Record<string,string>={'document.read':'editors.get','document.change':'editors.change','document.save':'editors.save'};
          if(method==='document.render'){
            const value=await invoke('editors.get') as {text?:string} | undefined;
            reply({html:renderToStaticMarkup(<ReactMarkdown remarkPlugins={[remarkGfm]} components={{a:({children})=><span className="document-link">{children}</span>,img:({alt})=><span>[图片：{alt||'未命名'}]</span>}}>{value?.text||''}</ReactMarkdown>)});return;
          }
          if(!mapped[method])throw new Error('原写作插件不支持此操作。');
          if(method==='document.change'&&instance.mode!=='preview'&&sdk){
            const value=sdk.snapshot(instance);lastDocument=JSON.stringify({name:value.editor?.file.name||'文稿',text:params?.text,theme:value.theme,saved:!value.editor?.file.payload.untitled&&params?.text===value.editor?.saved,initialEditing:Boolean(value.editor?.file.payload.untitled||value.editor?.file.payload.start_edit)});
          }
          const result=await invoke(mapped[method],params) as {text?:string;file?:{name:string}} | undefined;
          reply(method==='document.read'?{text:result?.text,name:result?.file?.name}:result);return;
        }
        reply(await invoke(method,params));
      }catch(reason){reply(null,(reason as Error).message);}
    };
    window.addEventListener('message',listener);
    return ()=>{instance.active=false;clearTimeout(timer);cancelAnimationFrame(raf);unsubscribe?.();commandUnsubscribe?.();draftUnsubscribe?.();window.removeEventListener('message',listener);
      if(scope.tabId&&extension.target==='browser')void window.cowork.call('browser.surface',{tab_id:''}).catch(reason=>error?.(reason.message));
    };
  },[identity,sdk,registry,host,standalone,integrated]);
  return <div className={'plugin-surface'+(hidden?' plugin-warm':'')} aria-hidden={hidden||undefined} data-ready={ready}>
    {!ready&&!failure&&<div className="editor-loading">正在打开界面…</div>}
    {failure&&<div className="plugin-failure" role="alert"><p>{failure}</p>{host&&<button onClick={()=>host.set('host:recoveryOpen',true)}>界面恢复</button>}</div>}
    <iframe ref={frame} title={`${plugin.name} · ${extension.title||extension.target}`} sandbox="allow-scripts" src={url}/>
  </div>;
}

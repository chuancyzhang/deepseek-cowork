import {useEffect, useRef, useState} from 'react';
import {ExternalLink, X} from 'lucide-react';
import {ErrorState, Field, useFormDraft} from '../Management';
import {rpc} from '../managementApi';
import {useWorkbench} from '../host/Host';
import './tools.css';

export function ConnectionForm({detail,enable,confirm,changed,saved,busy,setBusy,quick=false}:{
  detail:any;enable:boolean;quick?:boolean;confirm:(title:string,detail:string,choices:string[])=>Promise<number>;changed:(dirty:boolean)=>void;saved:()=>Promise<void>;busy:boolean;setBusy:(busy:boolean)=>void;
}){
  const [error,setError]=useState(''),[message,setMessage]=useState('');
  const fields:any[]=detail.fields;
  const secrets=fields.filter(field=>field.kind==='secret').map(field=>field.name);
  const form=useFormDraft('connection:'+detail.name,detail.values,changed,secrets);
  const advanced=(field:any)=>!!field.default&&!field.required&&field.kind==='text';
  const required=fields.filter(field=>!advanced(field)),other=fields.filter(advanced);
  async function save(disconnect=false){
    if(disconnect&&await confirm('断开连接？','将清除本机保存的连接信息并停用此工具。',['取消','断开'])!==1)return;
    setBusy(true);setError('');setMessage('');
    const activate=enable&&!detail.enabled&&!disconnect;
    try{
      await rpc('skills.configure',{name:detail.name,values:form.value,enable:activate,disconnect});
      const next=disconnect?{}:{...form.value};
      secrets.forEach(key=>delete next[key]);
      form.done(next);await saved();
      setMessage(disconnect?'连接已断开。':(activate?'已保存并启用':'已保存')+'，首次使用时验证连接。');
    }catch(reason){setError((reason as Error).message);}finally{setBusy(false);}
  }
  function input(field:any){
    const key=field.name,secret=field.kind==='secret',has=detail.configured_fields.includes(key);
    const value=form.value[key]??field.default??'';
    const change=(value:string)=>{setMessage('');form.change({...form.value,[key]:value});};
    return <div key={key}><Field label={field.label}>
      {field.kind==='select'?<select value={value} disabled={busy} onChange={e=>change(e.target.value)}>
        {field.options.map((option:any)=><option key={option.value} value={option.value}>{option.label}</option>)}
      </select>:<input type={secret?'password':'text'} autoComplete="off" disabled={busy} required={field.required&&!(secret&&has)}
        placeholder={secret&&has?'已保存 · 输入新值可替换':field.placeholder} value={value} onChange={e=>change(e.target.value)}/>}
    </Field>
    {field.action_url&&<button type="button" className="text-link" onClick={()=>void rpc('external.open',{url:field.action_url}).catch(error=>setError(error.message))}>
      {field.action_label||'获取凭据'}<ExternalLink size={13}/></button>}
    </div>;
  }
  return <section className="settings-section">{!quick&&<h3>连接服务</h3>}
    <form className="tool-connection" onSubmit={event=>{event.preventDefault();void save();}}>
      <div className="form-grid">{required.map(input)}</div>
      {!!other.length&&<details><summary>高级设置</summary><div className="form-grid">{other.map(input)}</div></details>}
      {error&&<ErrorState message={error}/>}{message&&<span role="status">{message}</span>}
      <div className="button-row"><button className="primary" disabled={busy}>{enable&&!detail.enabled?'保存并启用':'保存连接'}</button>
        {!quick&&!!detail.configured_fields.length&&<button className="secondary" disabled={busy} type="button" onClick={()=>void save(true)}>断开连接</button>}
      </div>
    </form></section>;
}

export default function QuickConnection({name,close,saved}:{name:string;close:()=>void;saved:()=>Promise<void>}){
  const {confirm}=useWorkbench();
  const ref=useRef<HTMLDialogElement>(null);
  const [detail,setDetail]=useState<any>(null),[failure,setFailure]=useState('');
  const [dirty,changed]=useState(false),[busy,setBusy]=useState(false);
  useEffect(()=>{
    const node=ref.current!;
    node.showModal();
    let active=true;
    void rpc('skills.get',{name}).then(value=>{if(active)setDetail(value);}).catch(reason=>{if(active)setFailure(reason.message);});
    return ()=>{active=false;node.close();};
  },[name]);
  async function leave(){
    if(!busy&&(!dirty||await confirm('离开连接设置？','已输入的普通字段会保留，凭据需重新填写。',['继续填写','离开'])===1))close();
  }
  return <dialog className="quick-connection" ref={ref} aria-label="连接工具" onCancel={event=>{event.preventDefault();void leave();}}>
    <div className="section-heading"><h3>连接{detail?.display_name||'工具'}</h3>
      <button className="icon-button" disabled={busy} aria-label="关闭连接设置" onClick={leave}><X size={16}/></button></div>
    {failure?<ErrorState message={failure}/>:detail?<ConnectionForm quick detail={detail} enable confirm={confirm} changed={changed}
      saved={saved} busy={busy} setBusy={setBusy}/>:<p role="status">正在读取…</p>}
  </dialog>;
}

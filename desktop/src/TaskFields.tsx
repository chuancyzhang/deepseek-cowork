import {useRef, useState, type RefObject} from 'react';
import {Plus} from 'lucide-react';
import Dialog from './Dialog';
import {rpc} from './managementApi';
import type {ReusableTask} from './reusableTasks';
import './reusableTask.css';

export type Answers = Record<string,string>;

export function taskLabels(prompt:string){
  return [...new Set(Array.from(prompt.matchAll(/【填写：([^【】\r\n]{1,48})】/gu), match=>match[1]))];
}

export function taskAnswers(labels:string[], values:Answers){
  return Object.fromEntries(labels.map(label=>[label,Object.hasOwn(values,label)?values[label].trim():'']));
}

export function TaskFieldPicker({input,change}:{input:RefObject<HTMLTextAreaElement|null>;change:(prompt:string)=>void}){
  const [label,setLabel]=useState(''),[open,setOpen]=useState(false);
  const valid=label.trim()&&!/[【】\r\n]/u.test(label);
  function insert(token:string){
    const field=input.current;
    if(!field)return;
    const {selectionStart:start,selectionEnd:end,value}=field;
    change(value.slice(0,start)+token+value.slice(end));
    setOpen(false);setLabel('');
    requestAnimationFrame(()=>{field.focus();field.setSelectionRange(start+token.length,start+token.length);});
  }
  return <div className="task-fields-picker">
    <button type="button" className="text-link" aria-expanded={open} onClick={()=>setOpen(!open)}><Plus size={14}/>插入填写项</button>
    {open&&<><button type="button" className="secondary" onClick={()=>insert('【当前日期】')}>当前日期</button>
      <button type="button" className="secondary" onClick={()=>insert('【当前项目】')}>当前项目</button>
      <div><input aria-label="填写项名称" autoFocus maxLength={48} placeholder="每次填写，例如股票名称" value={label}
        onChange={e=>setLabel(e.target.value)} onKeyDown={e=>{
          if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();if(valid)insert('【填写：'+label.trim()+'】');}
        }}/>
      <button type="button" className="secondary" disabled={!valid} onClick={()=>insert('【填写：'+label.trim()+'】')}>插入</button></div></>}
  </div>;
}

export function TaskInputs({labels,values,change}:{labels:string[];values:Answers;change:(answers:Answers)=>void}){
  return labels.map(label=><label key={label}>{label}<input required maxLength={2000} autoComplete="off"
    value={Object.hasOwn(values,label)?values[label]:''} onChange={e=>change({...values,[label]:e.target.value})}/></label>);
}

export function TaskRunDialog({item,close,opened}:{item:ReusableTask;close:()=>void;opened:(id:string)=>void}){
  const labels=taskLabels(item.prompt);
  const [values,setValues]=useState<Answers>({}),[busy,setBusy]=useState(false),[failure,setFailure]=useState('');
  const request=useRef<{key:string;id:string}|null>(null);
  const fields=taskAnswers(labels,values);
  async function run(){
    const key=JSON.stringify([item.id,item.revision,fields]);
    if(request.current?.key!==key)request.current={key,id:crypto.randomUUID()};
    setBusy(true);setFailure('');
    try{
      const receipt=await rpc('favorites.run',{id:item.id,revision:item.revision,fields,request_id:request.current.id});
      if(receipt.error||!receipt.conversation_id){
        if(receipt.status==='error')request.current=null;
        throw Error(receipt.error||'尚未收到运行结果，请重试核对。');
      }
      close();opened(receipt.conversation_id);
    }catch(reason){setFailure((reason as Error).message);}finally{setBusy(false);}
  }
  return <Dialog title={item.name} className="reusable-task" onClose={close} closeDisabled={busy}>
    <form onSubmit={event=>{event.preventDefault();void run();}}>
      <fieldset disabled={busy}><TaskInputs labels={labels} values={values} change={setValues}/></fieldset>
      {failure&&<span role="alert" className="error-text">{failure}</span>}
      <div className="button-row"><button type="button" className="secondary" disabled={busy} onClick={close}>取消</button>
        <button className="primary" disabled={busy||Object.values(fields).some(value=>!value)}>{busy?'正在提交…':'开始运行'}</button></div>
    </form>
  </Dialog>;
}

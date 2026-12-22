import {useCallback, useEffect, useId, useState} from 'react';
import {Monitor, MousePointer2, X} from 'lucide-react';
import './DesktopControl.css';

type Frame = {image?:string; title?:string; pointer?:number[]; busy?:boolean; message?:string};
type Control = {human:boolean; pending?:{receipt_id:string}; grants?:string[]; activity?:string; preview?:Frame};

export default function DesktopControl({cid, run, error}: {cid:string; run:string; error:(message:string)=>void}) {
  const panel = useId();
  const [state, setState] = useState<Control>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const control = useCallback((command:string, receipt_id?:string) =>
    window.cowork.call<Control>('skills.computer_control', {conversation_id:cid, run_id:run, command, receipt_id}), [cid, run]);
  useEffect(() => {
    if (busy) return;
    let alive = true, timer:number;
    async function refresh() {
      try {
        const result = await control(open && !document.hidden ? 'preview' : 'status');
        if (!alive) return;
        setState(previous => result.preview?.busy && previous?.preview?.image
          ? {...result, preview:{...previous.preview, busy:true}} : result);
        setFailure('');
      } catch (reason) {
        if (alive) setFailure((reason as Error).message);
      } finally {
        if (alive && open) timer = window.setTimeout(refresh, 950);
      }
    }
    void refresh();
    return () => {alive = false; clearTimeout(timer);};
  }, [control, open, busy]);
  async function change(command:string) {
    setBusy(true);
    try {setState(await control(command, state?.pending?.receipt_id)); setFailure('');}
    catch (reason) {error((reason as Error).message);}
    finally {setBusy(false);}
  }
  const frame = state?.preview;
  return <>
    <button className="icon-button" aria-label="电脑操作预览" title="电脑操作预览" aria-expanded={open}
      popoverTarget={panel}><Monitor size={16}/></button>
    <button className="toolbar-button" disabled={busy || !state} onClick={() => void change(state?.human ? 'return' : 'take')}
      title={state?.human ? '交还后 AI 将重新观察窗口' : '暂停当前任务并接管电脑'}>
      {state?.human ? '交还电脑' : '接管电脑'}</button>
    <section id={panel} popover="auto" className="desktop-preview" aria-label="当前任务的电脑操作"
      onToggle={event => setOpen(event.newState === 'open')}>
      <div className="desktop-preview-header">
        <strong>{state?.human ? '你已接管电脑' : frame?.title || '电脑操作'}</strong>
        <button aria-label="关闭预览" className="icon-button" popoverTarget={panel} popoverTargetAction="hide"><X size={16}/></button>
      </div>
      {failure ? <p role="alert">{failure}</p> : !state?.human && (frame?.image ? <>
        <div className="desktop-preview-screen">
          <img alt="本机窗口实时预览" src={frame.image}/>
          {frame.pointer && <MousePointer2 aria-label="最近操作位置" size={22}
            style={{left:frame.pointer[0]*100+'%', top:frame.pointer[1]*100+'%'}}/>}
        </div>
        <small>{frame.busy ? '正在操作，显示上一帧' : '预览仅在本机显示。指针标出最近操作位置。'}</small>
      </> : <p>{frame?.message || '正在读取窗口…'}</p>)}
      {state?.activity && <p role="status">{state.activity}</p>}
      {state?.pending && <div role="status">
        <p>上一次操作的结果未确认，后续输入已暂停。{!state.human && '可接管电脑并核实结果。'}</p>
        {state.human && <button className="secondary" disabled={busy} onClick={() => void change('resolve')}>已核实，解除限制</button>}
      </div>}
      {!!state?.grants?.length && <div>
        <p>本任务可读取和填写 {state.grants.join('、')}</p>
        <button className="secondary" disabled={busy} onClick={() => void change('revoke')}>撤销应用授权</button>
      </div>}
    </section>
  </>;
}

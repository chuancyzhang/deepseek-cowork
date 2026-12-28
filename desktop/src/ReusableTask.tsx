import {useEffect, useRef, useState} from 'react';
import {Copy, Cpu, FileText, FlaskConical, Folder, History, LoaderCircle, Paperclip, Pencil, WandSparkles, X} from 'lucide-react';
import Dialog from './Dialog';
import {TaskInputs, TaskFieldPicker, taskLabels, taskAnswers, type Answers} from './TaskFields';
import {useFormDraft} from './Management';
import {operation,rpc} from './managementApi';
import {useHost,useHostField} from './host/context';
import {useOptionalWorkbench} from './host/Host';
import {useStudioModel,useStudioShelf} from './studio';
import {taskInProject, type TaskDialogRequest, type ReusableTask, type TaskTemplate} from './reusableTasks';
import type {ProjectRecord, Settings} from './types';
import {pathKey,projectLayoutPath} from './projects';
import './reusableTask.css';

type Suggestion = TaskTemplate & {project?: ProjectRecord | null};
type Loaded = {tasks: ReusableTask[]; suggestion: Suggestion; task?: ReusableTask};
type Props = {openConversation?: (id: string) => void};
type TaskContent=TaskTemplate & {local:boolean};
type TaskReviewProps={
  cid:string; modelId:string; project?:ProjectRecord|null; value:TaskContent;
  change:(value:TaskContent)=>void; save:(previous?:ReusableTask)=>Promise<void>; disabled:boolean;
};
const noDirty = () => {};
type SavedExample={sample:string;expected:string};

function useTaskExamples(scope:string){
  const host=useHost();
  const shelf=useStudioShelf<SavedExample>('examples',scope);
  const legacyKey='form:examples:'+scope;
  const legacy=host.values.get(legacyKey) as SavedExample[]|undefined;
  const [failure,fail]=useState('');
  const [saving,setSaving]=useState(false);
  const examples=shelf.revision===-1&&legacy?legacy:shelf.value;
  async function save(value:SavedExample[]){
    setSaving(true);fail('');
    try{
      await shelf.save(value);
      if(legacy)host.set(legacyKey,undefined);
    }catch(e){fail((e as Error).message);}
    finally{setSaving(false);}
  }
  useEffect(()=>{
    if(!scope||!shelf.ready||!legacy?.length)return;
    // The encrypted shelf is authoritative once written, even after a lost save receipt.
    if(shelf.revision===-1)void save(legacy);
    else host.set(legacyKey,undefined);
  },[scope,shelf.ready,shelf.revision]);
  return {examples,save,saving,ready:shelf.ready,revision:shelf.revision,failure:failure||shelf.failure,
    retry:()=>{fail('');shelf.refresh();}};
}

export function ReusableTaskDialog(props: Props) {
  const [request, setRequest] = useHostField<TaskDialogRequest | null>('reusableTask:dialog', null);
  return request && <TaskDialog {...props} request={request} close={() => setRequest(null)}/>;
}

function TaskDialog({request, close, openConversation}: Props & {request: TaskDialogRequest; close: () => void}) {
  const [data, setData] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setFailure('');
    async function load() {
      const tasks=await rpc<ReusableTask[]>('favorites.list');
      if (!live) return;
      if (request.kind === 'run') {
        const task = tasks.find(item => item.id === request.task.id);
        if (!task?.reusable) throw Error('没有找到这项做法，请返回常用任务查看。');
        setData({tasks, task, suggestion:{...task, project:request.project}});
      } else {
        setData({tasks, suggestion:{...request.template, project:request.project}});
      }
    }
    void load().catch(error => {if (live) setFailure(error.message);});
    return () => {live = false;};
  }, [request, attempt]);
  if (!data) return <Dialog title={request.kind === 'run' ? request.task.name : '保存到常用任务'} onClose={close}>
    {failure ? <><p role="alert" className="error-text">{failure}</p>
      <button className="secondary" onClick={() => setAttempt(value => value+1)}>重试</button></>
      : <p role="status"><LoaderCircle className="spin" size={16}/> 正在读取做法…</p>}
  </Dialog>;
  return <DialogForm request={request} {...data} close={close} openConversation={openConversation}/>;
}

type FormProps=Loaded & Props & {close:()=>void};

function DialogForm({request,...props}:FormProps & {request:TaskDialogRequest}){
  const {task,suggestion}=props;
  const [settings]=useHostField<Settings|null>('settings',null);
  const project=suggestion.project || (task?.workspace_dir ? settings?.projects.find(p=>taskInProject(task,p)) : undefined);
  const scopeKey=project ? pathKey(projectLayoutPath(project)) : '';
  const key=JSON.stringify([request.kind,scopeKey,request.kind==='run' ? request.task.id : suggestion.name]);
  const form=useFormDraft('reusable:' + key, {
    name:suggestion.name,prompt:suggestion.prompt,requires_files:Boolean(suggestion.requires_files),local:Boolean(project),
  },noDirty);
  return <TaskForm {...props} form={form}/>;
}

export function TaskReview(props:TaskReviewProps){
  const [tasks,setTasks]=useState<ReusableTask[]>();
  const [failure,fail]=useState('');
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    let live=true;
    rpc<ReusableTask[]>('favorites.list').then(rows=>{if(live)setTasks(rows)}).catch(error=>{if(live)fail(error.message)});
    return ()=>{live=false};
  },[attempt]);
  if(!tasks)return failure?<div role="alert">{failure}<button className="text-link" onClick={()=>{fail('');retry(v=>v+1)}}>重试</button></div>:<span role="status">正在读取常用任务…</span>;
  return <TaskForm tasks={tasks} review={props} suggestion={{...props.value,project:props.project}}
    close={noDirty} form={{value:props.value,saved:props.value,change:props.change,done:noDirty,dirty:false}}/>;
}

function TaskForm({review,form,tasks,suggestion,task,close,openConversation}:FormProps & {
  review?:TaskReviewProps;form:Pick<ReturnType<typeof useFormDraft>,'value'|'saved'|'dirty'|'change'|'done'>
}) {
  const c = useOptionalWorkbench();
  const selected=useStudioModel(review?.cid);
  const [source]=useState(selected);
  const [settings] = useHostField<Settings | null>('settings', null);
  const [current, setCurrent] = useState(task);
  // An existing task owns its model, even when opened from a different chat.
  const route=review ? {model_id:review.modelId,conversation_id:review.cid} : current?.model_id ? {model_id:current.model_id} : source.route;
  const label=settings?.models.find(m=>m.id===route.model_id)?.label||
    (review&&settings?'原模型不可用':current?.model_id&&settings?'模型不可用，请在「编辑任务」中重新选择':source.label);
  const [choices, setChoices] = useState(tasks);
  const [paths, setPaths] = useState<string[]>([]);
  const taskPrompt=useRef<HTMLTextAreaElement>(null);
  const [answers,setAnswers]=useState<Answers>({});
  const [future, setFuture] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [stage,setStage]=useState('');
  const [trial,setTrial]=useState<{key:string;before?:string;after:string;source:string}|null>(null);
  const resultRef=useRef<HTMLElement>(null);
  useEffect(()=>{if(trial)resultRef.current?.scrollIntoView({block:'nearest'});},[trial]);
  const [past,setPast]=useState<(TaskTemplate & {updated_at:number;revision:number})[]>();
  const [fork,setFork]=useState(false);
  const [testing,setTesting]=useState(false);
  const [clean,setClean]=useState<{prompt:string;changes:string;source:string}>();
  const [undoClean,setUndoClean]=useState('');
  const [sample,setSample]=useState('');
  const [expected,setExpected]=useState('');
  const [batch,setBatch]=useState<{key:string;rows:{sample:string;expected:string;before?:string;after?:string;error?:string}[]}>();
  const [batchError,setBatchError]=useState('');
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const requests = useRef(new Map<string,string>());
  const project = suggestion.project || (task?.workspace_dir ? settings?.projects.find(p=>taskInProject(task,p)) : undefined);
  const [destination,setDestination]=useState(project?.path || '');
  // An unfinished edit to a global task may still refer to one project's work.
  const scopeKey=project ? pathKey(projectLayoutPath(project)) : '';
  const value = form.value;
  const needsFiles=!!value.requires_files;
  const set = (name: string, next: string | boolean) => form.change({...value, [name]:next});
  const prompt = value.prompt.trim(), name = value.name.trim();
  const local = fork ? !!destination : Boolean(project && value.local);
  const targetProject = fork ? settings?.projects.find(p=>p.path===destination) : project;
  const matches = choices.filter(item => item.name.trim().toLowerCase() === name.toLowerCase() &&
    Boolean(item.workspace_dir) === local && taskInProject(item, local ? targetProject : null));
  const duplicate = !current && matches.length === 1 && matches[0].reusable ? matches[0] : undefined;
  const changed = current && (current.prompt !== prompt || Boolean(current.requires_files)!==needsFiles);
  const updating = Boolean(!fork && (current && changed && future || duplicate));
  const previous=current||duplicate;
  const inherited = previous?.schedule;
  const scope = current?.workspace_dir ? settings?.projects.find(p => taskInProject(current,p))?.name || current.workspace_dir
    : project?.name || '独立聊天';
  const labels=taskLabels(prompt),fields=taskAnswers(labels,answers);
  const runPrompt=prompt.replace(/【填写：([^【】\r\n]{1,48})】/gu,(token:string,label:string)=>fields[label]||token);
  const inputs={id:previous?.id,revision:previous?.revision,prompt:runPrompt,paths,sample,requires_files:needsFiles,...route};
  const trialKey=JSON.stringify(inputs);
  const reviewed=trial?.key===trialKey ? trial : null;
  const saveCopy=fork||!current;
  const differentModel=duplicate?.model_id&&duplicate.model_id!==route.model_id;
  const ready = !busy && !review?.disabled && !differentModel && !!prompt && (saveCopy ? !!name && (!matches.length || !!duplicate) && (!local||!!targetProject)
    : updating || (Object.values(fields).every(Boolean) && (!current?.requires_files || paths.length>0)));
  const [projectOnly,setProjectOnly]=useState(false);
  const exampleScope=current?JSON.stringify(['run',(current.workspace_dir||projectOnly)?scopeKey:'',current.id]):'';
  const saved=useTaskExamples(exampleScope);
  const {examples}=saved;
  const batchKey=JSON.stringify({...inputs,paths:[],sample:'',exampleScope,examplesRevision:saved.revision});
  async function replay(){
    if(!current||busy||controller.current||!examples.length)return;
    const abort=controller.current=new AbortController();
    setBusy(true);setBatchError('');setBatch({key:batchKey,rows:[]});
    try{
      for(const [index,ex] of examples.entries()){
        setStage('正在复查 '+(index+1)+' / '+examples.length+'…');
        try{
          const result=await operation('studio.trial',{...inputs,paths:[],sample:ex.sample},undefined,abort.signal);
          setBatch(b=>b&&{...b,rows:[...b.rows,{...ex,...result}]});
        }catch(error){
          if(abort.signal.aborted){setBatchError('复查已停止，完成的结果保留在下方。');break;}
          setBatch(b=>b&&{...b,rows:[...b.rows,{...ex,error:(error as Error).message}]});
        }
      }
    }finally{controller.current=null;setBusy(false);setStage('');}
  }
  async function inspect(action:'trial'|'versions'|'simplify'){
    if(busy||controller.current)return;
    const abort=new AbortController();
    controller.current=abort;
    setBusy(true);setFailure('');setStage(action==='trial'?'正在只读试算…':'正在读取版本…');
    try{
      if(action==='versions')setPast(await rpc('studio.versions',{id:previous?.id}));
      else if(action==='simplify'){
        setStage('正在检查可以合并的要求…');
        const result=await operation('studio.simplify',{prompt,...route},undefined,abort.signal);
        setClean({...result,source:prompt});
      }
      else {
        if(action==='trial')setTrial(null);
        const result=await operation('studio.trial',inputs,
          job=>{if(job.message)setStage(job.message);},abort.signal);
        setTrial({...result,key:trialKey});
      }
    }catch(error){if(!abort.signal.aborted)setFailure((error as Error).message);}
    finally{controller.current=null;setStage('');setBusy(false);}
  }
  async function cancel() {
    if (busy) return;
    if (form.dirty || paths.length || sample || Object.values(answers).some(Boolean) || needsFiles!==!!suggestion.requires_files) {
      if (c && await c.confirm('放弃这次编辑？', '已保存的做法和历史结果会保留。', ['继续编辑','放弃编辑']) !== 1) return;
      form.done(form.saved);
    }
    close();
  }
  async function choose() {
    setBusy(true);
    try {
      const files = await rpc<string[]>('dialog.choose', {kind:'files'});
      if (files.length) {setPaths(previous => [...new Set([...previous,...files])]); setFailure('');}
    } catch (error) {setFailure((error as Error).message);}
    finally {setBusy(false);}
  }
  // Reconcile a lost receipt with the same request. A deliberate edit starts
  // a new operation and never changes a submitted task in place.
  function requestId(method: string, payload: unknown) {
    const fingerprint = method + JSON.stringify(payload);
    if (!requests.current.has(fingerprint)) requests.current.set(fingerprint, crypto.randomUUID());
    return requests.current.get(fingerprint)!;
  }
  async function submit() {
    if (!ready) return;
    if (updating && !reviewed) return inspect('trial');
    setBusy(true);setFailure('');
    try {
      if(review)return await review.save(updating?duplicate:undefined);
      const target=current;
      if(saveCopy || updating){
        const fields=updating?{id:previous!.id,revision:previous!.revision,prompt,
          ...(needsFiles!==!!previous!.requires_files?{requires_files:needsFiles}:{})}:{
          name,prompt,reusable:true,requires_files:needsFiles,model_id:route.model_id,
          execution_mode:local?'workspace':'chat',workspace_dir:local?targetProject!.path:'',
          ...(fork && current?.skill_names?{skill_names:current.skill_names}:{}),
        };
        await rpc('favorites.save',{value:fields,request_id:requestId('save',fields)});
        form.done();close();
        c?.setNotice(updating?'做法已更新，原版可在「历史版本」找回。':'已保存到常用任务，下次可以直接使用。');
        return;
      }
      if(!target)return;
      const input = {id:target.id, revision:target.revision, prompt, paths, model_id:route.model_id,
        ...(labels.length?{fields}:{}),
        project_path:!target.workspace_dir && project ? project.path : ''};
      const receipt = await rpc<{conversation_id:string; error?:string; status:string}>('favorites.reuse',
        {...input, request_id:requestId('run',input)});
      if (receipt.error || !receipt.conversation_id) {
        if (receipt.status === 'error') requests.current.clear();
        throw Error(receipt.error || '这次提交还没有回执，请重试核对。');
      }
      form.done(); close();
      if (openConversation) openConversation(receipt.conversation_id);
      else await c?.switchConversation(receipt.conversation_id);
    } catch (error) {setFailure((error as Error).message);}
    finally {setBusy(false);}
  }
  async function refresh() {
    setBusy(true);
    try {
      const items = await rpc<ReusableTask[]>('favorites.list');
      if (current) {
        const next = items.find(item => item.id === current.id);
        if (!next?.reusable) throw Error('原做法已删除，仍可复制当前内容。');
        setCurrent(next);setTrial(null);
      }
      setChoices(items); setFailure('');
    } catch (error) {setFailure((error as Error).message);}
    finally {setBusy(false);}
  }
  function rename() {
    let candidate = name + '（副本）', count = 2;
    while (choices.some(item => item.name === candidate)) candidate = name + '（副本 ' + count++ + '）';
    set('name',candidate);
  }
  const filePicker=<div className="reusable-files">
    <button type="button" className="secondary" onClick={()=>void choose()}><Paperclip size={15}/>选择文件</button>
    {!paths.length&&needsFiles&&<small>每次使用新文件</small>}
    {paths.map(path=><div key={path} title={path}><FileText size={15}/><span>{path.split(/[\\/]/).pop()}</span>
        <button type="button" className="icon-button" aria-label={'移除 '+path} onClick={()=>setPaths(paths.filter(item=>item!==path))}><X size={14}/></button></div>)}
  </div>;
  const body=<form onSubmit={event=>{event.preventDefault();void submit();}}>
      <fieldset disabled={busy||saved.saving||review?.disabled}>
        {current&&!fork?<><div className="trial-toolbar">
          <span className="task-location"><Folder size={15}/>{scope}</span>
          <button className="icon-button" title="历史版本" aria-label="历史版本" aria-expanded={!!past} type="button" onClick={()=>past?setPast(undefined):void inspect('versions')}><History size={16}/></button>
          <button className="icon-button" title="另存一份" aria-label="另存一份" type="button" onClick={()=>{rename();setFork(true);}}><Copy size={16}/></button>
        </div>
          {past&&<div className="trial-history">{!past.length?<small>还没有旧版。</small>:past.map(v=><details key={v.revision}>
            <summary>第 {v.revision} 版 · {new Date(v.updated_at*1000).toLocaleDateString()} · {v.prompt.slice(0,24)}</summary>
            <p>{v.prompt}</p><button className="secondary" type="button" onClick={()=>{form.change({...value,prompt:v.prompt,requires_files:!!v.requires_files});setFuture(true);setPast(undefined);}}>作为草稿恢复</button>
          </details>)}</div>}
          {filePicker}
        </>:review?<label className="draft-name"><input aria-label="任务名称" required maxLength={128} value={value.name} placeholder="任务名称" onChange={e=>set('name',e.target.value)}/><Pencil size={15}/></label>
          :<label>任务名称<input autoFocus required value={value.name} placeholder="给这项做法起个名字" onChange={e=>set('name',e.target.value)}/></label>}
        <div className="task-prompt">
          {!review&&<div className="trial-toolbar">
            <label htmlFor="task-reuse-instructions">{current&&!fork?(changed&&future?'以后怎么做':'这次怎么做'):'下次保留的做法'}</label>
            {current&&<button type="button" className="icon-button" aria-label="帮我理顺做法" title="帮我理顺做法" disabled={!prompt}
              onClick={()=>void inspect('simplify')}><WandSparkles size={15}/></button>}
            {undoClean&&<button type="button" className="text-link" onClick={()=>{set('prompt',undoClean);setUndoClean('');}}>撤销精简</button>}
          </div>}
          <textarea ref={taskPrompt} id={review?undefined:'task-reuse-instructions'} aria-label={review?'任务内容':undefined} required rows={4} value={value.prompt} placeholder="要做什么，有哪些要求？" onChange={e=>{setUndoClean('');set('prompt',e.target.value);}}/>
          <TaskFieldPicker input={taskPrompt} change={prompt=>set('prompt',prompt)}/>
          {current&&!fork&&!updating&&<TaskInputs labels={labels} values={answers} change={setAnswers}/>}
          {!current&&!review&&<small>只保存做法，不含附件和原回答。</small>}
        </div>
        {clean&&clean.source===prompt&&<div className="trial-history">
            <strong>建议修改 · 请核对例外和限制</strong><p>{clean.changes}</p><p>{clean.prompt}</p>
            <div className="trial-toolbar"><button type="button" className="secondary" disabled={clean.prompt===prompt}
              onClick={()=>{setUndoClean(prompt);set('prompt',clean.prompt);setClean(undefined);}}>先用这版草稿</button>
              <button type="button" className="text-link" onClick={()=>setClean(undefined)}>保留原文</button></div>
        </div>}
        {current&&!fork&&changed&&<div className="reusable-choice" role="group" aria-label="改动适用范围">
          <label><input type="radio" name="scope" checked={!future} onChange={()=>setFuture(false)}/>仅这次</label>
          <label><input type="radio" name="scope" checked={future} onChange={()=>setFuture(true)}/>以后也这样</label>
        </div>}
        {saveCopy&&<>
          {review?<div className="task-options">
            {project&&<label><Folder size={15}/><select aria-label="可用范围" value={local?'project':'all'} onChange={e=>set('local',e.target.value==='project')}>
              <option value="project">{project.name}</option><option value="all">所有项目</option>
            </select></label>}
            <button type="button" aria-label="每次选新文件" title="每次选新文件" aria-pressed={needsFiles} onClick={()=>set('requires_files',!needsFiles)}><Paperclip size={15}/>{needsFiles&&'每次选新文件'}</button>
            {!updating&&<button type="button" aria-label="试用与例子" title="试用与例子" aria-expanded={testing} onClick={()=>setTesting(!testing)}><FlaskConical size={16}/></button>}
          </div>:<>
          <label className="reusable-check"><input type="checkbox" checked={needsFiles} onChange={e=>{set('requires_files',e.target.checked);}}/>每次运行前选择新文件</label>
          {fork?<label>副本保存到<select value={destination} onChange={e=>setDestination(e.target.value)}>
            <option value="">我的所有项目</option>{settings?.projects.filter(p=>!p.hidden&&!p.archived).map(p=><option key={p.path} value={p.path}>{p.name}</option>)}
          </select><small>不复制原计划、文件或历史结果。</small></label>:project?<label>保存到<select value={local?'project':'all'} onChange={e=>set('local',e.target.value==='project')}>
            <option value="project">仅「{project.name}」项目</option><option value="all">我的所有项目</option>
          </select></label>:<small>保存到「我的所有项目」的常用任务</small>}</>}
          {!!matches.length&&<div className="reusable-duplicate" role="status">
            <strong>{duplicate?'已有同名做法':'已有同名任务，请换个名称'}</strong>
            {duplicate&&<p>{duplicate.prompt}</p>}
            {differentModel&&<p role="alert">已有做法使用另一模型。请另存一份，或先在「编辑任务」中更换模型。</p>}
            <button type="button" className="text-link" onClick={rename}>另存一份</button>
          </div>}
        </>}
        {updating&&inherited&&<small>定时计划{inherited.enabled?'已启用':'已暂停'}。{inherited.prompt_mode==='custom'?'计划使用独立说明，不受影响。':'之后将按新版执行。'}历史结果保留。</small>}
        {!current&&updating&&filePicker}
        <details className="trial-history" hidden={!!review&&!testing&&!updating} open={review?testing||updating:updating&&!paths.length||undefined}>
          <summary>试用与例子{examples.length?'（'+examples.length+'）':''}</summary>
          <small>只读试用会读取样例和所选文件的文字，表格只读第一张表。不调用工具、发消息或启动计划。</small>
          {saveCopy&&!updating&&filePicker}
          <label>样例<textarea aria-label="试用样例" rows={2} placeholder="粘贴一小段业务数据，或使用选中的文件" value={sample} onChange={e=>setSample(e.target.value)}/></label>
          <label>期望结果<input aria-label="期望结果" value={expected} onChange={e=>setExpected(e.target.value)} placeholder="例如，退款合计 200 元"/></label>
          {current&&<>
          {project&&!current.workspace_dir&&<label>例子范围
            <select aria-label="例子范围" value={projectOnly?'project':'global'} onChange={e=>setProjectOnly(e.target.value==='project')}>
              <option value="global">通用例子（所有项目可见）</option>
              <option value="project">仅「{project.name}」</option>
            </select></label>}
          {saved.failure&&<p role="alert">{saved.failure} <button type="button" className="text-link" onClick={saved.retry}>重新读取</button></p>}
          {saved.saving&&<small role="status">正在保存例子…</small>}
          <button type="button" className="text-link" disabled={!saved.ready||!sample.trim()||!expected.trim()} onClick={()=>{
            void saved.save([{sample,expected},...examples.filter(v=>v.sample!==sample)]);
          }}>在本机保留例子</button>
          {examples.map((ex,i)=><div className="trial-toolbar" key={i}>
            <button type="button" className="text-link" onClick={()=>{setSample(ex.sample);setExpected(ex.expected);}}>{ex.expected.slice(0,32)}</button>
            <button type="button" onClick={()=>void saved.save(examples.filter(v=>v!==ex))}>移除</button>
          </div>)}
          {examples.length>0&&<button className="secondary" type="button" disabled={busy||!prompt} onClick={()=>void replay()}>复查全部例子（{examples.length}）</button>}
          {batch?.key===batchKey&&<>
            <small>仅用已保存的例子，不附加当前文件。文字匹配只供定位，结论请手动核对。</small>
            {batch.rows.map((row,i)=><details key={i}>
              <summary>例子 {i+1} · {row.error?'未完成':row.after?.includes(row.expected)?'包含预期文字':'未找到预期文字'}</summary>
              <p>输入 · {row.sample}</p><p>预期 · {row.expected}</p>
              {row.before&&<p>原版 · {row.before}</p>}
              {row.error?<p role="alert">{row.error}</p>:<p>草稿 · {row.after}</p>}
            </details>)}
            {batchError&&<small role="status">{batchError}</small>}
          </>}</>}
          {(!updating||reviewed)&&<button type="button" className="secondary" disabled={busy||!prompt} onClick={()=>void inspect('trial')}>{reviewed?'重新试用':'只读试用'}</button>}
        </details>
        {reviewed&&<section ref={resultRef} className="trial-result" aria-label="试用结果">
          <strong>只读试用 · {reviewed.source}</strong>
          <div>{reviewed.before&&<article><strong>原版</strong><p>{reviewed.before}</p></article>}
            <article><strong>草稿</strong><p>{reviewed.after}</p></article></div>
          {expected&&<p>你的预期 · {expected}（请核对实际结果）</p>}
        </section>}
      </fieldset>
      {stage&&<div role="status" className="trial-toolbar"><span>{stage}</span><button type="button" className="secondary" onClick={()=>controller.current?.abort()}>停止</button></div>}
      {failure&&<div role="alert"><p className="error-text">{failure}</p>
        <button type="button" className="text-link" disabled={busy} onClick={()=>void refresh()}>读取最新版本并保留输入</button></div>}
      <div className="button-row">
        <small title={'试用和运行 · '+label} className="task-recipient"><Cpu size={14} aria-label="模型"/>{label}</small>
        {!review&&<button type="button" className="secondary" disabled={busy} onClick={()=>void cancel()}>取消</button>}
        <button type="submit" className="primary" disabled={!ready}>{busy&&<LoaderCircle className="spin" size={16}/>}
          {updating ? reviewed?'确认采用新版':'对比试用' : review?'保存到常用任务':saveCopy?'保存做法':'开始运行'}</button>
      </div>
    </form>;
  if(review)return <div className="reusable-task review-task">{body}</div>;
  return <Dialog className={'reusable-task'+(reviewed?' trial-open':'')} title={current?current.name:'保存到常用任务'} onClose={()=>void cancel()}>{body}</Dialog>;
}

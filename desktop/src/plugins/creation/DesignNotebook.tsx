import {operation} from '../../managementApi';
import type {WorkspaceView} from '../../Workspace';
import {useState,useEffect,useRef,type ReactNode} from 'react';
import {Check, ChevronRight, LoaderCircle, Plus, RotateCcw, X} from 'lucide-react';
import {useWorkbench} from '../../host/Host';
import {messageText} from '../../runtime';
import {practiceInstructions,designRequest, emptyPlan, noteVersion, sameExample, rememberResult, suggestions,
  ruleImpact, type Comparison, type CheckResult, type Decision, type DesignPlan, type Example} from './designPlan';

type Props = {
  extra:ReactNode; tab:string; target:string; previewHash?:string; busy:boolean; previousTheme:string;
  onPreview:(id:string)=>void; onTheme:()=>void; onDraft:(text:string)=>void;
  onTry:(item:Example)=>void; onTab:(tab:string)=>void;
  onRestart:(keep:Keep)=>void;
};
export type Keep = {goal:boolean;rules:boolean;cases:boolean};
const states:Record<Decision,string>={confirmed:'已确定',pending:'待确认',dropped:'已放下'};

export function DesignNotebook({extra,tab,target,previewHash,busy,previousTheme,onTab,onTry,onDraft,onRestart,onPreview,onTheme}:Props) {
  const c=useWorkbench();
  const cid=c.current!.id;
  const plan=c.workspaceView.creationPlan || emptyPlan;
  const {goal,rules,cases,versions=[],directions=[]}=plan;
  const [keep,setKeep]=useState<Keep>({goal:false,rules:true,cases:true});
  const [step,setStep]=useState('');
  const [issue,setIssue]=useState('');
  const running=useRef<AbortController|null>(null);
  useEffect(()=>()=>running.current?.abort(),[]);
  const instructions=practiceInstructions(plan);
  const [baseline,setBaseline]=useState(()=>cases.find(row=>row.comparison?.updated===instructions)?.comparison?.original||'');
  const choices=versions.map((v,i)=>({text:practiceInstructions(v),name:'笔记第 '+(versions.length-i)+' 版'}))
    .filter((v,i,rows)=>v.text&&v.text!==instructions&&rows.findIndex(other=>other.text===v.text)===i);
  const original=choices.find(v=>v.text===baseline)?.text||choices[0]?.text;
  const modelId=c.current?.meta.selected_model_id||c.settings?.selected_model_id;
  const applicable=(row:Example)=>row.comparison?.original===original&&row.comparison?.updated===instructions&&
    row.comparison?.sample===row.condition?row.comparison:undefined;
  const comparisons=cases.map(applicable).filter((x):x is Comparison=>!!x);
  async function practice(items:Example[],compare=false){
    if(running.current||!instructions)return;
    const ctrl=running.current=new AbortController();
    setIssue('');
    try{
      for(const [i,item] of items.entries()){
        setStep((compare?'正在对照例子 ':'正在试算例子 ')+(i+1)+' / '+items.length+'…');
        const result=await operation(compare?'studio.compare':'studio.trial',{prompt:instructions,sample:item.condition,
          ...(compare?{original}:{}),conversation_id:cid,model_id:modelId},undefined,ctrl.signal);
        if(ctrl.signal.aborted||c.selectedId.current!==cid)return;
        const latest=c.host.get<WorkspaceView>(c.host.sessionKey('workspaceView',cid)).creationPlan;
        if(!latest||practiceInstructions(latest)!==instructions||!latest.cases.some(row=>sameExample(row,item)))
          throw Error('要求或例子已经修改，请按最新内容重新试算。');
        if(compare){
          if(!original||!latest.versions?.some(v=>practiceInstructions(v)===original))throw Error('原版已变化，请重新选择。');
          const comparison:Comparison={...result,original,updated:instructions,sample:item.condition,
            choice:applicable(item)?.choice,note:applicable(item)?.note};
          c.changeWorkspace({creationPlan:{...latest,cases:latest.cases.map(row=>row.id===item.id?{...row,comparison}:row)}});
          continue;
        }
        c.changeWorkspace({creationPlan:{...latest,cases:latest.cases.map(row=>row.id===item.id?
          {...row,oldPractice:row.practice||row.oldPractice,practice:{instructions,output:result.after},
            previous:row.result||row.previous,result:undefined}:row)}});
      }
    }catch(e){setIssue(ctrl.signal.aborted?'已停止，保留已完成的结果。':(e as Error).message);}
    finally{running.current=null;setStep('');}
  }
  const [removed,setRemoved]=useState<Example>();
  const [lastSaved,setLastSaved]=useState('');
  const current=c.current!;
  const change=(patch:Partial<DesignPlan>)=>{
    setLastSaved('');
    if (c.selectedId.current===cid) c.changeWorkspace({creationPlan:{...plan,...patch}});
  };
  const addRule=(text='',state:Decision='pending')=>change({rules:[...rules,{id:crypto.randomUUID(),text,state}]});
  const addDirection=(text='')=>change({directions:[...directions,{id:crypto.randomUUID(),text,selected:true}]});
  const chooseDraft=(action:Parameters<typeof designRequest>[1])=>onDraft(designRequest(plan,action));
  const title=(text:string)=><div className="creation-line"><h2>{text}</h2></div>;
  const lastReply=[...c.messages].reverse().find(m=>m.role==='assistant'&&!m.live&&messageText(m.content).trim());
  const proposed=suggestions(messageText(lastReply?.content)).filter(item=>{
    if (tab==='options') return item.label==='方案'&&!directions.some(d=>d.text===item.text);
    if(item.label==='目标')return item.text!==goal;
    return item.label!=='方案'&&!rules.some(r=>r.text===item.text);
  });
  const proposal=proposed.length>0&&<div className="creation-proposals">
    <h3>从上次回答选用</h3>
    {proposed.map(({label,text},index)=><div className="creation-line" key={index}>
      <span>{label} · {text}</span>
      <button className="secondary" onClick={async()=>{
        if(label==='目标'){
          if(goal.trim()&&await c.confirm('修改目标？','新的目标将替换当前设计笔记里的目标，原要求和例子仍然保留。',['取消','修改目标'])!==1)return;
          change({goal:text});
        } else if(label==='方案')addDirection(text);
        else addRule(text,label==='已确定'?'confirmed':label==='已放下'?'dropped':'pending');
      }}>{label==='目标'?'采用目标':'加入'}</button>
    </div>)}
  </div>;
  function changeCase(item:Example, fields:Partial<Example>) {
    change({cases:cases.map(entry=>entry.id===item.id?{...entry,...fields,comparison:undefined,result:undefined,previous:undefined,practice:undefined,oldPractice:undefined}:entry)});
  }
  function mark(item:Example, ok:boolean) {
    const result:CheckResult={target,ok,method:'manual',detail:ok?'手动核对符合预期':'手动核对不符合预期'};
    change({cases:cases.map(entry=>entry.id===item.id?rememberResult(entry,result):entry)});
  }
  async function saveVersion(next:DesignPlan){
    if(c.selectedId.current!==cid)return;
    setLastSaved('');
    // A restored version is a full snapshot. Absent optional fields clear later choices.
    c.changeWorkspace({creationPlan:next});
    try {
      await c.saveView(cid);
      if(c.selectedId.current===cid)setLastSaved(tab==='versions'?'已恢复设计笔记，当前工作台未更改。':'已保存，可在「版本」中查看。');
    } catch(error) {
      if(c.selectedId.current===cid)c.error('笔记暂时未能保存，内容已保留。'+(error as Error).message);
    }
  }
  const canSave=Boolean(goal.trim()||rules.some(r=>r.text.trim())||directions.some(d=>d.text.trim())||cases.length||plan.study||plan.studyFile);
  if(tab==='idea')return <section className="creation-notebook" aria-label="目前的想法">
    <div className="creation-line"><h2>目前的想法</h2>
      <button className="secondary" onClick={()=>chooseDraft('outline')}>拟整理请求</button></div>
    {extra}
    {proposal}
    <label>想解决的问题<textarea rows={3} value={goal} onChange={e=>change({goal:e.target.value})}
      placeholder="最想简化什么工作？在什么情况下用？"/></label>
    <div className="creation-line"><h3>我的要求</h3>
      <button className="secondary" onClick={()=>addRule()}><Plus size={14}/>添加要求</button></div>
    {!rules.length&&<p>拿不准的事先留作待确认。放下的要求可以随时恢复。</p>}
    {rules.map((rule,index)=><div className="creation-choice" key={rule.id}>
      <textarea aria-label={'要求 '+(index+1)} rows={2} placeholder="写下一条要求或疑问" value={rule.text}
        onChange={e=>change({rules:rules.map(r=>r===rule?{...r,text:e.target.value}:r)})}/>
      <select aria-label={'要求 '+(index+1)+' 的状态'} value={rule.state} onChange={e=>
        change({rules:rules.map(r=>r===rule?{...r,state:e.target.value as Decision}:r)})}>
        {Object.entries(states).map(([key,name])=><option key={key} value={key}>{name}</option>)}
      </select>
      {!rule.text.trim()&&<button className="icon-button" aria-label="移除空要求" onClick={()=>change({rules:rules.filter(r=>r!==rule)})}><X size={14}/></button>}
    </div>)}
    <p>笔记随设计会话保留。拟好请求后，你可以在输入框里修改，再决定是否发送。</p>
    <div className="button-row">
      <button className="primary" disabled={!goal.trim()&&!rules.some(r=>r.text.trim()&&r.state!=='dropped')}
        onClick={()=>chooseDraft('design')}>按想法拟请求</button>
      <button className="secondary" disabled={!canSave} onClick={()=>void saveVersion({...plan,versions:[noteVersion(plan),...versions]})}>保存笔记版本</button>
    </div>
    {lastSaved&&<p role="status">{lastSaved}</p>}
  </section>;
  if(tab==='options')return <section className="creation-notebook" aria-label="探索方案">
    {title('换个方向')}
    {extra}
    <h3>其他方案</h3>
    <p>让 AI 根据使用场景提出几种做法。可以选其中一种，也可以把想留下的部分组合起来。</p>
    <div className="button-row">
      <button className="secondary" onClick={()=>chooseDraft('explore')}>请 AI 提方案</button>
      <button className="secondary" onClick={()=>chooseDraft('simplify')}>请 AI 做减法</button>
    </div>
    {proposal}
    <div className="creation-line"><h3>想试的做法</h3><button className="secondary" onClick={()=>addDirection()}><Plus size={14}/>添加做法</button></div>
    {directions.map((choice,index)=><div className="creation-choice" key={choice.id}>
      <input aria-label={'选用做法 '+(index+1)} type="checkbox" checked={choice.selected}
        onChange={e=>change({directions:directions.map(d=>d===choice?{...d,selected:e.target.checked}:d)})}/>
      <textarea rows={2} value={choice.text} placeholder="写下喜欢的部分" aria-label={'做法 '+(index+1)}
        onChange={e=>change({directions:directions.map(d=>d===choice?{...d,text:e.target.value}:d)})}/>
      {!choice.text.trim()&&<button className="icon-button" aria-label="移除空做法" onClick={()=>change({directions:directions.filter(d=>d!==choice)})}><X size={14}/></button>}
    </div>)}
    <div className="button-row"><button className="secondary" disabled={!directions.some(d=>d.selected&&d.text.trim())}
      onClick={()=>chooseDraft('combine')}>按所选做法拟请求</button><button className="secondary" onClick={()=>onTab('restart')}>都不要，重新开始</button></div>
  </section>;
  if(tab==='restart')return <section className="creation-notebook" aria-label="重新开始">
    {title('哪些想法值得留下？')}
    <div className="studio-row">
      <button className="secondary" onClick={()=>setKeep({goal:true,rules:true,cases:true})}>只换样子</button>
      <button className="secondary" onClick={()=>setKeep({goal:true,rules:false,cases:true})}>换个做法</button>
      <button className="secondary" onClick={()=>setKeep({goal:false,rules:false,cases:false})}>完全重来</button>
    </div>
    <p>开启独立的设计会话。旧对话、草稿和生成文件仍能打开，正在使用的工作台保持原样。</p>
    {([['goal','当前目标',goal.trim()?1:0],['rules','已确定的要求',rules.filter(r=>r.state==='confirmed'&&r.text.trim()).length],
      ['cases','验证用的例子',cases.length]] as const).map(([key,label,count])=>
      <label className="creation-choice" key={key}><input type="checkbox" disabled={!count}
        checked={Boolean(count&&keep[key])} onChange={e=>setKeep({...keep,[key]:e.target.checked})}/>{label} · {count}</label>)}
    <div className="button-row">
      <button className="primary" disabled={busy} onClick={()=>onRestart(keep)}>开始新方案</button>

      <button className="secondary" onClick={()=>onTab('design')}>取消</button>
    </div>
  </section>;
  if(tab==='versions')return <section className="creation-notebook" aria-label="版本与恢复">
    {title('版本与恢复')}
    {extra}
    {current.meta.creation_previous_id&&<button className="secondary" disabled={busy} onClick={()=>void c.switchConversation(current.meta.creation_previous_id)}>
      <RotateCcw size={15}/>找回上一份设计</button>}
    <h3>日常工作台</h3>
    {previousTheme?<button className="secondary" disabled={busy} onClick={onTheme}>恢复上次应用前的主题</button>:<p>尚未记录可恢复的主题。</p>}
    {c.registry.inventory.plugins.some(p=>p.previous)?c.registry.inventory.plugins.filter(p=>p.previous).map(p=>
      <div className="creation-line" key={p.id}><span>{p.name} · v{p.version}</span>
        <button className="secondary" disabled={busy} onClick={()=>onPreview(p.id)}>预览上一版</button></div>):<p>更新过的界面插件可以在这里预览上一版，确认后再应用。</p>}
    <h3>设计笔记</h3>
    {!versions.length&&<p>在「想法」里保存笔记版本后，可以找回当时的目标、要求和例子。</p>}
    {versions.map(({at,...version},index)=><details className="creation-version" key={at+'-'+(versions.length-index)}>
      <summary>{new Date(at).toLocaleString()} · {version.goal.slice(0,32)||'设计笔记'}</summary>
      <p>{version.goal}</p>
      {version.rules.map(rule=><p key={rule.id}>{states[rule.state]} · {rule.text}</p>)}
      {version.cases.map(item=><p key={item.id}>{item.condition} → {item.expected}</p>)}
      {version.directions?.map(item=><p key={item.id}>{item.selected?'选用':'未选'} · {item.text}</p>)}
      <button className="secondary" disabled={busy} onClick={async()=>{
        if(await c.confirm('恢复这一版笔记？','替换当前目标、要求、方案和验证例子。改动前的笔记会单独保留。不会更改界面或已有对话。',['取消','恢复笔记'])===1&&c.selectedId.current===cid){
          await saveVersion({...version,autoStudy:plan.autoStudy,ignored:plan.ignored,versions:canSave?[noteVersion(plan),...versions]:versions});
        }
      }}>恢复第 {versions.length-index} 版笔记</button>
    </details>)}
    {lastSaved&&<p role="status">{lastSaved}</p>}
  </section>;
  const tested=cases.filter(item=>item.result?.target===target);
  return <section className="creation-notebook" aria-label="验证例子">
    <div className="creation-line"><h2>验证例子</h2><button className="secondary" onClick={()=>
      change({cases:[...cases,{id:crypto.randomUUID(),condition:'',expected:''}]})}><Plus size={14}/>添加例子</button></div>
    {cases.length?<p role="status">当前版本 · {tested.filter(t=>t.result?.ok).length} 项符合预期，{tested.filter(t=>!t.result?.ok).length} 项不符合，{cases.length-tested.length} 项待检查</p>:
      <p>把最容易出错的情况记下来，换了版本就用同一批例子再试一次。</p>}
    {cases.length>0&&<><div className="studio-row">
      {step?<><span role="status">{step}</span><button className="secondary" onClick={()=>running.current?.abort()}>停止</button></>:
        <button className="secondary" disabled={!instructions||cases.some(item=>!item.condition.trim())||busy}
          onClick={()=>void practice(cases)}>用当前做法试算全部例子</button>}
    </div>
    <small>只把目标、已确定的要求、选中的做法和例子条件交给模型。预期留给你核对。试算不会运行实际工具。</small>
    <details className="studio-tip">
      <summary>对比两版业务规则{comparisons.length?' · 已对照 '+comparisons.length+' / '+cases.length:''}</summary>
      {original?<><p>适合判断哪些人入选或需要提醒。两版各试算一次，AI 给出理由，由你核对。使用「{c.settings?.models.find(m=>m.id===modelId)?.label||modelId}」。</p>
        <div className="studio-row"><select disabled={!!step} aria-label="对比原版" value={original} onChange={e=>setBaseline(e.target.value)}>
          {choices.map(v=><option key={v.name} value={v.text}>{v.name}</option>)}</select>
          <button className="secondary" disabled={!!step||!instructions||busy||cases.some(x=>!x.condition.trim())} onClick={()=>void practice(cases,true)}>对照全部例子</button>
        </div>
        <details><summary>查看两版规则</summary><p className="preserve-lines">原版 · {original}</p><p className="preserve-lines">新版 · {instructions}</p></details>
        {!!comparisons.length&&<p role="status">{['新增','移除','未变化','待确认'].map(k=>k+' '+comparisons.filter(v=>ruleImpact(v)===k).length).join(' · ')}</p>}
      </>:<p>先在「想法」保存笔记版本，再调整规则，就可以用同一批例子看新增和移除的结果。</p>}
    </details>
    {issue&&<p role="alert">{issue}</p>}</>}
    {cases.map((item,index)=>{
      const comparison=applicable(item);
      const decide=(fields:Partial<Comparison>)=>change({cases:cases.map(row=>row.id===item.id&&comparison?
        {...row,comparison:{...comparison,...fields}}:row)});
      const complete=Boolean(item.expected.trim()&&item.condition.trim());
      const currentResult=item.result?.target===target?item.result:undefined;
      const previous=currentResult?item.previous:item.result;
      return <section className="creation-case" key={item.id}>
        <div className="creation-line"><h3>例子 {index+1}</h3><button className="icon-button" title="移除例子" onClick={()=>{
          setRemoved(item);change({cases:cases.filter(x=>x.id!==item.id)});
        }}><X size={14}/></button></div>
        <label>遇到什么情况<textarea rows={2} value={item.condition} placeholder="例如，客户每季度订货，上个月刚买过"
          onChange={e=>changeCase(item,{condition:e.target.value})}/></label>
        <label>希望看到什么<input value={item.expected} placeholder="例如，不提醒跟进" onChange={e=>changeCase(item,{expected:e.target.value})}/></label>
        {comparison?<div className="studio-tip">
          <strong>规则对比 · {ruleImpact(comparison)}</strong>
          <p>原版 · {comparison.before.decision} · {comparison.before.reason}</p>
          <p>新版 · {comparison.after.decision} · {comparison.after.reason}</p>
          <label>我的判断（仅记录在例子里）<select disabled={!!step} value={comparison.choice||''}
            onChange={e=>decide({choice:e.target.value as Comparison['choice'],note:e.target.value==='例外'?comparison.note:undefined})}>
            <option value="">待核对</option><option>原版</option><option>新版</option><option>例外</option>
          </select></label>
          {comparison.choice==='例外'&&<input aria-label="例外说明" placeholder="为什么这次要单独处理" disabled={!!step} value={comparison.note||''} onChange={e=>decide({note:e.target.value})}/>}
        </div>:item.comparison&&<details><summary>上次对照 · 规则已变化</summary>
          <p>{item.comparison.before.reason} → {item.comparison.after.reason}</p><p>{item.comparison.choice} {item.comparison.note}</p></details>}
        {item.oldPractice&&<details><summary>上次试算</summary><p className="preserve-lines">{item.oldPractice.output}</p></details>}
        {item.practice&&<div className="studio-tip"><strong>{item.practice.instructions===instructions?'本次试算 · 请核对':'做法已变 · 需要重试'}</strong>
          <p className="preserve-lines">{item.practice.output}</p></div>}
        <div className="creation-results">
          {previous&&<span>上一版 · {previous.ok?'符合预期':'不符合预期'}</span>}
          <span role="status" className={currentResult&&!currentResult.ok?'creation-mismatch':''}>当前 · {currentResult?.detail||'待检查'}</span>
        </div>
        <div className="button-row"><span>手动核对</span>
          <button className="secondary" disabled={!complete} onClick={()=>mark(item,true)}><Check size={14}/>符合预期</button>
          <button className="secondary" disabled={!complete} onClick={()=>mark(item,false)}>不符合</button></div>
        <details><summary>在候选界面中试点按钮</summary>
          <p>仅在界面候选的首个预览区域点击一次，检查上面的预期文字是否新出现。其他条件需手动核对。</p>
          <label>按钮名称<input value={item.button||''} maxLength={100} placeholder="输入完整按钮名"
            onChange={e=>changeCase(item,{button:e.target.value})}/></label>
          {!previewHash?<p>请先在预览里试跑生成的界面候选。</p>:item.expected.trim().length>100&&<p>自动核对最多支持 100 个字符。</p>}
          <button className="secondary" disabled={busy||!complete||!previewHash||!item.button?.trim()||item.expected.trim().length>100}
            onClick={()=>onTry(item)}>{busy&&<LoaderCircle size={14} className="spin"/>}检查按钮</button>
        </details>
      </section>;
    })}
    {removed&&<button className="secondary" onClick={()=>{change({cases:[...cases,removed]});setRemoved(undefined);}}>撤销移除例子</button>}
    <div className="button-row"><button className="primary" disabled={!cases.length||cases.some(x=>!x.expected.trim()||!x.condition.trim())} onClick={()=>chooseDraft('check')}>拟一份验证请求</button>
      <button className="secondary" onClick={()=>onTab('design')}>去预览<ChevronRight size={14}/></button></div>
  </section>;
}

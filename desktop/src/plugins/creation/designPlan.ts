/** Design notes are isolated from normal conversation. Model actions are
 * initiated explicitly or enabled per design session. */
export type Decision = 'confirmed' | 'pending' | 'dropped';
export type Requirement = {id:string; text:string; state:Decision};
export type CheckResult = {target:string; method:'manual'|'click'; ok:boolean; detail:string};
export type Practice = {instructions:string;output:string};
type Verdict={decision:'选入'|'排除'|'待确认';reason:string};
export type Comparison={original:string;updated:string;sample:string;before:Verdict;after:Verdict;choice?:'原版'|'新版'|'例外';note?:string};
export type Example = {
  comparison?:Comparison;
  practice?:Practice; oldPractice?:Practice;
  id:string; condition:string; expected:string; button?:string;
  result?:CheckResult; previous?:CheckResult;
};
export type Direction = {id:string; text:string; selected:boolean};
type Brief = {
  goal:string; rules:Requirement[]; cases:Example[]; directions?:Direction[];
  study?:import('../../board').Study;
  studyFile?:string;
  studyChoice?:number[];
  studyFilter?:import('../../board').Filter;
};
export type DesignPlan = Brief & {
  versions?:Array<Brief & {at:number}>;
  outline?:Pick<import('../../board').Study,'goal'|'advice'|'rules'|'questions'>;
  autoStudy?:boolean;
  studyTurn?:string;
  ignored?:string[];
};
export const emptyPlan:DesignPlan = {goal:'',rules:[],cases:[]};

export function designRequest(plan:DesignPlan, action:'outline'|'explore'|'combine'|'design'|'simplify'|'check') {
  const lines = [({
    outline:'请先归纳我们已经讨论过的想法，不改文件。每条单独一行，以【目标】【已确定】【待确认】或【已放下】开头。推测放在待确认里。',
    explore:'先不要改文件。请按我的实际使用场景给出两到三个做法，说明各自方便在哪里、会放弃什么。每个做法用一行概括，以【方案】开头。',
    combine:'把下面选中的做法组合成一版可试用的预览。遇到互相矛盾的要求请先问我。',
    design:'请根据下面的想法做一版预览。只按已确认的要求设计，影响结果的疑问先问我。',
    simplify:'请从最常做的任务出发，检查有没有重复入口、多余步骤或冲突的要求。先保留原版，用【方案】开头的单行分别写出能简化的地方、会影响的操作和替代路径。不要删掉低频但重要的功能。',
    check:'请用以下例子检查当前设计，列出每一项的实际结果、预期和差异。无法验证的请明确指出。只在隔离预览中试用，不要联系真实用户、写入业务记录或应用设计。',
  })[action]];
  if (plan.goal.trim()) lines.push('目标：'+plan.goal.trim());
  for (const rule of plan.rules) {
    if (!rule.text.trim()) continue;
    if (rule.state==='dropped' && action!=='outline') continue;
    lines.push(({confirmed:'已确定',pending:'待确认',dropped:'已放下'})[rule.state]+'：'+rule.text.trim());
  }
  if (action==='simplify') {
    const selected=plan.studyChoice||[0];
    for(const [i,view] of plan.study?.options.entries()||[]){
      if(selected.includes(i))lines.push('当前视图：'+view.title+'，用处：'+view.why+'，代价：'+view.cost);
    }
    for(const example of plan.cases)if(example.condition.trim())lines.push('需要保留的检查：'+example.condition+'，期望：'+example.expected);
    lines.push('每个建议说明会影响哪一步、如何用例子验证、出错时怎样恢复。先给建议，不直接改文件。');
    for(const tip of plan.outline?.advice||[])if(!plan.ignored?.includes(tip))lines.push('请核对这条建议：'+tip);
  }
  if (action==='combine') {
    for (const choice of plan.directions||[]) if (choice.selected&&choice.text.trim()) lines.push('采用：'+choice.text.trim());
  }
  if (action==='check') {
    for (const item of plan.cases) if (item.condition.trim()&&item.expected.trim()) {
      lines.push('例子：'+item.condition.trim()+(item.button?.trim()?'，点击「'+item.button.trim()+'」':'')+'。期望：'+item.expected.trim());
      if (item.result && !item.result.ok) lines.push('上次检查：'+item.result.detail);
    }
  }
  return lines.join('\n');
}

/** Only offer explicitly labelled lines for review. Never accept a reply as a
 * decision, command, or verified result on the user's behalf. */
export function suggestions(text:string) {
  return text.split(/\r?\n/).flatMap(line=>{
    const match=line.match(/^[-*#\d.、\s]*【(目标|已确定|待确认|已放下|方案)】[*：: ]*(.+?)\s*$/);
    return match && match[2].trim() ? [{label:match[1],text:match[2].trim()}] : [];
  });
}

export function noteVersion({goal,rules,cases,directions,study,studyFile,studyChoice,studyFilter}:DesignPlan) {
  return {goal,rules,cases,directions,study,studyFile,studyChoice,studyFilter,at:Date.now()};
}

export function practiceInstructions({goal,rules,directions}:DesignPlan) {
  return [goal,...rules.filter(r=>r.state==='confirmed').map(r=>r.text),
    ...directions?.filter(d=>d.selected).map(d=>d.text)||[]].map(t=>t.trim()).filter(Boolean).join('\n');
}

export function ruleImpact(change:Comparison) {
  const a=change.before.decision,b=change.after.decision;
  if(a==='待确认'||b==='待确认')return '待确认';
  return a===b?'未变化':b==='选入'?'新增':'移除';
}

// Review the design only, leaving ordinary conversations untouched.
export function reviewDesign(plan:DesignPlan) {
  const tips:string[]=[];
  const previous=plan.versions?.[0];
  const selected=new Set(plan.directions?.filter(d=>d.selected).map(d=>d.text.trim()));
  const lost=previous?.directions?.find(d=>d.selected&&d.text.trim()&&!selected.has(d.text.trim()));
  if(lost&&plan.cases.some(e=>e.button?.trim())){
    tips.push('已取消「'+lost.text.slice(0,36)+'」。检查原有操作是否还有入口，必要时可在「版本」找回笔记。');
  }
  if(previous&&plan.cases.length&&practiceInstructions(previous)!==practiceInstructions(plan)){
    const affected=plan.cases.filter(e=>e.condition.trim()&&e.practice?.instructions!==practiceInstructions(plan)
      &&e.comparison?.updated!==practiceInstructions(plan));
    if(affected.length)tips.push('规则已调整，还有 '+affected.length+' 个例子待复查。先检查「'+affected[0].condition.slice(0,36)+'」。');
  }
  return tips;
}

// Workspace synchronization may rebuild every row while a check is running.
export function sameExample(row:Example, submitted:Example){
  return row.id===submitted.id&&row.condition===submitted.condition&&row.expected===submitted.expected&&
    (row.button||'')===(submitted.button||'')&&row.result?.target===submitted.result?.target&&
    row.result?.method===submitted.result?.method&&row.result?.ok===submitted.result?.ok&&
    row.practice?.instructions===submitted.practice?.instructions&&row.practice?.output===submitted.practice?.output;
}

export function rememberResult(item:Example, result:CheckResult):Example {
  const previous = item.result && item.result.target!==result.target ? item.result : item.previous;
  return {...item,previous,result};
}

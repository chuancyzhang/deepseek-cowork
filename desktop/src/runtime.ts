import type { Message, Run, RuntimeEvent } from './types';

// Tool errors are JSON values, including structured errors from external tools.
// Convert only for display; the original result stays available for inspection.
export function toolErrorText(error: unknown): string {
  if (error == null) return '';
  if (typeof error === 'string') return error;
  if (typeof error === 'object') {
    const message = (error as {message?: unknown}).message;
    if (typeof message === 'string' && message.trim()) return message;
    return JSON.stringify(error, null, 2);
  }
  return String(error);
}

export function messageText(content: any): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter(p => p?.type === 'text' || p?.type === 'output_text').map(p => p.text || '').join('\n');
  return '';
}
export function unwrapEvents(events: any[]): RuntimeEvent[] {
  return events.map(event => event.payload ? { ...event.payload, sequence: event.sequence, created_at: event.payload.created_at ?? event.created_at,
    persisted_position: event.persisted_position } : event).filter(event => typeof event.type === 'string');
}
function validMessageTime(createdAt?: number): createdAt is number {
  return typeof createdAt === 'number' && Number.isFinite(createdAt) && createdAt > 0 && createdAt <= 8.64e12;
}
function messageDate(createdAt?: number) {
  return validMessageTime(createdAt) ? new Date(createdAt * 1000) : null;
}
export function messageTime(createdAt?: number) {
  const date = messageDate(createdAt);
  if (!date) return null;
  return {iso: date.toISOString(), label: date.toLocaleString('zh-CN', {month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23'}),
    full: date.toLocaleString('zh-CN', {year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'})};
}
const conversationClock = new Intl.DateTimeFormat('zh-CN', {hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
const conversationDay = new Intl.DateTimeFormat('zh-CN', {month:'long', day:'numeric'});
const conversationFullTime = new Intl.DateTimeFormat('zh-CN', {
  year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
});
export function conversationTime(updatedAt: number, now = new Date()) {
  const date = messageDate(updatedAt);
  if (!date) return null;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const day = date.toDateString();
  const label = day === now.toDateString() ? conversationClock.format(date)
    : day === yesterday.toDateString() ? '昨天' : conversationDay.format(date);
  return {iso:date.toISOString(), label, full:conversationFullTime.format(date)};
}
type TimeInterval = {start: number; end?: number};
export type TurnTiming = {id: string; start?: number; end?: number; thinking: Record<string, TimeInterval[]>};
/** Measure recorded stream boundaries; missing history never starts a new clock. */
export class TurnTimings {
  private turns = new Map<string,TurnTiming>();
  private thinking = new Map<string,{source:string; interval:TimeInterval}>();
  private previous: RuntimeEvent[] = [];

  project(events: RuntimeEvent[]) {
    const prior = this.previous;
    if (prior.length > events.length || prior.length && (prior[0] !== events[0] || prior.at(-1) !== events[prior.length-1])) {
      this.turns.clear(); this.thinking.clear(); this.previous = [];
    }
    for (let index = this.previous.length; index < events.length; index++) {
      const event = events[index], id = event.run_id;
      if (!id || !validMessageTime(event.created_at)) continue;
      const time = event.created_at!, source = event.source_message_id || '';
      const kind = event.type === 'history_text' ? event.data.kind : event.type;
      const open = this.thinking.get(id);
      const close = open && (['content','content_snapshot','tool_call','tool_result','final'].includes(kind)
        || kind === 'thinking' && source !== open.source);
      const start = kind === 'thinking' && source && (!open || close);
      if (this.turns.has(id) && !close && !start && kind !== 'turn_started' && kind !== 'final') continue;
      const turn: TurnTiming = {...(this.turns.get(id) || {id, thinking:{}})};
      if (kind === 'turn_started') turn.start ??= time;
      if (kind === 'final') turn.end ??= time;
      if (close) {
        if (time >= open.interval.start) open.interval.end = time;
        this.thinking.delete(id);
      }
      if (start) {
        const interval = {start:time};
        turn.thinking = {...turn.thinking, [source]:[...(turn.thinking[source] || []), interval]};
        this.thinking.set(id,{source,interval});
      }
      this.turns.set(id,turn);
    }
    this.previous = events;
    return this.turns;
  }
}
export function turnTimings(events:RuntimeEvent[]) {return new TurnTimings().project(events);}
export function elapsedTime(start?: number, end?: number) {
  return typeof start === 'number' && typeof end === 'number' && Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : undefined;
}
export function thinkingTime(timing: TurnTiming | undefined, source: string, now?: number) {
  const intervals = timing?.thinking[source];
  if (!intervals?.length) return undefined;
  let total = 0;
  for (const interval of intervals) {
    const seconds = elapsedTime(interval.start, interval.end ?? now);
    if (seconds == null) return undefined;
    total += seconds;
  }
  return total;
}
export function formatDuration(seconds: number) {
  if (seconds < .1) return '<0.1 秒';
  return seconds < 60 ? `${seconds.toFixed(1)} 秒` : `${Math.floor(seconds / 60)} 分 ${Math.floor(seconds % 60)} 秒`;
}
const eventKeys = new WeakMap<RuntimeEvent[],Set<string>>();
export function mergeEvents(previous: RuntimeEvent[], incoming: RuntimeEvent[]): RuntimeEvent[] {
  const key = (e: RuntimeEvent) => `${e.run_id}:${e.sequence}`;
  const seen = eventKeys.get(previous) || new Set(previous.filter(e => e.sequence).map(key));
  const added=incoming.filter(e => { if (!e.sequence) return true; if (seen.has(key(e))) return false; seen.add(key(e)); return true; });
  if (!added.length) return previous;
  const result=[...previous,...added];
  // Transfer the index to the new array. A caller reusing the old branch rebuilds its own index.
  eventKeys.delete(previous);eventKeys.set(result,seen);
  return result;
}
/** A compact history span covers all live deltas through its recorded last sequence. */
export function mergeWindowEvents(snapshot: RuntimeEvent[], live: RuntimeEvent[]) {
  const through = new Map<string | undefined,number>();
  for (const event of snapshot) if (event.sequence) through.set(event.run_id,
    Math.max(through.get(event.run_id) || 0, event.data?.last_sequence || event.sequence));
  return mergeEvents(snapshot, live.filter(event => !event.sequence || event.sequence > (through.get(event.run_id) || 0)));
}

export function displayMessages(saved: Message[], events: RuntimeEvent[], activeRun?: string): Message[] {
  return new MessageProjection().project(saved,events,activeRun);
}
export type ProjectionIssue = {runId?: string; messageId: string; reason: 'missing_turn' | 'missing_source' | 'missing_order' | 'split_turn'};
type MessageFragment = {message: Message; position?: number; order: number; source?: string};
/** Reuse unaffected message objects and process only newly appended events. */
export class MessageProjection {
  private previous:RuntimeEvent[]=[];
  private fragments=new Map<string,MessageFragment>();
  project(saved:Message[],events:RuntimeEvent[],activeRun?:string,onIssue?:(issue:ProjectionIssue)=>void):Message[]{
  if(events.length<this.previous.length||this.previous.length&&(events[0]!==this.previous[0]||events[this.previous.length-1]!==this.previous.at(-1))){
    this.previous=[];this.fragments.clear();
  }
  const messages = saved.filter(m => !m.meta?.hidden && !m.meta?.ui_hidden && !m.meta?.context_hidden
    && !['system', 'developer'].includes(m.role) && !['skill_context', 'skill_context_update', 'skill_state_update', 'runtime_context'].includes(m.meta?.kind));
  const ids = new Set(saved.map(m => m.id));
  const toolKey = (run:string | undefined, call:string) => `tool:${run || ''}:${call}`;
  const toolIds = new Set(saved.filter(m => m.role === 'tool').map(m => toolKey(messageRun(m),m.tool_call_id!)));
  const live = this.fragments;
  for (const event of events.slice(this.previous.length)) {
    if (event.type==='history_text' && event.source_message_id) {
      const id=event.source_message_id;
      if(!live.has(id))live.set(id,{order:live.size,position:event.persisted_position ?? undefined,
        message:{id,role:'assistant',meta:{turn_id:event.run_id}}});
      continue;
    }
    if (!['content', 'content_snapshot', 'thinking', 'tool_call', 'tool_result'].includes(event.type)) continue;
    if (event.type === 'tool_result') {
      const data = event.data || {};
      if (!data.id) continue;
      const id = toolKey(event.run_id,data.id), prior = live.get(id);
      live.set(id, {order:prior?.order ?? live.size, position:event.persisted_position ?? prior?.position, source:event.source_message_id,
        message:{id, role: 'tool', tool_call_id: data.id, content: data.result || '', result_obj: data.result_obj,
          meta: {turn_id: event.run_id, tool_name: data.name}}});
      continue;
    }
    const id = event.source_message_id || `live-${event.run_id || ''}`;
    const prior = live.get(id);
    const message: Message = {...(prior?.message||{ id, role: 'assistant', content: '', reasoning_content: '', tool_calls: [], live:false, meta: { turn_id: event.run_id } })};
    if (!validMessageTime(message.created_at) && validMessageTime(event.created_at)) message.created_at = event.created_at;
    if (event.type === 'content') message.content += event.delta || '';
    if (event.type === 'content_snapshot') message.content = event.content || '';
    if (event.type === 'thinking') message.reasoning_content += event.delta || '';
    if (event.type === 'tool_call' && event.data) message.tool_calls=[...(message.tool_calls||[]),event.data];
    live.set(id,{message,order:prior?.order ?? live.size,position:event.persisted_position ?? prior?.position});
  }
  this.previous=events;
  // Reconcile the whole cache, not just new deltas. Saved sources outside the
  // page belong to pagination, even when their user anchor is no longer loaded.
  const visible=[...live.values()].filter(({message,position})=>position == null && !ids.has(message.id) &&
    !(message.role==='tool' && (toolIds.has(toolKey(messageRun(message),message.tool_call_id!)) || toolIds.has(toolKey(undefined,message.tool_call_id!)))));
  const streaming = visible.filter(({message}) => activeRun && messageRun(message)===activeRun && message.role === 'assistant');
  const last=streaming.at(-1)?.message.id;
  for(const fragment of visible){const active=fragment.message.id===last;if(Boolean(fragment.message.live)!==active)fragment.message={...fragment.message,live:active};}
  const orders = new Map([...live].map(([id,fragment])=>[id,fragment.order]));
  // A tool result also proves that its calling assistant precedes it, even
  // when that assistant's content events are absent from a legacy journal.
  for(const fragment of live.values())if(fragment.source && !orders.has(fragment.source))orders.set(fragment.source,fragment.order-.5);
  const sourceOrder = (message:Message) => orders.get(message.role === 'tool' ? toolKey(messageRun(message),message.tool_call_id!) : message.meta?.ui_source_message_id || message.id);
  const onlyTurn = new Set([...live.values()].map(({message})=>messageRun(message))).size === 1;
  // Restore unsaved output within its own turn, using source order even when
  // the page begins halfway through that turn. Never guess a global tail slot.
  const result = [...messages];
  for (const {message,order} of visible) {
    const run = messageRun(message);
    const report = (reason:ProjectionIssue['reason']) => onIssue?.({runId:run,messageId:message.id,reason});
    if (message.id === `live-${run || ''}` && (saved.some(m=>m.role==='assistant' && messageRun(m)===run) ||
        [...live.values()].some(({message:m})=>m.role==='assistant' && messageRun(m)===run && m.id!==message.id))) {
      report('missing_source'); continue;
    }
    const start = result.findIndex(m => messageRun(m) === run);
    if (start < 0) {
      // A single event-only turn is unambiguous (e.g. before its first snapshot).
      if (!result.length && onlyTurn) result.push(message);
      else report('missing_turn');
      continue;
    }
    const end = result.findLastIndex(m => messageRun(m) === run);
    if (result.slice(start,end+1).some(m=>messageRun(m) && messageRun(m)!==run)) {
      report('split_turn'); continue;
    }
    if (result.slice(start,end+1).some(m=>m.role!=='user' && sourceOrder(m)==null)) {
      report('missing_order'); continue;
    }
    const following = result.findIndex((m,i)=>i>=start && i<=end && m.role!=='user' && sourceOrder(m)!>order);
    const next = following < 0 ? end + 1 : following;
    result.splice(next, 0, message);
  }
  return interleaveGuidance(result, events).filter(m => messageText(m.content) || m.reasoning_content || m.tool_calls?.length || m.role === 'tool' || m.meta?.desktop_attachments?.length || m.meta?.user_added_files?.length);
  }
}
export const isActive = (status?: string) => ['queued', 'running', 'stopping'].includes(status || '');

const messageRun = (message: Message) => message.meta?.turn_id || message.meta?.ui_turn_id;
const guidanceTime = (message: Message) => message.meta?.ui_submitted_at || message.created_at;
const isGuidance = (message: Message) => message.role === 'user' && (message.meta?.same_turn_guidance || message.meta?.kind === 'user_guidance');

type StreamPiece = {part:number; time:number; content:string; thinking:string; calls:any[]};

/** A single source can span several model requests. Text after a tool belongs to a new stage. */
function streamPieces(stream: RuntimeEvent[], guidance: Message[]) {
  const pieces: StreamPiece[] = [];
  let text = '', thoughts = '', valid = true, part = 0;
  let bodyTime: number | undefined;
  for (const event of stream) {
    const time = event.created_at!;
    let content = '', thinking = '';
    if (event.type === 'content_snapshot') {
      const snapshot = event.content || '';
      if (!snapshot.startsWith(text)) {
        // A replacement invalidates earlier cuts and the time of the discarded draft.
        valid = false; bodyTime = undefined; text = '';
      }
      content = snapshot.slice(text.length);
    } else if (event.type === 'content') content = event.delta || '';
    else if (event.type === 'thinking') thinking = event.delta || '';
    const call = event.type === 'tool_call' && event.data;
    if (!content && !thinking && !call) continue;
    if (content) bodyTime ??= time;
    text += content;
    thoughts += thinking;
    if (!valid) continue;
    while (part < guidance.length && guidanceTime(guidance[part]) <= time) part++;
    let piece = pieces.at(-1);
    // A clock reversal must not reorder chunks of the same saved answer.
    if (piece && time < piece.time) {valid = false; continue;}
    if (!piece || piece.part !== part || (piece.calls.length && !call)) {
      piece = {part, time, content:'', thinking:'', calls:[]};
      pieces.push(piece);
    }
    piece.content += content;
    piece.thinking += thinking;
    if (call) piece.calls.push(call);
  }
  return {pieces, text, thoughts, valid, bodyTime};
}

/** Presentation only: receipt time divides streamed stages; provider history stays intact. */
export function interleaveGuidance(messages: Message[], events: RuntimeEvent[]): Message[] {
  const runs = new Set(messages.filter(isGuidance).map(messageRun).filter(Boolean));
  if (!runs.size) return messages;
  const failed = new Set(events.filter(e => e.type === 'observability' && e.data?.type === 'guidance_delivery' && e.data.accepted === false)
    .map(e => e.run_id + '/' + e.data.message_id));
  const result = messages.map(m => isGuidance(m) && failed.has(messageRun(m) + '/' + m.id)
    ? {...m, meta: {...m.meta, guidance_unconfirmed: true}} : m);
  for (const run of runs) {
    const entries = result.filter(message => messageRun(message) === run);
    const guidance = entries.filter(message => isGuidance(message) && validMessageTime(guidanceTime(message)))
      .sort((a, b) => guidanceTime(a) - guidanceTime(b));
    // Qt histories already contain explicit display anchors around guidance.
    if (!guidance.length || entries.some(message => message.meta?.ui_visible_fragment)) continue;
    const sourceEvents = new Map<string, RuntimeEvent[]>(), toolTimes = new Map<string, number>();
    for (const event of events) {
      if (event.run_id !== run || !validMessageTime(event.created_at)) continue;
      if (event.type === 'tool_result' && event.data?.id) toolTimes.set(event.data.id, event.created_at!);
      if (event.source_message_id && ['content', 'content_snapshot', 'thinking', 'tool_call'].includes(event.type)) {
        const list = sourceEvents.get(event.source_message_id) || [];
        list.push(event); sourceEvents.set(event.source_message_id, list);
      }
    }
    const ordered: {message: Message; time: number; order: number}[] = [];
    for (const [order, message] of entries.entries()) {
      if (isGuidance(message)) {ordered.push({message, time:guidanceTime(message), order}); continue;}
      if (message.role === 'user') {ordered.push({message, time:-Infinity, order}); continue;}
      const stream = sourceEvents.get(message.meta?.ui_source_message_id || message.id) || [];
      const first = stream[0]?.created_at ?? toolTimes.get(message.tool_call_id || '') ?? message.created_at;
      if (!stream.length || message.role !== 'assistant') {
        ordered.push({message, time:first ?? Infinity, order}); continue;
      }
      const {pieces, text, thoughts, valid, bodyTime} = streamPieces(stream, guidance);
      const savedText = messageText(message.content);
      // DSH keeps reasoning in the journal only. Never replace conflicting saved content.
      if (!valid || !pieces.length || text !== savedText || (message.reasoning_content && thoughts !== message.reasoning_content) ||
          message.tool_calls?.some(call => !pieces.some(piece => piece.calls.some(item => item.id === call.id)))) {
        // An unsplit answer is anchored by its verified body, never by an earlier thought or call.
        const time = savedText ? (text === savedText ? bodyTime : message.created_at) : first;
        ordered.push({message, time:time ?? Infinity, order}); continue;
      }
      const last = pieces.at(-1);
      for (const [index, piece] of pieces.entries()) {
        const part = piece.part;
        const beforeGuidance = part < guidance.length;
        const id = beforeGuidance ? `${message.id}:before:${guidance[part].id}` : message.id;
        ordered.push({time:piece.time, order, message:{...message,
          id:pieces[index+1]?.part === part ? `${id}:stage:${index}` : id,
          created_at:pieces.length > 1 ? piece.time : message.created_at,
          content:piece.content, reasoning_content:piece.thinking,
          turn_files:piece === last ? message.turn_files : undefined,
          file_history_error:piece === last ? message.file_history_error : undefined,
          tool_calls:piece.calls.map(call => message.tool_calls?.find(item => item.id === call.id) || call),
          live:message.live && piece === last && !beforeGuidance,
          meta:{...message.meta, ui_source_message_id:message.meta?.ui_source_message_id || message.id,
            ...(pieces.length > 1 ? {ui_split_reasoning:true} : {}),
            ...(beforeGuidance || piece !== last ? {ui_reply_kind:'stage'} : {}),
            ...(piece !== last ? {desktop_attachments:[], user_added_files:[]} : {})}}});
      }
    }
    const sorted = ordered.sort((a, b) => a.time - b.time || a.order - b.order).map(item => item.message);
    const positions = result.flatMap((message, index) => messageRun(message) === run ? [index] : []);
    // Never move a fragment across another conversation turn.
    if (positions.at(-1)! - positions[0] + 1 !== positions.length) continue;
    result.splice(positions[0], positions.length, ...sorted);
  }
  return result;
}

export type QuestionRecord = {request:any; outcome?:any; runId?:string; sourceId?:string; callId?:string};
export function interactionRecords(events: RuntimeEvent[], messages: Message[] = []): QuestionRecord[] {
  const records = new Map<string, QuestionRecord>(), outcomes = new Map<string, any>();
  for (const event of events) {
    if (event.type === 'interaction_request' && event.data?.request_id && !records.has(event.data.request_id))
      records.set(event.data.request_id, {request:event.data, runId:event.run_id,
        sourceId:event.source_message_id, callId:event.data.metadata?.tool_call_id});
    if (event.type === 'interaction_finished' && event.data?.request_id) outcomes.set(event.data.request_id, event.data);
  }
  const responses = new Map<string, any>();
  for (const value of [...events.filter(event => event.type === 'tool_result').map(event => event.data?.result_obj), ...messages.map(message => message.result_obj)]) {
    const response = value?.interaction_response;
    if (response?.request_id) responses.set(response.request_id, response);
  }
  return [...records].map(([id, record]) => {
    const outcome = outcomes.get(id), response = outcome?.response || responses.get(id);
    return {...record, outcome: outcome || response ? {...outcome, status:outcome?.status || response?.status,
      answered:outcome?.answered ?? response?.status === 'completed', response} : undefined};
  });
}

/** A UI consumer keeps the same slice until one of its own event types changes. */
export class EventSelection {
  private previous:RuntimeEvent[]=[];
  private selected:RuntimeEvent[]=[];
  private accepts:(event:RuntimeEvent)=>boolean;
  constructor(accepts:(event:RuntimeEvent)=>boolean) {this.accepts=accepts;}
  read(events:RuntimeEvent[]) {
    const prior=this.previous;
    if (prior.length>events.length || prior.length && (prior[0]!==events[0] || prior.at(-1)!==events[prior.length-1])) {
      this.previous=[];this.selected=[];
    }
    const added=events.slice(this.previous.length).filter(this.accepts);
    if(added.length)this.selected=[...this.selected,...added];
    this.previous=events;
    return this.selected;
  }
}

export type MessageGroup = {id: string; messages: Message[]; assistant: boolean; questions?: QuestionRecord[]};
/** Preserve guidance boundaries. A tool result updates the row that started the call. */
export function messageGroups(messages: Message[], questions: QuestionRecord[] = []): MessageGroup[] {
  const groups: MessageGroup[] = [];
  const calls = new Map<string, MessageGroup>();
  for (const message of messages) {
    const assistant = ['assistant', 'tool'].includes(message.role), previous = groups.at(-1);
    const turn = messageRun(message), priorTurn = previous && messageRun(previous.messages[0]);
    if (!turn || turn !== priorTurn || (!assistant && !isGuidance(message))) calls.clear();
    const owner = message.role === 'tool' && message.tool_call_id && calls.get(message.tool_call_id);
    if (owner) owner.messages.push(message);
    else if (assistant && previous?.assistant && (!turn || !priorTurn || turn === priorTurn)) previous.messages.push(message);
    else groups.push({id: message.id, assistant, messages: [message]});
    if (turn && message.role === 'assistant') {
      for (const call of message.tool_calls || []) if (call.id) calls.set(call.id, groups.at(-1)!);
    }
  }
  for (const question of questions) {
    const candidates = groups.filter(group => group.assistant && group.messages.some(message => messageRun(message) === question.runId));
    let group = candidates.find(group => group.messages.some(message =>
      question.callId && (message.tool_call_id === question.callId || message.tool_calls?.some(call => call.id === question.callId))));
    group ||= [...candidates].reverse().find(group => group.messages.some(message =>
      question.sourceId && (message.id === question.sourceId || message.meta?.ui_source_message_id === question.sourceId)));
    group ||= candidates.at(-1);
    if (!group) {
      group = {id:'interaction:' + question.request.request_id, assistant:true, messages:[{
        id:'interaction:' + question.request.request_id, role:'assistant', content:'', meta:{turn_id:question.runId}}]};
      const index = groups.map(item => item.messages.some(message => messageRun(message) === question.runId)).lastIndexOf(true);
      groups.splice(index < 0 ? groups.length : index + 1, 0, group);
    }
    (group.questions ||= []).push(question);
  }
  return groups;
}

export type HistorySource = {conversation_id:string; message_id:string; title:string; created_at?:number; digest:string};
export type HistoryBack = {to:string; from:string; message:string; target?:string; side?:HistorySource};

/** Only completed reads supply links. Search hits and model-written URLs do not. */
export function historySources(messages: Message[]) {
  const sources = new Map<string, HistorySource>();
  const calls = new Map<string,string>();
  function collect(name:string, result:any) {
    const source = result?.history_source;
    if (name === 'history_read' && !result?.error && source?.conversation_id && source.message_id &&
        source.message_id === result.message_id && source.title && source.digest) {
      // Several reads may cover the same exchange. Link each chat once,
      // preferring the most recent original message even for out-of-order calls.
      const previous=sources.get(source.conversation_id);
      if (!previous || (source.created_at || 0) >= (previous.created_at || 0))
        sources.set(source.conversation_id,source);
    }
  }
  for (const message of messages) {
    for (const tool of message.tool_calls || []) calls.set(tool.id,tool.function?.name || tool.name);
    if (message.role !== 'tool' || !message.tool_call_id || message.meta?.failed) continue;
    const name = calls.get(message.tool_call_id) || message.meta?.tool_name;
    const result = message.result_obj;
    if (name === 'parallel_tools' && Array.isArray(result?.results)) {
      for (const row of result.results) if (row?.status === 'ok') collect(row.name,row.result);
    } else collect(name,result);
  }
  return [...sources.values()];
}

export function replyParts(messages: Message[]) {
  const last = [...messages].reverse().find(message => message.role === 'assistant' &&
    (messageText(message.content) || message.meta?.desktop_attachments?.length || message.meta?.user_added_files?.length));
  // A stage that calls a tool remains in the process. Final text is always outside its disclosure.
  const answer = last && !last.tool_calls?.length && last.meta?.ui_reply_kind !== 'stage' ? last : undefined;
  const results = new Map(messages.filter(message => message.role === 'tool').map(message => [message.tool_call_id, message]));
  return {answer, results, hasProcess: messages.some(message => message.role === 'tool' || message.reasoning_content || message.tool_calls?.length || message !== answer && messageText(message.content))};
}

export function isUserStopped(run?: Pick<Run, 'status' | 'error'> | null) {
  return run?.status === 'stopped' || run?.status === 'interrupted' && /^(?:run )?interrupted by user\.?$/i.test(run.error.trim());
}

export function contextRecoveryForRun(events: RuntimeEvent[], runId: string) {
  const final = events.findLast(event => event.run_id === runId && event.type === 'final');
  const recovery = final?.result?.context_recovery;
  if (recovery === 'increase_target' || recovery === 'continue' || recovery === 'new_chat') return recovery;
}

export function runErrorSummary(error: string) {
  if (/is a (video|image) model|use \/v1\/(videos|images)/i.test(error)) return '当前选择的是多媒体专用模型，请在输入区切换对话模型；生成模型在多媒体配置中选择。';
  if (/Image generation is not enabled/i.test(error)) return '模型服务未开放请求所需的图片生成能力。请核对该服务的模型能力配置，或选择其他已配置模型后继续。';
  if (/\b(401|403)\b|permission_error|authentication/i.test(error)) return '模型服务拒绝了请求。请核对 API Key、模型权限和服务配置后再试。';
  if (/\b429\b|rate.limit/i.test(error)) return '模型服务暂时限流。请稍后继续，或在输入区选择其他已配置模型。';
  if (/timeout|timed.out|connection|network/i.test(error)) return '与模型服务的连接未能完成。请检查网络和接口地址后继续。';
  return '任务未能完成。已发送的消息和已保存输出仍保留，可以补充要求后继续；具体原因见详情。';
}

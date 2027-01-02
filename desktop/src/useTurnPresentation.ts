import { useMemo } from 'react';
import { EventSelection, isActive, isUserStopped, TurnTimings, type MessageGroup } from './runtime';
import {activeBrowserTasks} from './browserActivity';
import type { Run, RuntimeEvent } from './types';

/** Identify the one reply that owns the live indicator and the last duration of each turn. */
export function useTurnPresentation(
  cid: string, groups: MessageGroup[], events: RuntimeEvent[], run?: Run | null, pendingRequestId?: string,
) {
  const clock = useMemo(() => new TurnTimings(), [cid]);
  const timings = clock.project(events);
  const lastGroupForTurn = useMemo(() => {
    const last = new Map<string | undefined, string>();
    for (const group of groups) {
      if (!group.assistant) continue;
      const meta = group.messages[0].meta;
      last.set(meta?.turn_id || meta?.ui_turn_id, group.id);
    }
    return last;
  }, [groups]);

  const active = isActive(run?.status);
  const childSelection=useMemo(()=>new EventSelection(e=>e.type==='agent_state'&&
    (e.data?.event_type==='tool_call'||e.data?.event_type==='tool_result'||e.data?.runtime_status!=='running')),[cid]);
  const childEvents=childSelection.read(events);
  const browserTasks=useMemo(()=>activeBrowserTasks(childEvents,active?run?.id:undefined),[childEvents,active,run?.id]);
  const ownsRun = (group: MessageGroup) => !!run && group.assistant &&
    group.messages.some(message => (message.meta?.turn_id || message.meta?.ui_turn_id) === run.id);
  const pendingGroup = active && pendingRequestId ? groups.find(group => group.questions?.some(question =>
    !question.outcome && question.runId === run?.id && question.request.request_id === pendingRequestId)) : undefined;
  const latest = groups.at(-1);
  const latestActive = active && latest && ownsRun(latest) ? latest.id : undefined;
  const activeGroup = pendingGroup?.id ?? latestActive;
  const userStopped = !active && isUserStopped(run);
  const stoppedGroup = userStopped ? groups.findLast(ownsRun)?.id : undefined;
  const runLabel = run?.status === 'stopping' ? '正在停止，保留已完成内容…' : pendingRequestId ? '等待你的回答' : '正在处理';

  function forGroup(group: MessageGroup) {
    const meta = group.messages[0].meta;
    const turn = meta?.turn_id || meta?.ui_turn_id;
    return {
      active, timing: timings.get(turn), statusLabel: runLabel,
      browserTasks: browserTasks.size && ownsRun(group) ? browserTasks : undefined,
      activeRun: group.id === activeGroup ? run?.id : undefined,
      interactionRun: active ? run?.id : undefined,
      stopped: group.id === stoppedGroup, showDuration: lastGroupForTurn.get(turn) === group.id,
    };
  }
  return {activeGroup, stoppedGroup, userStopped, runLabel, forGroup};
}

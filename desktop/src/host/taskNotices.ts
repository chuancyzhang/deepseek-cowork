import type {HostEvent} from '../types';

export type TaskTarget = {
  conversationId: string;
  runId: string;
  kind: 'completed' | 'failed' | 'approval' | 'question';
  requestId?: string;
};

export function resolveTaskNotice(conversationId: string, runId: string, requestId?: string) {
  void window.cowork.call('task.notification_resolved', {conversationId, runId, requestId})
    .catch(reason => console.warn('task_notification_resolve_failed', runId, reason.message));
}

/** Only live envelopes enter this path. Opening a history page never delivers a notice. */
export function noticeForEvent(event: HostEvent): TaskTarget | (Omit<TaskTarget,'kind'> & {kind:'started'}) | undefined {
  const conversationId = event.conversation_id, runId = event.run_id || event.run?.id;
  if (!conversationId || !runId) return;
  const target = {conversationId, runId};
  if (event.event === 'run_error') return {...target, kind:'failed'};
  if (event.event !== 'runtime') return;
  const payload = event.data;
  if (payload?.type === 'turn_started') return {...target, kind:'started'};
  if (payload?.type === 'interaction_request' && payload.data?.request_id) {
    return {...target, kind:payload.data.kind === 'approval' ? 'approval' : 'question', requestId:payload.data.request_id};
  }
  const status = event.run?.status;
  if (status === 'completed' && event.schedule_only) return;
  if (payload?.type === 'final' && (status === 'completed' || status === 'failed')) return {...target, kind:status};
}

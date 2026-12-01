const bodies = {
  completed: '任务已完成',
  failed: '这次任务未完成',
  approval: '需要你确认后继续',
  question: '需要你回答后继续',
};

// One owner for focus decisions, unread completions and live Windows click handlers.
class TaskNotifications {
  constructor({windowState, create, open, changed, reportFailure}) {
    Object.assign(this, {windowState, create, open, changed, reportFailure});
    this.visibleChat = '';
    this.unread = new Map();
    this.delivered = new Set();
    this.notifications = new Map();
  }
  snapshot() { return Object.fromEntries(this.unread); }
  view(chat) {
    if (this.visibleChat !== chat) console.debug('task_notification_view', chat);
    this.visibleChat = chat;
    this.readVisible();
  }
  readVisible() {
    const chat = this.visibleChat;
    const run = this.unread.get(chat);
    if (!chat || this.windowState() !== 'foreground') return;
    if (run) {
      this.unread.delete(chat);
      console.debug('task_completion_read', chat, run);
      this.changed(this.snapshot());
    }
    for (const [key, entry] of this.notifications) {
      if (entry.conversationId === chat && entry.kind === 'completed') this.dismiss(key);
    }
  }
  dismiss(key) {
    const entry = this.notifications.get(key);
    if (!entry) return;
    this.notifications.delete(key);
    entry.notification.close();
  }
  resolved({conversationId, runId, requestId}) {
    const key = requestId ? runId + ':' + requestId : runId;
    const entry = this.notifications.get(key);
    if (!entry || entry.conversationId !== conversationId) return;
    if (requestId || (entry.kind === 'failed' && this.windowState() === 'foreground')) this.dismiss(key);
  }
  receive(task) {
    const {conversationId, runId, requestId, kind, title} = task;
    if (kind === 'started') {
      if (this.unread.has(conversationId) && this.unread.get(conversationId) !== runId) {
        this.unread.delete(conversationId);
        this.changed(this.snapshot());
      }
      return;
    }
    const key = requestId ? runId + ':' + requestId : runId;
    if (this.delivered.has(key)) return;
    const state = this.windowState();
    if (state === 'unavailable') return;
    this.delivered.add(key);
    const background = state === 'background';
    console.debug('task_notification_route', conversationId, runId, kind, background ? 'background' : 'foreground');
    if (kind === 'completed' && (background || conversationId !== this.visibleChat)) {
      this.unread.set(conversationId, runId);
      this.changed(this.snapshot());
    }
    if (!background) return;
    try {
      const notification = this.create({title, body:bodies[kind]});
      if (!notification) return;
      const forget = () => this.notifications.delete(key);
      notification.once('click', () => { forget(); this.open(task); });
      notification.on('close', details => {
        if (details?.reason !== 'timedOut') forget();
      });
      notification.once('failed', (_event, reason) => {
        forget();
        this.reportFailure('delivery', {conversationId, runId, reason});
      });
      if (this.notifications.size >= 30) {
        this.dismiss(this.notifications.keys().next().value);
      }
      this.notifications.set(key, {notification, conversationId, kind});
      notification.show();
    } catch (failure) {
      this.notifications.delete(key);
      this.reportFailure('show', {conversationId, runId, reason:failure.message});
    }
  }
}
module.exports = {TaskNotifications};

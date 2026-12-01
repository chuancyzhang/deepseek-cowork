const bodies = {
  completed: '任务已完成',
  failed: '这次任务未完成',
  approval: '需要你确认后继续',
  question: '需要你回答后继续',
};

// One owner for focus decisions, unread completions and live Windows click handlers.
class TaskNotifications {
  constructor({background, create, open, changed}) {
    Object.assign(this, {background, create, open, changed});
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
    if (!run || this.background()) return;
    this.unread.delete(chat);
    console.debug('task_completion_read', chat, run);
    this.changed(this.snapshot());
    this.notifications.get(run)?.close();
    this.notifications.delete(run);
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
    this.delivered.add(key);
    const background = this.background();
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
        if (details.reason !== 'timedOut') forget();
      });
      notification.once('failed', (_event, reason) => {
        forget();
        console.warn('task_notification_failed', conversationId, runId, reason);
      });
      if (this.notifications.size >= 30) {
        const [oldest, previous] = this.notifications.entries().next().value;
        this.notifications.delete(oldest);
        previous.close();
      }
      this.notifications.set(key, notification);
      notification.show();
    } catch (failure) {
      this.notifications.delete(key);
      console.warn('task_notification_failed', conversationId, runId, failure.message);
    }
  }
}
module.exports = {TaskNotifications};

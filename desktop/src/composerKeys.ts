import type {KeyboardEvent} from 'react';

export function handleComposerEnter(event: KeyboardEvent<HTMLTextAreaElement>, send?: () => void) {
  if (event.key !== 'Enter' || event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  event.preventDefault();
  // In particular, the previous Shift+Enter shortcut must never submit a draft.
  if (event.shiftKey || event.altKey || event.metaKey) return;
  if (event.ctrlKey) {
    // Chromium replaces the selection, fires input and keeps the edit undoable.
    event.currentTarget.ownerDocument.execCommand('insertText', false, '\n');
    return;
  }
  send?.();
}

/**
 * surface server conflicts (409/412) from the offline queue.
 * Strategy: last-write-wins is already what a successful retry does;
 * when the server rejects, we notify the user to review or discard.
 */








// PERF-BUNDLE-CHAT-01: التصنيف انتقل إلى lib/conflictClassifier.ts (يُعاد تصديره للتوافق).
export * from './conflictClassifier';

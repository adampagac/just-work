import * as vscode from 'vscode';

const TIPS = `<h2>Using the worklog well</h2>
<ul>
  <li><b>Just work.</b> Claude sessions and editing are tracked on their own; only the one in focus counts.</li>
  <li><b>Name your sessions</b> (<code>/rename</code>) so you recognise them. The task is still decided by what you type, so say in your prompts what you work on.</li>
  <li><b>▶ Start timer</b> (top card) when you work away from VS Code (reading, calls). It starts at once; set the task later with ✎ on the running entry in <i>Time entries today</i>, or leave it to Close day. A timer with a task wins over sessions.</li>
  <li><b>⌃⌥W</b> (Ctrl+Alt+W) starts or switches the timer from the keyboard: start now and choose later, or pick a recent task — the ones you start most often come first. Each task shows its epic's colour everywhere (grey without an epic); hover the strip to see the epic.</li>
  <li><b>Tasks</b> are not listed here. An agent session whose first prompt starts with a task's URL counts to that task by itself.</li>
  <li><b>Meetings</b> count by themselves; where other work overlaps, the split shares those minutes. <i>▶ Start</i> tracks one live (also an overrun; within an hour after its end it continues from the end, for a missed "Still in the meeting"), <i>Log full</i> books its whole calendar time to it — use it when you forgot to start. Press <i>Not attending</i> if you skipped one. <i>+ Prep</i> on a meeting is only for preparation done away from VS Code — prep in a session is already counted. <i>Enter time</i> adds time you did not track at all.</li>
  <li><b>Calls</b> (macOS): a running Teams or browser call is noticed within a minute. It keeps its calendar meeting counting past the end; a call without a meeting is offered for tracking and stops with the call.</li>
  <li><b>Today</b> lists everything in time order. The number on the Just work icon counts what needs you.</li>
  <li><b>Fix time like in Harvest:</b> ✎ on a session, a timer entry or a Close day entry → type a shorter duration to cut time; add a note when the task is not obvious.</li>
  <li><b>Close the day every evening:</b> review, cross out, ✎ to change task, summary or duration (task changes teach the split), then <i>Push h:mm to Everhour</i> — or <i>Close without pushing</i> to end the day without sending anything. The review is saved until you push. Hours go to Everhour, one short comment to each specific GitLab issue — each task in the review says 💬 or why not. A push is final and seals that part of the day; worked again later or forgot something? Close day again — it reviews only what came after (use Enter time for forgotten hours). Changes to pushed time only in Everhour. Data older than 30 days is deleted.</li>
</ul>`;

let panel: vscode.WebviewPanel | undefined;

/** The tips as their own document tab, like the timeline. */
export function openHelp() {
  if (panel) return panel.reveal();
  panel = vscode.window.createWebviewPanel('worklog.help', 'Just work help', vscode.ViewColumn.Active, {});
  panel.onDidDispose(() => (panel = undefined));
  panel.webview.html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<style>body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:12px 20px;max-width:720px;line-height:1.5}li{margin:8px 0}code{font-family:var(--vscode-editor-font-family)}</style>
</head><body>${TIPS}</body></html>`;
}

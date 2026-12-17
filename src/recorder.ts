import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { activeViewName, workspaceFolder, workspaceName } from './focus/tracker';
import { editorContext } from './focus/editorContext';
import { appendJsonl, dayDir } from './store';
import { localDate } from './time';
import { Heartbeat } from './types';

/**
 * Each window writes its own heartbeat file, so several windows never contend for one file.
 * Only one window is focused at a time; the day close merges the files by minute.
 * `last-active` (shared by all windows) lets a window that regains focus see how long the person was away.
 */
export function startRecorder(ctx: vscode.ExtensionContext, onFocusGained: (lastActive: string | undefined) => void) {
  const root = ctx.globalStorageUri.fsPath;
  const lastActiveFile = path.join(root, 'last-active');
  const readLastActive = () => {
    try {
      return fs.readFileSync(lastActiveFile, 'utf8').trim();
    } catch {
      return undefined;
    }
  };
  const write = () => {
    const s = vscode.window.state;
    const hb: Heartbeat = {
      ts: new Date().toISOString(),
      window: vscode.env.sessionId,
      workspace: activeViewName() ?? workspaceName(vscode.window.activeTextEditor?.document.uri),
      folder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      file: vscode.window.activeTextEditor?.document.uri.fsPath,
      ctx: activeViewName() ? undefined : editorContext(vscode.window.activeTextEditor?.document.uri.fsPath, workspaceFolder(vscode.window.activeTextEditor?.document.uri)?.uri.fsPath),
      terminal: vscode.window.activeTerminal?.name,
      focused: s.focused,
      active: s.active,
    };
    appendJsonl(path.join(dayDir(root, localDate()), `heartbeats-${vscode.env.sessionId}.jsonl`), hb);
    if (s.focused && s.active) fs.writeFileSync(lastActiveFile, hb.ts);
  };
  let wasFocused = vscode.window.state.focused;
  const timer = setInterval(() => {
    if (vscode.window.state.focused) write();
  }, 60_000);
  ctx.subscriptions.push(
    { dispose: () => clearInterval(timer) },
    vscode.window.onDidChangeWindowState((s) => {
      if (s.focused && !wasFocused) onFocusGained(readLastActive());
      wasFocused = s.focused;
      write();
    }),
  );
  write();
}

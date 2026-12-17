/** INTEGRATION — notifications: VS Code always; macOS system notification (osascript) when VS Code is not focused. */
import { execFile } from 'child_process';
import * as vscode from 'vscode';

/**
 * Tells the person about a timer change. In-window notification always; a macOS system notification
 * too when VS Code is not the focused app (e.g. during a Teams call), where the in-window one is not seen.
 */
export function notify(message: string, ...actions: string[]): Thenable<string | undefined> {
  const c = vscode.workspace.getConfiguration('worklog');
  if (!c.get<boolean>('notifications', true)) return Promise.resolve(undefined);
  const shown = vscode.window.showInformationMessage(`Just work: ${message}`, ...actions);
  if (process.platform === 'darwin' && c.get<boolean>('systemNotifications', true) && !vscode.window.state.focused) {
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    execFile('osascript', ['-e', `display notification "${esc(message)}" with title "Just work"`], () => undefined);
  }
  return shown;
}

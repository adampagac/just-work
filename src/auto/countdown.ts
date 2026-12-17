import * as vscode from 'vscode';

/**
 * A notification that counts down and then acts; Cancel stops it. It closes itself either way.
 * Resolves true when the countdown ran out (proceed), false when cancelled.
 */
export function countdown(title: string, seconds: number, verb = 'starts'): Promise<boolean> {
  return Promise.resolve(
    vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, (progress, token) =>
      new Promise<boolean>((resolve) => {
        let left = seconds;
        progress.report({ message: `${verb} in ${left} s` });
        const t = setInterval(() => {
          left--;
          if (left <= 0) {
            clearInterval(t);
            resolve(true);
          } else progress.report({ increment: 100 / seconds, message: `${verb} in ${left} s` });
        }, 1000);
        token.onCancellationRequested(() => {
          clearInterval(t);
          resolve(false);
        });
      }),
    ),
  );
}

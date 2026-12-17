// Minimal stand-in for the `vscode` module, enough to run view rendering in tests.
const noop = () => undefined;
const disposable = { dispose: noop };

export const workspace = {
  getConfiguration: () => ({ get: (_k: string, d?: unknown) => d }),
  workspaceFolders: [] as unknown[],
  name: 'test',
  onDidChangeTextDocument: () => disposable,
  getWorkspaceFolder: () => undefined,
};

export const window = {
  state: { focused: true, active: true },
  showInformationMessage: async () => undefined,
  showWarningMessage: async () => undefined,
  showErrorMessage: async () => undefined,
  showQuickPick: async () => undefined,
  showInputBox: async () => undefined,
  createStatusBarItem: () => ({ show: noop, dispose: noop }),
  withProgress: async (_o: unknown, f: (p: unknown, t: unknown) => unknown) => f({ report: noop }, { onCancellationRequested: noop }),
  activeTerminal: undefined,
  activeTextEditor: undefined,
};

export const commands = { executeCommand: async () => undefined, registerCommand: () => disposable };
export const env = { openExternal: async () => true, sessionId: 'test' };
export const Uri = { parse: (s: string) => ({ toString: () => s }) };
export class ThemeColor {
  constructor(public id: string) {}
}
export class ThemeIcon {
  constructor(public id: string, public color?: ThemeColor) {}
}
export class EventEmitter<T> {
  event = () => disposable;
  fire(_e?: T) {}
  dispose() {}
}
export const QuickPickItemKind = { Separator: -1, Default: 0 };
export const ProgressLocation = { Notification: 15 };
export const ViewColumn = { Active: -1, One: 1 };
export const StatusBarAlignment = { Left: 1, Right: 2 };
// Tab inputs (1.12.2: focus on the Mail viewer / integrated browser).
export class TabInputWebview {
  constructor(public viewType: string) {}
}
export class TabInputTerminal {}
export class TabInputText {
  constructor(public uri: unknown) {}
}

/**
 * INTEGRATION — how Just work reaches the issue tracker (reference: GitLab): the credential (VS Code SecretStorage,
 * else the environment variable in worklog.gitlabTokenEnv), the API base and the projects. The core only calls
 * trackerAccess(), trackerToken() and trackerProjects(); what the credential string holds (a token, or e.g.
 * "email:token" for Jira) is up to this module and the modules that use it.
 */
import * as vscode from 'vscode';
import { DEFAULT_TOKEN_ENV } from './model';
import { trackerBase } from './url';

export const TRACKER_KEY = 'worklog.trackerToken';

/** Name of the environment variable that holds the token when none is saved (`worklog.gitlabTokenEnv`). */
export const tokenEnvName = () => vscode.workspace.getConfiguration('worklog').get<string>('gitlabTokenEnv', DEFAULT_TOKEN_ENV);

/** The tracker credential: the one saved in VS Code, else the environment variable named in the setting. */
export async function trackerToken(secrets: vscode.SecretStorage): Promise<string | undefined> {
  const saved = await secrets.get(TRACKER_KEY);
  if (saved) return saved;
  const env = tokenEnvName();
  return (env && process.env[env]) || undefined;
}

/** API access the core passes on (CloseConfig.tracker, TimerDeps.tracker); undefined without a credential. */
export async function trackerAccess(secrets: vscode.SecretStorage): Promise<{ base: string; token: string } | undefined> {
  const token = await trackerToken(secrets);
  return token ? { base: trackerBase(), token } : undefined;
}

/** Projects (containers) whose open issues can receive time (reference: worklog.gitlabProjects). */
export const trackerProjects = () => vscode.workspace.getConfiguration('worklog').get<string[]>('gitlabProjects', []);

/**
 * The "Set tracker token" command: asks for the credential and saves it. True when something was saved.
 * A login with several parts (e.g. Jira site, e-mail and token) asks for each here.
 */
export async function askTrackerToken(secrets: vscode.SecretStorage): Promise<boolean> {
  const v = await vscode.window.showInputBox({
    prompt: 'GitLab personal access token with read_api scope (GitLab → Preferences → Access tokens); Just work only reads, comments go through your agent',
    password: true,
    ignoreFocusOut: true,
  });
  if (!v) return false;
  await secrets.store(TRACKER_KEY, v.trim());
  vscode.window.showInformationMessage('Just work: GitLab token saved — loading your tasks.');
  return true;
}

/** What Check setup reports about the tracker: missing credential, site or projects. */
export async function trackerProblems(secrets: vscode.SecretStorage): Promise<string[]> {
  const out: string[] = [];
  if (!(await trackerToken(secrets))) out.push('GitLab token not set (Just work: Set GitLab token, or the variable in worklog.gitlabTokenEnv).');
  if (trackerProjects().length === 0) out.push('No projects set (Just work: Set up, step 5).');
  return out;
}

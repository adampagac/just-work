/** INTEGRATION — the issue tracker's web addresses (reference: GitLab). See tracker/model.ts. */
import * as vscode from 'vscode';
import { Issue } from '../types';

/** Base URL of the tracker's web UI, from the setting (reference: worklog.gitlabUrl). */
export const trackerBase = () => (vscode.workspace.getConfiguration('worklog').get<string>('gitlabUrl') || 'https://gitlab.com').replace(/\/$/, '');

/** The issue's page: its web URL when the API gave one, else built from the project path. */
export const issueUrl = (issue: Issue & { webUrl?: string }, base?: string) =>
  issue.webUrl || `${(base || trackerBase()).replace(/\/$/, '')}/${issue.project}/-/work_items/${issue.iid}`; // GitLab's current issue address

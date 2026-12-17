/** INTEGRATION — merge-request links to tasks: the person's earlier choices. See tracker/model.ts. */
import { readMrLinks } from '../sync';
import { Issue } from '../types';

/** One key per MR across projects. */
export const mrKey = (mr: { projectId?: number; project: string; iid: number }) => `${mr.projectId ?? mr.project}!${mr.iid}`;

/**
 * MR → task links the person chose in the panel before 1.18 (the panel no longer lists MRs); they still win over
 * every other link. Synced across machines (see sync.ts).
 */
export const readOverrides = (root: string): Record<string, Issue> => readMrLinks(root);

/**
 * Link precedence: the person's override > the API's closing issue / text references (`auto`, from linkMr).
 */
export function resolveLink(key: string, overrides: Record<string, Issue>, auto: Issue | undefined): { issue?: Issue; chosen: boolean } {
  if (overrides[key]) return { issue: overrides[key], chosen: true };
  return { issue: auto, chosen: false };
}

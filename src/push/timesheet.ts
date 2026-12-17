/**
 * INTEGRATION BOUNDARY — time reporting (reference: Everhour REST API, key in VS Code SecretStorage).
 *
 * The review's push (review/panel.ts) calls pushDay() with approved minutes per task; this module is the only one that
 * calls the Everhour push API. Other places still know Everhour: setup/setup.ts step 7 checks the key against
 * GET /users/me, extension.ts registers worklog.setTimesheetKey, and user-facing texts name the service in
 * review/panel.ts, ui/sidebar.ts, ui/help.ts, day/close.ts and extension.ts (`grep -rn Everhour src`).
 * Coupling to know about: Everhour identifies GitLab issues as "gl:<global issue id>" (its GitLab integration), so a
 * PushItem carries the tracker's global issue id. To report elsewhere (Toggl, Clockify, Harvest, Jira worklogs, a CSV),
 * keep the exported functions and their inputs, replace the HTTP calls, and map the task id. See AGENTS.md →
 * "Swap the timesheet".
 */
const BASE = 'https://api.everhour.com';

export interface PushItem {
  issueId: number; // the tracker's global issue id (reference: GitLab id → Everhour task "gl:<id>")
  ref: string; // project#iid as people see it
  title: string;
  minutes: number;
  comment: string;
}

/** One item the timesheet did not take; its minutes stay out of the sealed round. */
export interface PushFailure {
  issueId: number;
  reason: string;
}

export interface PushResult {
  added: number;
  failed: PushFailure[];
}

async function call(key: string, method: 'GET' | 'POST', p: string, body?: unknown) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'X-Api-Key': key, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`Everhour ${method} ${p}: ${r.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : undefined;
}

export const everhourTaskId = (issueId: number) => `gl:${issueId}`;

/**
 * Pushes one approved day once (a push is final; later corrections are made in Everhour).
 * One addition per issue; failures are listed, never dropped.
 */
export async function pushDay(key: string, date: string, items: PushItem[]): Promise<PushResult> {
  const me = await call(key, 'GET', '/users/me');
  const res: PushResult = { added: 0, failed: [] };
  for (const it of items) {
    const task = everhourTaskId(it.issueId);
    try {
      await call(key, 'POST', '/time', { task, user: me.id, date, time: it.minutes * 60, comment: it.comment });
      res.added++;
    } catch (e: any) {
      res.failed.push({ issueId: it.issueId, reason: `${task}: ${e.message}` });
    }
  }
  return res;
}

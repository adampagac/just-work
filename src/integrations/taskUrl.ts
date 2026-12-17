/**
 * INTEGRATION — the issue tracker's web addresses (reference: GitLab, `<host>/<project>/-/issues/<n>`,
 * `/-/work_items/<n>`, `/-/merge_requests/<n>`). A session whose first prompt starts with such an address counts to
 * that task (focus/promptTask.ts). Another tracker: change the pattern and the kind mapping here, nothing else.
 * Named groups, in any order in the address: project (as in Issue.project), kind (the segment urlKind() reads,
 * optional: no kind = issue), n (as in Issue.iid). Keep it anchored to the start of the prompt (^\s*https?://…).
 * Jira example: /^\s*https?:\/\/[^/\s]+\/browse\/(?=[A-Z][A-Z0-9]+-\d+)(?<project>[A-Z][A-Z0-9]+)-(?<n>\d+)\b/.
 */
export const TASK_URL_AT_START = /^\s*https?:\/\/[^/\s]+\/(?<project>\S+?)\/-\/(?<kind>issues|work_items|merge_requests)\/(?<n>\d+)\b/;

/** Issue or merge/pull request, from the kind segment of the address. */
export const urlKind = (segment: string): 'issue' | 'merge' => (segment === 'merge_requests' ? 'merge' : 'issue');

/** The task's number as people see it (reference: GitLab "#12"; Jira would show "ABC-12"). */
export const taskNumber = (i: { project: string; iid: number }) => `#${i.iid}`;

/** Number and short project name, for pickers (reference: "#12 · shop"). */
export const taskLabel = (i: { project: string; iid: number }) => `${taskNumber(i)} · ${i.project.split('/').pop()}`;

/**
 * A task ref as people write it in settings (worklog.fallbackIssues) → the internal key issueRef() builds
 * (`project#iid`). Reference: written as `group/project#12` already. Jira would turn "ABC-12" into "ABC#12".
 */
export const toIssueRef = (written: string) => written.trim();

/**
 * INTEGRATION — calendar and issue loading through the agent's MCP servers (see integrations/mcp.ts).
 * The prompts name the tools and their arguments; a different calendar or tracker needs its own tool names and
 * arguments here. The output schemas (CAL_SCHEMA, ISSUE_SCHEMA) are the contract with the rest of the extension.
 */
import { extractJson, runClaude, ClaudeOptions } from '../claude';
import { calendarTools, issueTools, McpServers } from '../integrations/mcp';
import { Issue, Meeting } from '../types';

export interface RemoteData {
  account: string;
  selfEmail: string;
  meetings: Meeting[];
  issues: Issue[];
  costUsd?: number;
}

const calTools = (m?: Partial<McpServers>) => { const t = calendarTools(m); return [t.listEvents, t.listCalendars]; };
const glTools = (m?: Partial<McpServers>) => { const t = issueTools(m); return [t.listIssues, t.myIssues, t.getIssue]; };
/** Tools the calendar and issue loads may use, with the reference server names. */
export const COLLECT_TOOLS = [...calTools(), ...glTools()];

const calendarSteps = (date: string, timeZone: string, calendars: string[], m?: Partial<McpServers>) =>
  `${calendarTools(m).listCalendars}, then ${calendarTools(m).listEvents} with calendarId ${JSON.stringify(calendars)}, timeMin "${date}T00:00:00", timeMax "${date}T23:59:59", timeZone "${timeZone}". Skip cancelled events and all-day events.`;

const issueSteps = (projects: string[], fallbackRefs: string[], n: number, m?: Partial<McpServers>) => `${n}. ${issueTools(m).myIssues} (state opened, per_page 100).
${n + 1}. For each project in ${JSON.stringify(projects)}: ${issueTools(m).listIssues} with project_id = the URL-encoded path, scope "all", state "opened", per_page 100.
${n + 2}. For each ref in ${JSON.stringify(fallbackRefs)} (format path#iid): ${issueTools(m).getIssue}.
Use a jmespath filter on GitLab calls to keep the answer small: [].{id: id, iid: iid, ref: references.full, title: title, assignees: assignees[].username}`;

const CAL_SCHEMA = `"account": "<the accountId the events carry (an account nickname such as normal), not a calendar name>", "self_email": "<email of the calendar owner>",
 "events": [{"id": str, "start": "<ISO with offset>", "end": "<ISO with offset>", "summary": str, "attendees": [email], "self_response": str|null}]`;
const ISSUE_SCHEMA = `"issues": [{"id": int, "iid": int, "project": "<path_with_namespace>", "title": str, "assignees": [str]}]`;

/**
 * The extension's own meeting key: start instant + title. Claude copies long calendar IDs unreliably, and every meeting feature recognises a meeting by its key.
 */
export function meetingKey(start: string, summary: string): string {
  const instant = Number.isNaN(Date.parse(start)) ? start : new Date(start).toISOString();
  const text = `${instant}|${summary.trim()}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return `mt_${h1.toString(36)}${h2.toString(36)}`;
}

/**
 * The account nickname as the calendar tools define it (lowercase letters, digits, - and _), else unknown.
 * The model sometimes reports a calendar name instead ("Acme - Project"), which is no account.
 */
export const accountNickname = (raw: unknown) => {
  const s = String(raw ?? '').trim();
  return /^[a-z0-9_-]{1,64}$/.test(s) && s !== 'unknown' ? s : '';
};

function parseMeetings(raw: any, personalCalendarPatterns: string[]): Meeting[] {
  const personal = personalCalendarPatterns.map((p) => new RegExp(p));
  const seen = new Set<string>(); // an event on two of the calendars read is one meeting
  return (raw.events ?? []).filter((e: any) => {
    const k = meetingKey(String(e.start), String(e.summary ?? ''));
    return !seen.has(k) && !!seen.add(k);
  }).map((e: any) => ({
    id: meetingKey(String(e.start), String(e.summary ?? '')),
    start: e.start,
    end: e.end,
    summary: String(e.summary ?? ''),
    attendees: e.attendees ?? [],
    personal: personal.some((r) => r.test(String(e.summary ?? ''))),
    attended: true, // attending by default; the person opts out
  }));
}

function parseIssues(raw: any): Issue[] {
  return (raw.issues ?? []).map((i: any) => ({
    id: Number(i.id),
    iid: Number(i.iid),
    project: String(i.project ?? '').replace(/#\d+$/, ''),
    title: String(i.title ?? ''),
    assignees: i.assignees ?? [],
  }));
}

/** Calendar only (morning cache for meeting-start prompts). */
export async function collectCalendar(date: string, timeZone: string, personalCalendarPatterns: string[], opts: ClaudeOptions, calendars = ['primary']) {
  const prompt = `Use only the tools named. Output ONLY one JSON object, no prose.
${calendarSteps(date, timeZone, calendars, opts.mcp)}
Output schema: {${CAL_SCHEMA}}`;
  // A small model with a short system prompt finds the same events as a large one, at a fraction of the cost.
  const res = await runClaude(prompt, { ...opts, allowedTools: calTools(opts.mcp), fetch: { model: opts.fetchModel ?? 'haiku' } });
  const raw = extractJson<any>(res.text);
  calendarLoaded(raw);
  return { account: accountNickname(raw.account), selfEmail: String(raw.self_email ?? ''), meetings: parseMeetings(raw, personalCalendarPatterns) };
}

/**
 * A reply that did not reach the calendar is a failed load, not a day without meetings: an MCP server that is not
 * connected yet when the agent runs (e.g. started through npx) makes the model answer with an "error" key and an empty
 * event list. The tools return the account and the owner's email on any day the calendar answers, so both missing
 * means the calendar was not read.
 */
export function calendarLoaded(raw: any) {
  if (raw?.error) throw new Error(`calendar not loaded: ${String(raw.error).slice(0, 200)}`);
  if (!accountNickname(raw?.account) && !String(raw?.self_email ?? '').trim())
    throw new Error('calendar not loaded: the answer carries no account and no owner email');
}

/** Issues only, for the day close when no tracker token is set. */
export async function collectIssues(projects: string[], fallbackRefs: string[], opts: ClaudeOptions): Promise<Issue[]> {
  const prompt = `Use only the tools named. Output ONLY one JSON object, no prose.
${issueSteps(projects, fallbackRefs, 1, opts.mcp)}
Output schema: {${ISSUE_SCHEMA}}
Deduplicate issues by id.`;
  const res = await runClaude(prompt, { ...opts, allowedTools: glTools(opts.mcp) });
  return parseIssues(extractJson<any>(res.text));
}

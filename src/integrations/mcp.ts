/**
 * INTEGRATION BOUNDARY — MCP servers for the calendar and the issue tracker.
 *
 * The agent reaches the calendar and the issue tracker through the person's own MCP servers. The server names are
 * whatever the person chose in their agent's MCP configuration, so they are settings (worklog.mcp.*), not constants.
 * The tool ids the extension allows the agent to call are built here, so a different server is one setting away.
 * One prompt also names a tool feature in its text: collect/remote.ts (a jmespath filter hint that the reference GitLab
 * server understands). A different SERVICE has to change that text too.
 *
 * Swapping the SERVER (same tools, other name): change worklog.mcp.calendarServer / worklog.mcp.issueServer.
 * Swapping the SERVICE (e.g. Outlook calendar, Jira): the tool names and their arguments differ. Change the tool
 * names below and the prompts that use them (collect/remote.ts, push/notes.ts).
 * See AGENTS.md → "Swap the calendar" / "Swap the issue tracker".
 */

export interface McpServers {
  /** MCP server that lists calendars and events (reference: a Google Calendar server named "google-calendar"). */
  calendar: string;
  /** MCP server for issues, merge requests and issue notes (reference: a GitLab server named "gitlab-rest"). */
  issues: string;
}

export const DEFAULT_MCP: McpServers = { calendar: 'google-calendar', issues: 'gitlab-rest' };

/** Agent tool id for an MCP tool: `mcp__<server>__<tool>` (Claude Code naming). */
export const mcpTool = (server: string, tool: string) => `mcp__${server}__${tool}`;

/** Resolves the configured servers; empty settings fall back to the reference names. */
export const mcpServers = (m?: Partial<McpServers>): McpServers => ({
  calendar: m?.calendar?.trim() || DEFAULT_MCP.calendar,
  issues: m?.issues?.trim() || DEFAULT_MCP.issues,
});

/** Calendar tools used by the day close and the morning meeting cache. */
export const calendarTools = (m?: Partial<McpServers>) => {
  const s = mcpServers(m).calendar;
  return { listCalendars: mcpTool(s, 'list-calendars'), listEvents: mcpTool(s, 'list-events') };
};

/** Issue-tracker tools used to load candidate tasks and to post progress notes. */
export const issueTools = (m?: Partial<McpServers>) => {
  const s = mcpServers(m).issues;
  return {
    myIssues: mcpTool(s, 'my_issues'),
    listIssues: mcpTool(s, 'list_issues'),
    getIssue: mcpTool(s, 'get_issue'),
    createIssueNote: mcpTool(s, 'create_issue_note'),
  };
};

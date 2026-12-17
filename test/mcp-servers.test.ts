import { describe, expect, it } from 'vitest';
import { calendarTools, DEFAULT_MCP, issueTools, mcpServers, mcpTool } from '../src/integrations/mcp';
import { COLLECT_TOOLS } from '../src/collect/remote';

describe('MCP server names are settings, not constants', () => {
  it('empty or missing settings fall back to the reference servers', () => {
    expect(mcpServers()).toEqual(DEFAULT_MCP);
    expect(mcpServers({ calendar: ' ', issues: '' })).toEqual(DEFAULT_MCP);
  });
  it('builds agent tool ids from the configured server names', () => {
    expect(mcpTool('cal', 'list-events')).toBe('mcp__cal__list-events');
    expect(calendarTools({ calendar: 'outlook' }).listEvents).toBe('mcp__outlook__list-events');
    expect(issueTools({ issues: 'gl' }).createIssueNote).toBe('mcp__gl__create_issue_note');
  });
  it('the reference tool list is unchanged for existing setups', () => {
    expect(COLLECT_TOOLS).toEqual([
      'mcp__google-calendar__list-events', 'mcp__google-calendar__list-calendars',
      'mcp__gitlab-rest__list_issues', 'mcp__gitlab-rest__my_issues', 'mcp__gitlab-rest__get_issue',
    ]);
  });
});

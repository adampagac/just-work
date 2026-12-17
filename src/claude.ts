/**
 * INTEGRATION BOUNDARY — the coding agent.
 *
 * Every model call of the extension goes through runClaude(): the day split (lean, no tools) and the MCP data fetches
 * (calendar, issues, notes). Reference implementation: Claude Code headless (`claude -p --output-format json`).
 * To use another agent, keep the signature (prompt in, { text, costUsd } out) and map the options below to that
 * agent's CLI: model, system prompt, allowed tools, no tools, no saved session. See AGENTS.md → "Swap the agent".
 */
import { spawn } from 'child_process';
import * as os from 'os';
import { McpServers } from './integrations/mcp';

export interface ClaudeOptions {
  claudePath: string;
  cwd: string;
  allowedTools?: string[];
  timeoutMs?: number;
  /** Pure reasoning call (the split): neutral folder, no MCP servers, no tools, short system prompt. ~8 s less start-up. */
  lean?: { model: string; systemPrompt: string; effort?: string };
  /** MCP data fetch (calendar, GitLab notes): keeps the person's MCP servers, cheap model, short system prompt. */
  fetch?: { model: string };
  /** Model for the split (worklog.splitModel). */
  splitModel?: string;
  /** Reasoning effort for the split (worklog.splitEffort). */
  splitEffort?: string;
  /** Model for MCP data fetches (worklog.fetchModel). */
  fetchModel?: string;
  /** MCP server names for the calendar and the issue tracker (worklog.mcp.*). */
  mcp?: Partial<McpServers>;
}

export interface ClaudeResult {
  text: string;
  costUsd?: number;
}

/** Runs `claude -p` with the prompt on stdin. MCP servers come from the user's Claude Code setup for `cwd`. */
export function runClaude(prompt: string, opts: ClaudeOptions): Promise<ClaudeResult> {
  // No transcript for the extension's own calls: nothing in the tracking may mistake them for the person's work.
  const args = ['-p', '--output-format', 'json', '--no-session-persistence'];
  if (opts.allowedTools?.length) args.push('--allowedTools', opts.allowedTools.join(','));
  if (opts.lean)
    args.push('--strict-mcp-config', '--tools', '', '--system-prompt', opts.lean.systemPrompt, '--model', opts.lean.model, ...(opts.lean.effort ? ['--effort', opts.lean.effort] : []));
  if (opts.fetch && !opts.lean)
    args.push('--model', opts.fetch.model, '--system-prompt', 'You fetch data with the tools given and answer only with the JSON requested.');
  const cwd = opts.lean ? os.tmpdir() : opts.cwd;
  return new Promise((resolve, reject) => {
    const child = spawn(opts.claudePath, args, { cwd, env: process.env });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`claude -p timed out after ${(opts.timeoutMs ?? 600_000) / 1000}s`));
    }, opts.timeoutMs ?? 600_000);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`cannot start "${opts.claudePath}": ${e.message}. Set worklog.claudePath to the absolute path.`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out);
        if (j.is_error) return reject(new Error(`claude -p failed: ${j.result ?? err}`));
        resolve({ text: String(j.result ?? ''), costUsd: j.total_cost_usd });
      } catch {
        reject(new Error(`claude -p exited ${code}: ${err || out}`.slice(0, 500)));
      }
    });
    child.stdin.end(prompt);
  });
}

/** Pulls the first JSON value out of a model answer (tolerates code fences and surrounding prose). */
export function extractJson<T>(text: string): T {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.search(/[[{]/);
  if (start < 0) throw new Error('no JSON in Claude answer');
  const open = body[start];
  const close = open === '[' ? ']' : '}';
  const end = body.lastIndexOf(close);
  return JSON.parse(body.slice(start, end + 1)) as T;
}

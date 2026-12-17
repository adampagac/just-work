// Replays a past day without VS Code (transcripts-only mode) and prints the proposed entries.
// Usage: npx esbuild scripts/replay.ts --bundle --platform=node --outfile=dist/replay.js && node dist/replay.js <config.json>
import * as fs from 'fs';
import { proposeDay, rounded } from '../src/day/close';
import { DEFAULT_TOKEN_ENV } from '../src/tracker/model';
import { hm } from '../src/time';
import { issueRef } from '../src/types';

async function main() {
  const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const t0 = Date.now();
  const token = process.env[cfg.tokenEnv ?? DEFAULT_TOKEN_ENV];
  const p = await proposeDay({ ...cfg, storageRoot: cfg.useStorage ? cfg.storageRoot : undefined, tracker: token ? { base: cfg.gitlabBase ?? 'https://gitlab.com', token } : undefined });
  console.log(`close day took ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const r = rounded(p.entries);
  const rows = [...p.entries].sort((a, b) => (r.get(b.key) ?? 0) - (r.get(a.key) ?? 0));
  if (p.since) console.log(`addition since ${new Date(p.since).toTimeString().slice(0, 5)} · already pushed ${hm(p.alreadyPushed ?? 0)}`);
  console.log(`date ${p.date} · mode ${p.mode} · account ${p.account} · slots ${p.slots.length} · cost $${p.costUsd.toFixed(2)}`);
  for (const f of p.flags) console.log(`flag: ${f}`);
  for (const e of rows) console.log(`${hm(r.get(e.key) ?? 0).padStart(5)}  ${e.confidence.padEnd(6)} ${e.kind.padEnd(7)} ${issueRef(e.issue)}  ${e.issue.title.slice(0, 60)}  | ${e.reason}`);
  console.log(`total ${hm([...r.values()].reduce((a, b) => a + b, 0))}`);
  if (cfg.out) fs.writeFileSync(cfg.out, JSON.stringify(p, null, 2));
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});

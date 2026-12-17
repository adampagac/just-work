import { describe, expect, it } from 'vitest';
import { bySessionStart } from '../src/ui/sidebar';
import { FocusEvent } from '../src/focus/log';

describe('sessions keep their place when one becomes active', () => {
  it('orders by first focus today, whatever is running or longest', () => {
    const ev: FocusEvent[] = [
      { ts: '2026-10-29T07:00:00Z', type: 'focus', key: 'session:a' },
      { ts: '2026-10-29T07:10:00Z', type: 'focus', key: 'editor:shop' },
      { ts: '2026-10-29T07:20:00Z', type: 'focus', key: 'session:b' },
      { ts: '2026-10-29T07:30:00Z', type: 'focus', key: 'session:a' }, // a is active again: stays first
    ];
    const units = [{ key: 'session:b' }, { key: 'session:x' }, { key: 'session:a' }, { key: 'editor:shop' }];
    expect([...units].sort(bySessionStart(ev)).map((u) => u.key)).toEqual(['session:a', 'editor:shop', 'session:b', 'session:x']);
  });
});

describe('a session just opened shows at once', () => {
  it('stands in for the running unit before its first whole minute; never for a personal folder', async () => {
    const { runningPlaceholder } = await import('../src/ui/sidebar');
    const ev: FocusEvent[] = [{ ts: '2026-11-04T10:09:00Z', type: 'focus', key: 'session:x', title: 'timetracker', cwd: '/w/shop' }];
    expect(runningPlaceholder('session:x', ev)).toMatchObject([{ key: 'session:x', kind: 'session', title: 'timetracker', minutes: 0 }]);
    expect(runningPlaceholder('session:x', ev, ['/w/shop'])).toEqual([]);
  });
});

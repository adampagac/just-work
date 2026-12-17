import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import { appendJsonl, dayDir, readJsonl } from '../store';
import { localDate } from '../time';
import { TimerEvent } from './log';
import { Action, initialState, reduce, TimerState } from './state';

type LoggedEvent = Exclude<TimerEvent, { type: 'start' | 'pause' | 'resume' | 'stop' }>;

/**
 * One timer for all windows: state in `timer.json`, every change appended to the day's `timer.jsonl`.
 * Other windows pick changes up through a file watch.
 */
export class TimerStore extends EventEmitter {
  private state: TimerState;
  private watcher?: fs.FSWatcher;

  constructor(readonly root: string) {
    super();
    fs.mkdirSync(root, { recursive: true });
    this.state = this.read();
    this.watcher = fs.watch(root, (_, f) => {
      if (f !== 'timer.json') return;
      const next = this.read();
      if (JSON.stringify(next) !== JSON.stringify(this.state)) {
        const prev = this.state;
        this.state = next;
        this.emit('change', next);
        this.emit('external', prev, next);
      }
    });
  }

  private file = () => path.join(this.root, 'timer.json');

  private read(): TimerState {
    try {
      return JSON.parse(fs.readFileSync(this.file(), 'utf8'));
    } catch {
      return { ...initialState };
    }
  }

  get(): TimerState {
    return this.state;
  }

  dispatch(a: Action, origin?: 'cli'): boolean {
    const reduced = reduce(this.state, a);
    if (reduced === this.state) return false;
    const { origin: _old, ...clean } = reduced;
    const next: TimerState = origin ? { ...clean, origin } : clean;
    const { at, ...rest } = a;
    appendJsonl(path.join(dayDir(this.root, localDate(new Date(at))), 'timer.jsonl'), { ts: at, ...rest });
    const tmp = this.file() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next));
    fs.renameSync(tmp, this.file());
    const prev = this.state;
    this.state = next;
    this.emit('change', next);
    this.emit('local', prev, next, a);
    return true;
  }

  /** Records a manual entry, prep, discarded idle time or a not-attended meeting on the given day. */
  log(date: string, e: LoggedEvent) {
    appendJsonl(path.join(dayDir(this.root, date), 'timer.jsonl'), e);
    this.emit('change', this.state);
  }

  dayEvents(date: string): TimerEvent[] {
    return readJsonl<TimerEvent>(dayDir(this.root, date), 'timer');
  }

  dispose() {
    this.watcher?.close();
  }
}

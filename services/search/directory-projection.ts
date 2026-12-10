import { realpathSync, watch, type FSWatcher } from 'node:fs';
import { stat } from 'node:fs/promises';

type Entry = { generation: number; stamp?: string; value?: unknown; watchers: FSWatcher[] };
export class DirectoryProjectionCache {
  private readonly entries = new Map<string, Entry>();
  invalidate(key: string) {
    const entry = this.entries.get(key);
    if (entry) {
      entry.generation++;
      delete entry.value;
    }
  }
  close() {
    for (const entry of this.entries.values()) for (const watcher of entry.watchers) watcher.close();
    this.entries.clear();
  }
  async read<T>(key: string, dirs: string[], load: () => Promise<T>): Promise<T> {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { generation: 0, watchers: [] };
      this.entries.set(key, entry);
      const drop = () => {
        if (this.entries.get(key) !== entry) return;
        this.entries.delete(key);
        for (const w of entry!.watchers) w.close();
      };
      try {
        for (const dir of dirs) {
          const watcher = watch(realpathSync.native(dir), { persistent: false }, (event, name) => {
            this.invalidate(key);
            if (event === 'rename' && !name) drop();
          });
          watcher.on('error', drop);
          entry.watchers.push(watcher);
        }
      } catch {
        drop();
        return load();
      }
    }
    // Atomic renames invalidate immediately even before a directory event is delivered.
    const stamps = await Promise.all(
      dirs.map((dir) =>
        stat(dir, { bigint: true })
          .then((s) => [s.dev, s.ino, s.ctimeNs, s.mtimeNs].join(':'))
          .catch(() => undefined),
      ),
    );
    if (stamps.includes(undefined)) {
      this.invalidate(key);
      return load();
    }
    const stamp = stamps.join('|'),
      generation = entry.generation;
    if (entry.stamp === stamp && entry.value !== undefined) return entry.value as T;
    const value = await load();
    if (entry.generation === generation) {
      entry.stamp = stamp;
      entry.value = value;
    }
    return value;
  }
}

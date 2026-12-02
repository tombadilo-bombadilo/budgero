// FIFO promise mutex (used as applyPhaseLock).
export class Mutex {
  private locked = false;

  private waiters: (() => void)[] = [];

  private idleWaiters: (() => void)[] = [];

  get held(): boolean {
    return this.locked;
  }

  acquire(): Promise<() => void> {
    return new Promise((resolve) => {
      const grant = () => {
        this.locked = true;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.release();
        });
      };
      if (this.locked) this.waiters.push(grant);
      else grant();
    });
  }

  waitIdle(): Promise<void> {
    if (!this.locked && this.waiters.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) return next();
    this.locked = false;
    const idle = this.idleWaiters.splice(0);
    for (const r of idle) r();
  }
}

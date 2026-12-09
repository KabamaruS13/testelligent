/** Unit test sessions and environment variables, as in Rider. Plain TypeScript. */

export interface EnvVar { name: string; value: string; enabled: boolean }

export interface Session {
  id: string;
  name: string;
  /** Tree references (see refToString) the session holds. */
  refs: string[];
  /** Variables that add to or override the workspace ones for this session's runs. */
  env: EnvVar[];
  /** A locked session keeps its tests: runs started elsewhere open a new session instead. */
  locked: boolean;
  /** Set once the user renames the session, so runs no longer rename it. */
  named?: boolean;
}

export interface SessionsData { sessions: Session[]; active?: string; counter: number; workspaceEnv: EnvVar[] }

export const validEnvName = (name: string) => /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name);

/** Workspace variables, then the session's on top. Disabled and nameless entries are skipped. */
export function mergeEnv(workspace: readonly EnvVar[], session: readonly EnvVar[] = []): Record<string, string> {
  const env: Record<string, string> = {};
  for (const v of [...workspace, ...session]) if (v.enabled && v.name.trim()) env[v.name.trim()] = v.value;
  return env;
}

/** Keeps only well-formed entries, so stored data cannot break a run. */
export function cleanEnv(list: unknown): EnvVar[] {
  if (!Array.isArray(list)) return [];
  return list.filter(v => v && typeof v === 'object').map(v => ({
    name: String((v as EnvVar).name ?? ''), value: String((v as EnvVar).value ?? ''), enabled: (v as EnvVar).enabled !== false,
  }));
}

type Listener = () => void;

export class Sessions {
  private data: SessionsData;
  private listeners: Listener[] = [];

  constructor(data?: Partial<SessionsData>) {
    this.data = {
      sessions: (data?.sessions ?? []).filter(s => s && typeof s.id === 'string').map(s => ({ ...s, refs: [...(s.refs ?? [])], env: cleanEnv(s.env), locked: !!s.locked })),
      active: data?.active,
      counter: data?.counter ?? 0,
      workspaceEnv: cleanEnv(data?.workspaceEnv),
    };
    if (this.data.active && !this.get(this.data.active)) this.data.active = undefined;
  }

  onDidChange(l: Listener): { dispose(): void } {
    this.listeners.push(l);
    return { dispose: () => { this.listeners = this.listeners.filter(x => x !== l); } };
  }

  private changed(): void { for (const l of this.listeners) l(); }

  toJSON(): SessionsData { return structuredClone(this.data); }

  get all(): readonly Session[] { return this.data.sessions; }
  get active(): Session | undefined { return this.data.active ? this.get(this.data.active) : undefined; }
  get workspaceEnv(): readonly EnvVar[] { return this.data.workspaceEnv; }

  get(id: string): Session | undefined { return this.data.sessions.find(s => s.id === id); }

  /** Makes a session the active tab, or the Explorer tab when undefined. */
  activate(id: string | undefined): void {
    if (id !== undefined && !this.get(id)) return;
    if (this.data.active === id) return;
    this.data.active = id;
    this.changed();
  }

  create(name: string | undefined, refs: string[] = []): Session {
    this.data.counter++;
    const s: Session = { id: `s${Date.now().toString(36)}${this.data.counter}`, name: name ?? `Session #${this.data.counter}`, refs: [...new Set(refs)], env: [], locked: false, named: false };
    this.data.sessions.push(s);
    this.data.active = s.id;
    this.changed();
    return s;
  }

  close(id: string): void {
    const i = this.data.sessions.findIndex(s => s.id === id);
    if (i < 0) return;
    this.data.sessions.splice(i, 1);
    if (this.data.active === id) this.data.active = this.data.sessions[Math.min(i, this.data.sessions.length - 1)]?.id;
    this.changed();
  }

  rename(id: string, name: string): void {
    const s = this.get(id);
    if (!s || !name.trim()) return;
    s.name = name.trim();
    s.named = true;
    this.changed();
  }

  setLocked(id: string, locked: boolean): void {
    const s = this.get(id);
    if (!s) return;
    s.locked = locked;
    this.changed();
  }

  append(id: string, refs: readonly string[]): void {
    const s = this.get(id);
    if (!s) return;
    s.refs = [...new Set([...s.refs, ...refs])];
    this.changed();
  }

  remove(id: string, refs: readonly string[]): void {
    const s = this.get(id);
    if (!s) return;
    const drop = new Set(refs);
    s.refs = s.refs.filter(r => !drop.has(r));
    this.changed();
  }

  /**
   * The session for a run started outside any session tab (editor, gutter, Explorer):
   * the active session takes the run's tests unless it is locked; otherwise a new session opens.
   */
  sessionForRun(refs: readonly string[], name: string): Session {
    const current = this.active;
    if (current && !current.locked) {
      current.refs = [...new Set(refs)];
      if (!current.named) current.name = name;
      this.changed();
      return current;
    }
    const s = this.create(name, [...refs]);
    return s;
  }

  setEnv(scope: 'workspace' | string, vars: EnvVar[]): void {
    const clean = cleanEnv(vars);
    if (scope === 'workspace') this.data.workspaceEnv = clean;
    else { const s = this.get(scope); if (!s) return; s.env = clean; }
    this.changed();
  }

  /** The variables a run in this session gets. */
  envFor(sessionId: string | undefined): Record<string, string> {
    return mergeEnv(this.data.workspaceEnv, sessionId ? this.get(sessionId)?.env : []);
  }
}

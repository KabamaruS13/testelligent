/** What a language must provide. Adapters are plain TypeScript, so they can be tested without VS Code. */

import type { ClassLocation, ProjectInfo, SourceTest, TestInfo } from '../model';
import type { LiveResult, TestResult } from '../results';
import type { Checks, Rule } from './explain';

/** Part of a project to run. */
export type Selector =
  | { kind: 'namespace'; namespace: string }
  | { kind: 'class'; className: string }
  | { kind: 'test'; className: string; method: string; parameterized?: boolean };

/** A project found on disk. Adapters extend it with what they need to run it. */
export interface SourceProject extends ProjectInfo {
  dir: string;
  /** The workspace folder it was found in. */
  root?: string;
  /** What made it a test project and decides which of its files hold tests, for people. */
  rules?: Rule[];
}

export interface ScanOutput {
  tests: SourceTest[];
  classes: ({ className: string } & ClassLocation)[];
  /** Things worth telling the user, e.g. files that could not be read. */
  notes: string[];
}

export interface ScanContext {
  /** Folders of all projects of this language, so a project can leave out nested ones. */
  projectDirs: readonly string[];
  /** Reads a file, preferring unsaved editor contents. Throws if it cannot. */
  read(file: string): string;
}

export interface ExplainContext<P extends SourceProject = SourceProject> extends ScanContext {
  /** The workspace folder that holds the file. */
  root: string;
  projects: readonly P[];
  settings: Settings;
}

/** Reads `testelligent.<key>` from the settings. */
export type Settings = <T>(key: string, fallback: T) => T;

export interface DebugOptions {
  /** The file to show for one the debugger names, when it names copies instead of sources. */
  sourceFile?(file: string): string;
  /** Receives what the program prints, for runners that report on the console. */
  onOutput?(text: string, category: string): void;
}

export interface DebugHandle {
  started: boolean;
  /** Resolves when the debug session ends. */
  ended: Promise<void>;
}

export interface ProcessContext {
  env: Record<string, string>;
  settings: Settings;
  signal: AbortSignal;
  /** The folder with the reporters that ship with the extension. */
  resources: string;
  /** The interpreter chosen in another VS Code extension, e.g. Microsoft's Python one. */
  interpreter?(language: string, dir: string): Promise<string | undefined>;
  onOutput(line: string): void;
}

export interface RunContext extends ProcessContext {
  /** The tests to run. */
  tests: readonly TestInfo[];
  /** The same as compact selectors, or undefined to run the whole project. */
  selectors: Selector[] | undefined;
  /** An empty folder for result files. */
  resultsDir: string;
  debug: boolean;
  onLive(result: LiveResult): void;
  /** Starts a VS Code debug session with a launch configuration (without its name). */
  startDebugging(configuration: { type: string; request: 'launch' | 'attach'; [key: string]: unknown }, options?: DebugOptions): Promise<DebugHandle>;
}

export interface RunOutcome {
  cancelled: boolean;
  results: TestResult[];
  /** Messages about the run as a whole. */
  messages: string[];
  /** Why nothing ran, e.g. a build error. Throwing from run() says the same. */
  problem?: string;
}

export interface BuildOutcome { ok: boolean; cancelled: boolean; errors: string[] }

export interface DebuggerExtension { extension: string; name: string }

export interface LanguageAdapter<P extends SourceProject = SourceProject> {
  id: string;
  /** Shown to the user: ".NET", "Python". */
  label: string;
  /** Globs for files whose changes matter, such as `**\/*.{cs,csproj,feature}`. VS Code does not take braces inside braces. */
  watch: readonly string[];
  /** Files that define projects; a change rescans everything. */
  isProjectFile(file: string): boolean;
  /** Files that can hold tests; saving one marks its results as outdated. */
  isSourceFile(file: string): boolean;
  /** A new or deleted source file can change which project has it, so projects must be looked for again. */
  filesDecideProjects?: boolean;
  /** Folder names that never hold the user's own tests, such as build output. */
  skippedDirs: ReadonlySet<string>;
  /** Finds the language's projects under a workspace folder. */
  findProjects(root: string, settings: Settings): { projects: P[]; projectDirs: string[] };
  scan(project: P, context: ScanContext): ScanOutput;
  /** Endings of files the language can have something to say about, such as `.js`. */
  extensions: readonly string[];
  /** Goes through what decides whether a file is read for tests, with the same code that finds them. */
  explain(file: string, checks: Checks, context: ExplainContext<P>): void;
  /** What a file must hold to show up, when it is read but nothing was found in it. */
  testsLookLike: string;
  /** Leave out for languages without a separate build step. Builds run one at a time. */
  build?(project: P, context: ProcessContext): Promise<BuildOutcome>;
  run(project: P, context: RunContext): Promise<RunOutcome>;
  /** For tools that run several projects in one go: projects with the same key are run by a single call. */
  runTogether?: { key(project: P): string; run(items: { project: P; context: RunContext }[]): Promise<RunOutcome[]> };
  /** The VS Code extension that provides the debugger, if one is needed. */
  debugger?: DebuggerExtension & { /** Others it cannot work without, when it does not install them itself. */ needs?: DebuggerExtension[] };
}

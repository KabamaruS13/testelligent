import { dotnetAdapter } from '../dotnet/adapter';
import { pythonAdapter } from '../python/adapter';
import type { LanguageAdapter, SourceProject } from './adapter';

/** Every supported language. */
export const adapters = [dotnetAdapter, pythonAdapter] as unknown as readonly LanguageAdapter<SourceProject>[];

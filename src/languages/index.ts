import { dotnetAdapter } from '../dotnet/adapter';
import type { LanguageAdapter, SourceProject } from './adapter';

/** Every supported language. */
export const adapters = [dotnetAdapter] as unknown as readonly LanguageAdapter<SourceProject>[];

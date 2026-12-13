import { dotnetAdapter } from '../dotnet/adapter';
import { javascriptAdapter } from '../javascript/adapter';
import { jvmAdapter } from '../jvm/adapter';
import { pythonAdapter } from '../python/adapter';
import { goAdapter } from '../go/adapter';
import { swiftAdapter } from '../swift/adapter';
import type { LanguageAdapter, SourceProject } from './adapter';

/** Every supported language. */
export const adapters = [dotnetAdapter, pythonAdapter, javascriptAdapter, jvmAdapter, swiftAdapter, goAdapter] as unknown as readonly LanguageAdapter<SourceProject>[];

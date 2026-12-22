/**
 * @file src/capability-providers/packages/archive-directory-binding.ts
 * @description Provider-package names for the shared exact-identity directory binding in
 * `src/utils/directory-binding.ts` (see its header for the POSIX strict open and the Windows portable binding).
 */
export {
  assertExactDirectoryIdentity, openBoundDirectory as openProviderDirectory,
  type ExactDirectoryIdentity,
} from "../../utils/directory-binding.js";

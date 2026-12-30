import { licensed } from './shared/license.mjs';
import { unlicensed } from './messages';
import { UserError } from './service';

/** The invocation's app context as Forge reports it on the server; never anything a client sent. */
export interface AppLicense {
  environmentType?: unknown;
  license?: unknown;
}

export function requireLicense(app: AppLicense) {
  if (!licensed(app)) throw new UserError(unlicensed);
}

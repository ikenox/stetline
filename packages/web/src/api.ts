import type { ApiClient } from '@kaiko/api';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';

/** The app server's API, under the page's own URL (which carries the token). */
export const api: ApiClient = createORPCClient(
  new RPCLink({ url: new URL('rpc', window.location.href).href }),
);

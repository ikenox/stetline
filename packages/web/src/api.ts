import type { ApiClient } from '@kaiko/api';
import type { InferClientErrorUnion, ORPCError, SafeResult } from '@orpc/client';
import { createORPCClient, createSafeClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';

/**
 * The app server's API, under the page's own URL (which carries the token). A call does not
 * throw: its result carries its error, typed by the errors the contract declares for the call, so
 * that the result cannot be used without seeing whether it failed (REQ-SERVER-ERRORS).
 */
export const api = createSafeClient<ApiClient>(
  createORPCClient(new RPCLink({ url: new URL('rpc', window.location.href).href })),
);

/**
 * Opens a page outside Kaiko in the user's default browser, whatever browser shows the Web UI
 * (REQ-WEB-LINK): the app server opens it, as a page cannot open another browser.
 */
export const openOutside = (url: string): void => {
  void api.browser.open({ url });
};

/** An error the contract declares, of any call. */
export type ApiError = Extract<InferClientErrorUnion<ApiClient>, ORPCError<string, unknown>>;

/** What a call answers: its output, an error the contract declares for it, or another error. */
export type Result<T> = SafeResult<T, ApiError | Error>;

/** A call that failed: with an error the contract declares (`isDefined`), or another error. */
export type Failure = Extract<Result<unknown>, { readonly isSuccess: false }>;

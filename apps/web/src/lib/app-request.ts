/*
 * When another app, such as Claude, sends someone here to say yes, its request is in the address.
 * It has to survive signing in, also when that goes through Google.
 */

const KEY = "app-request";
const isRequest = (search: string) => {
  const params = new URLSearchParams(search);
  return params.has("client_id") && params.has("redirect_uri");
};

/** Called on the sign-in page. */
export function keepAppRequest() {
  if (isRequest(window.location.search)) sessionStorage.setItem(KEY, window.location.search);
  else sessionStorage.removeItem(KEY);
}
/** Where to go once someone is signed in: on with the request, or to their mail. */
export function afterSignIn(otherwise: string) {
  const search = sessionStorage.getItem(KEY);
  if (!search) return otherwise;
  sessionStorage.removeItem(KEY);
  const params = new URLSearchParams(search);
  // The proof was for the page that asked to sign in. The request itself starts again.
  for (const name of ["sig", "exp"]) params.delete(name);
  return `/api/auth/oauth2/authorize?${params}`;
}

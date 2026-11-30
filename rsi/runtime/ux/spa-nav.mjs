// spa-nav.mjs — wait for a route the console pushes, not for a document load.
//
// `page.waitForURL` resolves on a navigation lifecycle event. React Router
// changes the address with `history.pushState`, which fires no `load`, so a
// send that lands on `/tasks/<id>` can be on screen while waitForURL waits out
// its whole budget (the 2026-11-30 05:00 F4 walk comparison died there). The
// honest evidence is the address the app actually wrote: poll
// `location.pathname` in the page and return it once it matches.

export const TASK_ROUTE = /\/tasks\/[^/?#]+/;

export async function waitForTaskRoute(page, timeoutMs) {
  const budget = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 15000;
  try {
    await page.waitForFunction(
      () => /\/tasks\/[^/?#]+/.test(location.pathname),
      undefined,
      { timeout: budget, polling: 100 },
    );
  } catch (e) {
    throw new Error(`waiting for /tasks/<id> in location.pathname: ${budget}ms exceeded`);
  }
  return new URL(page.url()).pathname;
}

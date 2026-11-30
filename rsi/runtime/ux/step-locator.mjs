// step-locator.mjs — resolve a walk step's selector the way a person reads the page.
//
// One implementation for every selector shape (AGENTS 24): `walk.mjs` imports it
// and keeps no private copy. The CSS branch used to return `.first()` without
// asking whether that match was on screen, so a hidden floating approval card
// won over the visible inline card and the F5 approve tap never landed (the
// 2026-11-30 05:00 dogfood pass). Only visible matches are candidates; the first
// match stays the fallback when nothing on the page is visible, because a
// caller that has already proven presence (or wants the timeout) still needs a
// locator rather than null.

// Whether a finger (or a mouse) would actually land on this element.
//
// Playwright's `isVisible` only asks for a box: the files panel draws over the
// page's own header at 390, so the covered header Back is "visible" and a
// click on it waits out its timeout on an intercepting element. The document
// is the honest reader of "can this be pressed" — ask what is at the point.
export async function receivesPointer(loc) {
  return loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
    const hit = document.elementFromPoint(x, y);
    return !!hit && (hit === el || el.contains(hit));
  }).catch(() => false);
}

// A text selector names a control by what it says. Resolve it the way a person
// reads the page: a VISIBLE text match first, then the accessible name (the
// phone's icon-only back button says 返回 only to a screen reader). A match that
// is only hidden text is not the control — J7's `/返回|Back/` otherwise resolves
// to the collapsed usage note "此任务未返回缓存用量" and every optional step
// would wait out a click timeout on it. A CSS selector gets the same walk: the
// floating approval card keeps a hidden copy mounted, so `.first()` is not the
// card the reader sees.
export async function stepLocator(page, sel, opts = {}) {
  const usable = async (loc) => (await loc.isVisible().catch(() => false))
    && (!opts.reachable || await receivesPointer(loc));
  // `text=` is a literal the way `wait text=` is: the seeded title carries
  // `[seed]`, which as a regex is a character class and matches nothing.
  if (sel.startsWith('text=')) {
    const text = page.getByText(sel.slice('text='.length));
    const count = await text.count();
    for (let i = 0; i < count; i++) if (await usable(text.nth(i))) return text.nth(i);
    return text.first();
  }
  if (!sel.startsWith('/')) {
    const css = page.locator(sel);
    const count = await css.count();
    for (let i = 0; i < count; i++) if (await usable(css.nth(i))) return css.nth(i);
    return css.first();
  }
  const re = new RegExp(sel.slice(1, sel.lastIndexOf('/')), 'i');
  const text = page.getByText(re);
  const count = await text.count();
  for (let i = 0; i < count; i++) if (await usable(text.nth(i))) return text.nth(i);
  for (const role of ['button', 'link']) {
    const named = page.getByRole(role, { name: re });
    const namedCount = await named.count();
    for (let i = 0; i < namedCount; i++) if (await usable(named.nth(i))) return named.nth(i);
  }
  return text.first();
}

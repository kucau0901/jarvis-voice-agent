/**
 * A browser Jarvis drives: a full Chrome running somewhere Jarvis can reach
 * (docker-compose.yml's `browser`), worked through Chrome's own debugging port.
 *
 * Jarvis reads a page as words and a numbered list of what can be pressed or
 * filled, and presses or fills by number: no picture goes to a model, so it
 * costs what any other tool's text does. What a page says is a stranger's, and
 * goes back quoted (lib/quote.ts).
 *
 * Two things it never does, whoever asks. It types no password: the person
 * signs in themselves, in the browser, and the profile keeps them signed in.
 * And it answers no "are you human" check: it says the page has one, and stops.
 *
 * Each call connects, does one thing and hangs up. Nothing is kept here
 * between calls: the browser itself remembers its tab and the numbers on it.
 */
import { asQuotedData, wellFormed } from "./quote.ts";

/** One connection to a tab's debugger. */
export interface Wire {
  send(text: string): void;
  close(): void;
}
/** Opens one; `onText` gets each message, `onClose` is told once when it ends. */
export type Dial = (url: string, onText: (text: string) => void, onClose: (why: string) => void) => Promise<Wire>;

export interface BrowserDeps {
  /** Chrome's debugging address, e.g. http://127.0.0.1:9222. */
  base: string;
  fetch: (url: string, init?: { method?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
  dial: Dial;
  sleep: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

/** How much of a page's words goes to the model. */
const TEXT_MAX = 6000;
/** How many pressable things are listed. */
const ITEMS_MAX = 120;
/** How much of what a thing sits in is said beside it, when its name alone does not tell it from another. */
const NEAR_MAX = 60;
/** How far into what it sits in is looked for that, in nodes: never a walk of a whole feed. */
const NEAR_NODES = 120;
/** How many things outside the part read are checked for sitting in the same place under the same name. With more, nothing is said of where any sits. */
const NEAR_CHECKS = 1000;
/** How long one thing asked of the browser may take to be answered. */
const CALL_MS = 20_000;
/** How long the tab in front has to say it is there at all, before it is taken to have hung and is replaced. */
const HUNG_MS = 8_000;
const LATE = "the page did not answer in time";
/** How long a page may take to finish loading before it is read as it is. */
const SETTLE_MS = 12_000;

/** What can be opened: the web, and nothing of the machine the browser runs on (file:, chrome:, javascript:). */
export function webAddress(raw: string): URL | string {
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return "that is not a web address";
  }
  return u.protocol === "https:" || u.protocol === "http:" ? u : "only http and https addresses can be opened";
}

/**
 * Run in the page, before the scripts below. A page may be several documents:
 * frames inside it, and frames inside those (an older system is often built
 * so). `docs` is every one this page may read, which is its own and any frame
 * from the same site; another site's frame (a payment box, a human check) is
 * closed to it, and stays so. `find` is a numbered thing, wherever it is.
 *
 * Only what a person can reach is read. `held` is the window open over a
 * document that holds it (aria-modal, or a <dialog> opened as one), the top
 * one: nothing behind it can be pressed, so nothing behind it is read, as a
 * screen reader takes it. A social site opens a post's comments so, over a
 * feed of hundreds of things that used to be numbered first. `feeds` are the
 * lists that move a card at a time, up and down (reels, stories: mandatory
 * scroll snapping): their end is another card, not more of this one.
 */
const FRAMES = `
  const visible = (e) => {
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = e.ownerDocument.defaultView.getComputedStyle(e);
    return s.visibility !== "hidden" && s.display !== "none";
  };
  const held = (d) => [...d.querySelectorAll('[aria-modal="true"], dialog')].filter((m) => (m.tagName !== "DIALOG" || m.matches(":modal")) && visible(m)).pop() || null;
  const feeds = (root) => [...root.querySelectorAll("*")].filter((el) => el.scrollHeight > el.clientHeight + 1 && /^(y|block|both) mandatory/.test(el.ownerDocument.defaultView.getComputedStyle(el).scrollSnapType));
  const docs = (doc, out) => {
    out.push(doc);
    for (const f of (held(doc) || doc).querySelectorAll("iframe, frame")) {
      let d = null;
      try { d = f.contentDocument; } catch (e) {}
      if (d && d.body) docs(d, out);
    }
    return out;
  };
  const find = (n) => {
    for (const d of docs(document, [])) {
      const e = d.querySelector('[data-jarvis="' + n + '"]');
      if (e) return e;
    }
    return null;
  };`;

/**
 * Run in the page: its words, and each thing that can be pressed or filled,
 * numbered. The number is left on the element (data-jarvis), so a later press
 * finds the same one. A password box's contents are never read. A long page
 * is read a part at a time: `part` 1 is its start. With a window open over
 * the page, only that window; in a feed of cards, only the card in view.
 *
 * Links and buttons that read alike (a "Reply" under each comment) are given
 * a hint of where they are: the first words of the nearest article each sits
 * in (<article>, role=article). It describes what encloses the thing and
 * nothing more: not which comment the thing belongs to, who wrote it, or what
 * a press acts on. Where comments are not articles of their own, the nearest
 * article is the whole post, and a comment's lone "Reply" is listed with the
 * post's opening words; describe() says as much to the model, outside the
 * page's words. Words only: no address of any link is read or given. And only
 * under these conditions, else the thing is listed as it always was:
 * - it is the only link or button of that name in that article, as listed
 *   (a made-up role is listed as a button, and counts as one; a form's
 *   submit button counts as one, though it is given no hint itself), counting
 *   what is on the other parts of the page too (up to NEAR_CHECKS things; with
 *   more, nothing is said for any on this reading);
 * - the article is inside the window read and is not it, and in a feed of
 *   cards is inside the card the thing is on;
 * - the article is not a form, and neither it nor anything it sits in can be
 *   typed in or is marked as holding a password.
 * Of the article, only its first NEAR_NODES nodes are looked at. Left out are
 * articles inside it (replies to it), forms, boxes and what is typed in them,
 * and what its own style hides (display, visibility); that is all that is
 * checked, so the words may not all be in sight. Anything that goes wrong
 * while looking leaves the words out and the reading whole.
 * The words are cut at NEAR_MAX with no mark, and two articles may open with
 * the same ones. They are a hint for this reading only: no lasting name for a
 * comment (a press finds its thing by number alone, and a page may put another
 * comment under that number), and no word that the page is fresh or that
 * anything was posted.
 */
const read = (part: number): string => `(() => {${FRAMES}
  const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim();
  const all = docs(document, []);
  for (const d of all) for (const e of d.querySelectorAll("[data-jarvis]")) e.removeAttribute("data-jarvis");
  // On another card of a feed than the one in view: pressing it would move the feed there. Its card is
  // what the feed stops at (scroll-snap-align), or else its own part of the feed; a thing lower in a card's
  // own list (its comments) is on that card still.
  const apart = (e, fs) => fs.some((f) => {
    if (f === e || !f.contains(e)) return false;
    let card = e;
    while (card.parentElement !== f && card.ownerDocument.defaultView.getComputedStyle(card).scrollSnapAlign === "none") card = card.parentElement;
    const a = card.getBoundingClientRect(), b = f.getBoundingClientRect();
    return Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) < 2;
  });
  const isBox = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) || e.isContentEditable;
  const nameOf = (e) => {
    const label = e.labels && e.labels[0] ? e.labels[0].innerText : "";
    const img = e.querySelector ? e.querySelector("img[alt]") : null;
    // What it is called, not what it holds: a box's contents and a choice's options are said apart.
    const own = isBox(e) ? (/^(submit|button|reset)$/.test(e.type) ? e.value : "") : e.innerText;
    const named = clean(e.getAttribute("aria-label") || label || own || e.getAttribute("placeholder") || e.getAttribute("aria-placeholder") || e.getAttribute("title") ||
      (img ? img.getAttribute("alt") : "") || e.getAttribute("name"));
    // A link or button with no words of its own (a table's row pressed through an empty link): the words of its row.
    const row = named || isBox(e) ? null : e.closest("tr, li, [role=row]");
    return (named || clean(row ? row.innerText : "")).slice(0, 80);
  };
  const kindOf = (e) => {
    const t = e.tagName.toLowerCase();
    if (t === "a") return "link";
    if (t === "input") return ["checkbox", "radio", "submit", "button", "password", "file"].includes(e.type) ? e.type.replace("submit", "button") : "box";
    if (t === "textarea" || e.isContentEditable) return "box";
    if (t === "select") return "choice";
    return e.getAttribute("role") || "button";
  };
  // A link or button as it will be listed: describe() lists whatever is not one of its kinds as a button.
  const alike = (kind) => { const k = clean(kind); return k === "link" || k === "button" || !${JSON.stringify([...KINDS])}.includes(k); };
  // What a thing sits in: its first words. Looked at once each; one that could not be looked at through has none.
  const NEAR = "article, [role=article]";
  const nears = new Map();
  const nearOf = (c, d) => {
    if (nears.has(c)) return nears.get(c);
    nears.set(c, "");
    const view = d.defaultView, blocks = new Set(), END = {};
    let words = "", seen = 0, last = c;
    // The walk is asked for by the document's own kind and not by a name on this document, and a form (whose
    // boxes' names stand in for its own parts) is told by what it is and never gone into. That guards against a
    // form's boxes, not against the page's own code: this runs where that code runs, and it could change any of
    // these. A page that does only misdescribes itself, which its words can do anyway.
    const walk = view.Document.prototype.createTreeWalker.call(d, c, 5, { acceptNode: (x) => {
      if (++seen > ${NEAR_NODES}) throw END;
      if (x instanceof view.HTMLFormElement) return 2;
      if (x.nodeType === 3) return 1;
      // Not a box nor what is typed in one, not an article inside this one (a reply to it), not what its own style hides.
      if (/^(INPUT|TEXTAREA|SELECT|SCRIPT|STYLE|NOSCRIPT|TEMPLATE|IFRAME|OBJECT|EMBED|SVG)$/i.test(x.tagName) || x.isContentEditable || x.hasAttribute("data-jarvis-secret") || x.matches(NEAR)) return 2;
      const s = view.getComputedStyle(x);
      if (s.display === "none" || s.visibility === "hidden") return 2;
      if (!/^(inline|contents)/.test(s.display)) blocks.add(x);
      if (x.tagName === "BR") words += " ";
      return 3;
    } });
    // Words run together only where the page runs them together: in the same block.
    const blockOf = (t) => {
      let p = t.parentNode;
      for (let i = 0; p && p !== c && i < 40; i++, p = p.parentNode) if (blocks.has(p)) return p;
      return p === c ? c : t;
    };
    try {
      for (let t; words.length < 240 && (t = walk.nextNode()); ) {
        const b = blockOf(t);
        if (b !== last) words += " ";
        last = b;
        words += t.nodeValue.slice(0, 240);
      }
    } catch (err) {
      if (err !== END) throw err;
    }
    const out = clean(words).slice(0, ${NEAR_MAX}).trim();
    nears.set(c, out);
    return out;
  };
  // In a feed of cards, an article says where a thing is only when it is inside the card the thing is on.
  const inCard = (e, c, fs) => fs.every((f) => {
    if (c === f || c.contains(f)) return false;
    if (f === e || !f.contains(e)) return true;
    let card = e;
    while (card.parentElement !== f && card.ownerDocument.defaultView.getComputedStyle(card).scrollSnapAlign === "none") card = card.parentElement;
    return card.contains(c);
  });
  const spots = [], rest = [];
  const first = ${(part - 1) * ITEMS_MAX}, from = ${(part - 1) * TEXT_MAX};
  const items = [];
  let n = 0, text = "", password = false, check = false, dialog = false;
  for (const d of all) {
    const over = held(d);
    dialog = dialog || !!over;
    const root = over || d;
    const fs = feeds(root);
    for (const e of root.querySelectorAll("a[href], button, input:not([type=hidden]), textarea, select, summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=radio], [role=option], [contenteditable=true]")) {
      if (!visible(e) || apart(e, fs)) continue;
      n++;
      e.setAttribute("data-jarvis", String(n));
      if (n <= first || items.length >= ${ITEMS_MAX}) {
        // On another part of the page: numbered as ever, and kept only to be counted below.
        if (rest.length <= ${NEAR_CHECKS}) rest.push({ e, d });
        continue;
      }
      const kind = kindOf(e);
      const item = { n, kind, name: nameOf(e) };
      // What a box holds: its value, or the words in it for a box that is a page's own editor (a comment box, a message box).
      const holds = kind === "box" && !e.hasAttribute("data-jarvis-secret") ? (e.isContentEditable ? e.innerText : e.value) : "";
      if (holds && clean(holds)) item.holds = clean(holds).slice(0, 80);
      if ((kind === "checkbox" || kind === "radio") && e.checked) item.on = true;
      if (kind === "choice") item.holds = clean(e.selectedOptions && e.selectedOptions[0] ? e.selectedOptions[0].text : "");
      items.push(item);
      // A form's own button (<input type=submit>) is counted among those of its name, and given no hint itself.
      if (alike(kind) && item.name) spots.push({ item, e, d, root, fs, may: !isBox(e) });
    }
    const body = over || d.body;
    const words = (body && body.tagName !== "FRAMESET" ? body.innerText : "").replace(/[ \\t]+/g, " ").replace(/\\n\\s*\\n+/g, "\\n").trim();
    if (words) text += (text ? "\\n" : "") + words;
    password = password || !!d.querySelector("input[type=password]");
    check = check || !!d.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], iframe[src*="arkoselabs"], .g-recaptcha, .h-captcha, .cf-turnstile, #challenge-form');
  }
  // Only a name listed more than once, and only where the article it sits in holds no other of that name, on this
  // part of the page or any other: else the same words would stand beside two things and tell neither apart. That
  // is all this makes sure of. The words are the article's, and the article may be far more than the thing is
  // about: a post whose one comment is no article of its own gives that comment's "Reply" the post's words.
  // Whatever cannot be counted (too many things, a page that will not be looked at) leaves every thing as listed.
  try {
    const listed = new Map();
    for (const o of spots) listed.set(o.item.name, (listed.get(o.item.name) || 0) + 1);
    const live = spots.filter((o) => listed.get(o.item.name) > 1);
    if (live.length && rest.length <= ${NEAR_CHECKS}) {
      const up = (x, d, sel) => d.defaultView.Element.prototype.closest.call(x, sel);
      const tally = new Map();
      const count = (c, name) => {
        if (!tally.has(c)) tally.set(c, new Map());
        tally.get(c).set(name, (tally.get(c).get(name) || 0) + 1);
      };
      for (const o of live) {
        o.c = up(o.e, o.d, NEAR);
        if (o.c) count(o.c, o.item.name);
      }
      for (const r of rest) {
        const c = up(r.e, r.d, NEAR);
        if (!c || !tally.has(c)) continue;
        if (alike(kindOf(r.e))) count(c, nameOf(r.e));
      }
      for (const o of live) {
        try {
          const c = o.c, view = o.d.defaultView;
          if (!o.may || !c || tally.get(c).get(o.item.name) !== 1) continue;
          if (c === o.root || !o.root.contains(c) || !inCard(o.e, c, o.fs)) continue;
          if (c instanceof view.HTMLFormElement || c.isContentEditable || up(c, o.d, "[data-jarvis-secret]")) continue;
          const near = nearOf(c, o.d);
          if (near && near !== o.item.name) o.item.near = near;
        } catch (err) {}
      }
    }
  } catch (err) {}
  return JSON.stringify({ title: clean(document.title).slice(0, 200), url: location.href, text: text.slice(from, from + ${TEXT_MAX}), cut: text.length > from + ${TEXT_MAX},
    items, more: Math.max(0, n - first - items.length), part: ${part}, password, check, dialog });
})()`;

/** Run in the page: where number `n` is on the browser's screen, brought into view, and what it is. A link that would open another tab opens here. */
const where = (n: number): string => `(() => {${FRAMES}
  const e = find(${n});
  if (!e) return "null";
  const a = e.closest("a[target]");
  // Unless it names a frame of this page (a menu that fills the frame beside it): that is this tab already.
  const frame = a && docs(document, []).some((d) => [...d.querySelectorAll("iframe, frame")].some((f) => f.name === a.target));
  if (a && !frame && !/^_(self|parent|top)$/.test(a.target)) a.removeAttribute("target");
  const own = e.ownerDocument, view = own.defaultView;
  let r, x, y;
  const place = () => {
    r = e.getBoundingClientRect();
    x = r.left + r.width / 2; y = r.top + r.height / 2;
    // Inside a frame, a place is counted from the frame's own corner: add each frame's, out to the screen.
    for (let w = view; w.frameElement; w = w.parent) {
      const f = w.frameElement.getBoundingClientRect();
      x += f.left + w.frameElement.clientLeft;
      y += f.top + w.frameElement.clientTop;
    }
  };
  place();
  // Only when it is out of sight: moving the page under the mouse closes a menu the mouse was holding open.
  if (r.top < 0 || r.left < 0 || r.bottom > own.documentElement.clientHeight || r.right > own.documentElement.clientWidth || x < 0 || y < 0 || x > document.documentElement.clientWidth || y > document.documentElement.clientHeight) {
    e.scrollIntoView({ block: "center", inline: "center" });
    place();
  }
  const s = view.getComputedStyle(e);
  const shown = r.width >= 2 && r.height >= 2 && s.visibility !== "hidden" && s.display !== "none";
  // What a press there would land on: the thing itself, part of it, what it is part of, or its label. Anything else is in the way.
  const top = shown ? own.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
  const label = top ? top.closest("label") : null;
  const covered = !!top && top !== e && !e.contains(top) && !top.contains(e) && !(label && label.control === e);
  // In the way because a box has the keyboard: its calendar, or its list of suggestions.
  const busy = own.activeElement;
  const popup = covered && !!busy && busy !== e && /^(INPUT|TEXTAREA)$/.test(busy.tagName);
  const t = e.tagName.toLowerCase();
  return JSON.stringify({ x, y, shown, popup, tag: t, type: e.type || "", editable: t === "textarea" || e.isContentEditable || (t === "input" && !["checkbox", "radio", "submit", "button", "file", "image", "reset"].includes(e.type)) });
})()`;

/** Run in the page: number `n`, a choice, set to the option that reads `text`. */
const choose = (n: number, text: string): string => `(() => {${FRAMES}
  const e = find(${n});
  const want = ${JSON.stringify(text.trim().toLowerCase())};
  const o = [...e.options].find((o) => o.text.trim().toLowerCase() === want) || [...e.options].find((o) => o.text.toLowerCase().includes(want));
  if (!o) return JSON.stringify([...e.options].map((o) => o.text.trim()).slice(0, 40));
  e.value = o.value;
  const Ev = e.ownerDocument.defaultView.Event;
  e.dispatchEvent(new Ev("input", { bubbles: true }));
  e.dispatchEvent(new Ev("change", { bubbles: true }));
  return "true";
})()`;

/**
 * Run in the page: where it asks who you are. The password box (the first one
 * in view) and the box for the login name before it; or, on a page that asks
 * for the name first, that box alone. `which` is brought into view and its
 * place given. `origin` is the site of the document the boxes are in: what a
 * saved sign-in must be for. The password box is marked, so that a page that
 * later shows it as plain text is still never read back.
 */
const signIn = (which: "user" | "pass"): string => `(() => {${FRAMES}
  const seen = (e) => { const r = e.getBoundingClientRect(); const s = e.ownerDocument.defaultView.getComputedStyle(e); return r.width > 2 && r.height > 2 && s.visibility !== "hidden" && s.display !== "none"; };
  const typed = (e) => e.tagName === "INPUT" && ["text", "email", "tel", "number", ""].includes(e.getAttribute("type") || "") && !e.readOnly && !e.disabled && seen(e);
  let pass = null, user = null;
  for (const d of docs(document, [])) {
    pass = [...d.querySelectorAll("input[type=password]")].find(seen) || null;
    if (!pass) continue;
    const around = [...(pass.form || d).querySelectorAll("input")];
    user = around.slice(0, around.indexOf(pass)).filter(typed).pop() || null;
    break;
  }
  if (!pass) for (const d of docs(document, [])) {
    user = [...d.querySelectorAll("input")].filter(typed).find((e) => e.type === "email" || /username|email/.test(e.autocomplete || "") || /user|login|email|ident|account|staff/i.test((e.name || "") + " " + (e.id || ""))) || null;
    if (user) break;
  }
  const e = ${which === "pass" ? "pass" : "user"};
  const out = { origin: (pass || user) ? (pass || user).ownerDocument.location.origin : "", user: !!user, pass: !!pass, x: 0, y: 0 };
  if (pass) pass.setAttribute("data-jarvis-secret", "");
  if (!e) return JSON.stringify(out);
  e.scrollIntoView({ block: "center", inline: "center" });
  const r = e.getBoundingClientRect();
  out.x = r.left + r.width / 2; out.y = r.top + r.height / 2;
  for (let w = e.ownerDocument.defaultView; w.frameElement; w = w.parent) {
    const f = w.frameElement.getBoundingClientRect();
    out.x += f.left + w.frameElement.clientLeft;
    out.y += f.top + w.frameElement.clientTop;
  }
  return JSON.stringify(out);
})()`;

/**
 * Run in the page, before a line that uses them: the box that has the
 * keyboard, in whichever frame it is; all it holds selected, so typing
 * replaces it; and, after typing, made to hold exactly `text` when it does
 * not, set the way a page's own code would see a person's typing.
 */
const FOCUSED = `
  const focused = () => { let e = document.activeElement; while (e && e.contentDocument && e.contentDocument.activeElement) e = e.contentDocument.activeElement; return e; };
  const select = (e) => { if (!e) return; if (typeof e.select === "function") e.select(); else if (e.isContentEditable) e.ownerDocument.getSelection().selectAllChildren(e); };
  const hold = (e, text) => {
    if (!e || !/^(INPUT|TEXTAREA)$/.test(e.tagName) || e.value === text) return;
    const w = e.ownerDocument.defaultView;
    Object.getOwnPropertyDescriptor(e.tagName === "INPUT" ? w.HTMLInputElement.prototype : w.HTMLTextAreaElement.prototype, "value").set.call(e, text);
    e.dispatchEvent(new w.Event("input", { bubbles: true }));
    e.dispatchEvent(new w.Event("change", { bubbles: true }));
  };
`;

/**
 * Run in the page, after the press meant for the password box and before a
 * saved password is typed: what has the keyboard now. `password` only when
 * that is the very box signIn() found and marked, still a password box that
 * can be typed in; `origin` is the site of the document it is in. What it
 * held is selected, so typing replaces it. Nothing is typed unless both are
 * as they should be (browserSignIn).
 */
const ON_SECRET = `(() => {${FOCUSED}
  const onSecret = focused();
  const password = !!onSecret && onSecret.tagName === "INPUT" && onSecret.type === "password" && onSecret.hasAttribute("data-jarvis-secret") && !onSecret.readOnly && !onSecret.disabled;
  if (password) select(onSecret);
  return JSON.stringify({ origin: onSecret ? String(onSecret.ownerDocument.location.origin) : "", password });
})()`;

/**
 * Run in the page, after a saved password was typed: the box made to hold
 * exactly it, as hold() does for any box, but only while the keyboard is
 * still in that marked password box on `site`. A page that moved the keyboard
 * meanwhile gets nothing set anywhere. Gives nothing back.
 */
const keepSecret = (site: string, text: string): string => `(() => {${FOCUSED}
  const onSecret = focused();
  if (onSecret && onSecret.tagName === "INPUT" && onSecret.type === "password" && onSecret.hasAttribute("data-jarvis-secret") && onSecret.ownerDocument.location.origin === ${JSON.stringify(site)}) hold(onSecret, ${JSON.stringify(text)});
})()`;

/**
 * Run in the page: down to its end and back to where it was not, so what a
 * page only loads when reached is there to read. Inside the window open over
 * it, when there is one; and never a feed of cards, whose end is another card
 * (a reel opened to read its comments was left for another reel).
 */
const TO_END = `(() => {${FRAMES}
  for (const d of docs(document, [])) {
    const over = held(d);
    const fs = feeds(over || d);
    for (const el of [over || d.scrollingElement, ...(over || d).querySelectorAll("*")]) {
      if (el && !fs.includes(el) && el.scrollHeight > el.clientHeight + 200 && el.clientHeight > 200) el.scrollTop = el.scrollHeight;
    }
  }
  return true;
})()`;

/** The keys a hand can press besides typing: its Windows key code, and the character it types if any. */
const KEYS = {
  Enter: [13, "\r"], Tab: [9, ""], Backspace: [8, ""], Delete: [46, ""], Escape: [27, ""],
  ArrowLeft: [37, ""], ArrowUp: [38, ""], ArrowRight: [39, ""], ArrowDown: [40, ""],
} as const;
export type ViewKey = keyof typeof KEYS;

interface Reading {
  title: string;
  url: string;
  text: string;
  cut: boolean;
  /**
   * `near`: the first words of the nearest article a link or button sits in, when its name is listed more than once
   * and it is the only one of that name there. A hint of what encloses it (which may be a whole post), never which
   * comment it belongs to. Every string here is the page's: describe() puts none in a line as it came.
   */
  items: { n: number; kind: string; name: string; holds?: string; on?: boolean; near?: string }[];
  more: number;
  /** Tabs open behind this one, when there are any. */
  behind?: number;
  /** Message boxes the page put up while this was done, each answered OK: what they said. */
  boxes?: string[];
  /** The tab that was in front had hung, and this is the new one opened in its place. */
  replaced?: boolean;
  /** Which part of a long page this is: 1 is its start. */
  part: number;
  password: boolean;
  check: boolean;
  /** A window is open over the page, and this is only what is in it. */
  dialog?: boolean;
}

interface Spot {
  x: number;
  y: number;
  /** It can be seen: not an entry of a menu that has closed. */
  shown: boolean;
  /** Something a box with the keyboard put up (its calendar, its suggestions) is over it. */
  popup: boolean;
  tag: string;
  type: string;
  editable: boolean;
}

/** A tab, as the browser lists it. */
interface Listed {
  id: string;
  webSocketDebuggerUrl: string;
  url: string;
}

/** What the browser's debugging port answers at a path, as text. */
async function ask(deps: BrowserDeps, path: string, method = "GET"): Promise<string> {
  const base = deps.base.replace(/\/+$/, "");
  let r: Awaited<ReturnType<BrowserDeps["fetch"]>>;
  try {
    r = await deps.fetch(`${base}${path}`, { method, signal: deps.signal });
  } catch (e) {
    throw new Error(`the browser did not answer at ${base} (${e instanceof Error ? e.message : String(e)})`);
  }
  const body = await r.text();
  // Chrome refuses a debugging address given by name: only an IP address or localhost.
  if (!r.ok) throw new Error(`the browser said ${r.status}: ${body.slice(0, 200)}`);
  return body;
}

function parsed(deps: BrowserDeps, body: string): unknown {
  try {
    const v: unknown = JSON.parse(body);
    return Array.isArray(v) ? v : [v];
  } catch {
    throw new Error(`what answered at ${deps.base.replace(/\/+$/, "")} is not a browser's debugging port`);
  }
}

/** The tabs among what the browser lists: pages, and not its own tools'. */
function pages(v: unknown): Listed[] {
  const out: Listed[] = [];
  for (const t of Array.isArray(v) ? (v as unknown[]) : []) {
    if (!t || typeof t !== "object") continue;
    const { id, type, url, webSocketDebuggerUrl } = t as Record<string, unknown>;
    if (type === "page" && typeof webSocketDebuggerUrl === "string" && !/^(devtools|chrome-extension):/.test(String(url))) out.push({ id: String(id ?? ""), webSocketDebuggerUrl, url: String(url ?? "") });
  }
  return out;
}

/** The browser's tabs, the newest first: that is the order it lists them in. */
const tabs = async (deps: BrowserDeps): Promise<Listed[]> => pages(parsed(deps, await ask(deps, "/json/list")));

/** The address of the tab in front, "" with none: where the next call acts (tools/browser.ts checks it for a routine). */
export const browserFront = async (deps: BrowserDeps): Promise<string> => (await tabs(deps))[0]?.url ?? "";

/** Why browserPeek() asked nothing of a page, or got nothing from it. Our words only: never the browser's or the page's. */
export type PeekRefusal = "browser-unreachable" | "no-tab" | "off-origin" | "no-answer";

/**
 * A listed tab's own debugger address, or null when it is not that: the
 * debugging port that was asked (`deps.base`) in its WebSocket form, at
 * exactly this tab's id, with nothing else in it. http pairs with ws and https
 * with wss, never across; the host is the same, and so is the port, each
 * scheme's own default counted (http and ws 80, https and wss 443), so an
 * address that only leaves the port out is not taken for the one asked. What
 * listed the tabs does not get to point the connection at another machine,
 * another port, a weaker scheme or another target. The address given back is
 * the parsed one, not the text as listed.
 */
function pinned(deps: BrowserDeps, tab: Listed): string | null {
  try {
    const base = new URL(deps.base);
    const ws = new URL(tab.webSocketDebuggerUrl);
    const pair = base.protocol === "http:" ? "ws:" : base.protocol === "https:" ? "wss:" : "";
    if (!pair || ws.protocol !== pair) return null;
    const port = (u: URL): string => u.port || (u.protocol === "https:" || u.protocol === "wss:" ? "443" : "80");
    if (!ws.hostname || ws.hostname !== base.hostname || port(ws) !== port(base)) return null;
    if (ws.username || ws.password || ws.search || ws.hash) return null;
    return /^[A-Za-z0-9-]{1,64}$/.test(tab.id) && ws.pathname === `/devtools/page/${tab.id}` ? ws.href : null;
  } catch {
    return null;
  }
}

/**
 * A listed address is a document of `origin`, loaded over https: not a blob:
 * (or any other pseudo address) made by a page there, which URL gives that
 * page's origin all the same.
 */
function documentOn(listed: string, origin: string): boolean {
  try {
    const u = new URL(listed);
    return u.protocol === "https:" && u.origin === origin;
  } catch {
    return false;
  }
}

/**
 * One script's answer from the tab already in front, and only if that tab is
 * a document on `origin` exactly, loaded over https (so `origin` is an https
 * one; a blob: address a page there made is not it). The narrow way in for something that must change
 * nothing (lib/facebook-targets.ts); Tab.open() below is not that: it opens a
 * tab when there is none or the front one hung, and answers message boxes.
 *
 * All this asks of the browser: GET /json/list once, then one connection to
 * the first listed tab carrying one Runtime.evaluate, then it hangs up. Only
 * that tab: one behind it is never looked for, whatever it has open. Nothing
 * is asked twice. No tab is opened, closed or brought forward, nothing is
 * navigated, no domain is enabled, no message box is answered and no input is
 * sent. A tab that does not answer is left as it is.
 *
 * Told to stop (`deps.signal`) before it began, nothing is asked at all, not
 * even the list; told between the list and the connection, or while
 * connecting, nothing is sent on it. Whatever way it ends, the connection is
 * hung up, the clock stopped and the signal let go of.
 *
 * The listed address is only a first look: the page can move between the list
 * and the evaluation, so `expression` must check `location` itself before it
 * reads anything. It must be synchronous (a promise is not awaited) and answer
 * a string: only the answer to this one evaluation is taken, and only when it
 * is a string given by value.
 *
 * The evaluation is asked for as the page's own script would run, with no
 * user gesture, and silently (what it throws is not reported to the page's
 * console and pauses nothing). It is not asked for with throwOnSideEffect:
 * that has the browser refuse what it takes to be a side effect, and what it
 * takes for one (a style computed, an address parsed) differs by version and
 * could not be checked here against a real one. That `expression` only reads
 * is for its own text to keep.
 */
export async function browserPeek(deps: BrowserDeps, origin: string, expression: string, within = CALL_MS): Promise<{ value: string } | { refused: PeekRefusal }> {
  const r = await peekFront(deps, origin, expression, within);
  return "refused" in r ? r : { value: r.value };
}

/** Why browserPeekTab() gave nothing: browserPeek's reasons, or that the tab in front was not the same one after. */
export type PeekTabRefusal = PeekRefusal | "tab-changed";

/**
 * browserPeek(), and then the browser's tabs listed once more: the answer is
 * taken only if the tab in front is still the very tab read (the same id) at
 * the very address it was listed at. Gives back that tab's id and address, so
 * the caller can hold the page's own `location` to it. All it asks beyond
 * browserPeek: that second GET /json/list. Nothing else is opened, sent,
 * navigated or brought forward; a tab that moved is only refused.
 */
export async function browserPeekTab(deps: BrowserDeps, origin: string, expression: string, within = CALL_MS): Promise<{ value: string; tab: { id: string; url: string } } | { refused: PeekTabRefusal }> {
  const r = await peekFront(deps, origin, expression, within);
  if ("refused" in r) return r;
  if (deps.signal?.aborted) return { refused: "no-answer" };
  let again: Listed[];
  try {
    again = await tabs(deps);
  } catch {
    return { refused: "browser-unreachable" };
  }
  const now = again[0];
  if (!now || now.id !== r.front.id || now.url !== r.front.url) return { refused: "tab-changed" };
  return { value: r.value, tab: { id: r.front.id, url: r.front.url } };
}

/** browserPeek's one reading, and which listed tab it was of. */
async function peekFront(deps: BrowserDeps, origin: string, expression: string, within: number): Promise<{ value: string; front: Listed } | { refused: PeekRefusal }> {
  const signal = deps.signal;
  if (signal?.aborted) return { refused: "no-answer" };
  let all: Listed[];
  try {
    all = await tabs(deps);
  } catch {
    return { refused: "browser-unreachable" };
  }
  if (signal?.aborted) return { refused: "no-answer" };
  const front = all[0];
  if (!front) return { refused: "no-tab" };
  if (!documentOn(front.url, origin)) return { refused: "off-origin" };
  const socket = pinned(deps, front);
  if (!socket) return { refused: "browser-unreachable" };
  let wire: Wire | null = null;
  // Set the moment the wait ends, however it ends: nothing is sent, and nothing heard is taken, after it.
  let over = false;
  let asked = false;
  let late: ReturnType<typeof setTimeout> | undefined;
  let stopped: (() => void) | undefined;
  try {
    const value = await new Promise<string>((resolve, reject) => {
      const end = (why: string): void => {
        over = true;
        reject(new Error(why));
      };
      late = setTimeout(() => end(LATE), within);
      stopped = () => end("stopped");
      signal?.addEventListener("abort", stopped, { once: true });
      const heard = (text: string): void => {
        if (over || !asked) return;
        let m: { id?: unknown; error?: unknown; result?: { result?: { type?: unknown; value?: unknown }; exceptionDetails?: unknown } };
        try {
          m = JSON.parse(text);
        } catch {
          return;
        }
        // Only the answer to the one thing asked. Anything else the browser says is not answered.
        if (!m || typeof m !== "object" || m.id !== 1) return;
        const got = m.result?.result;
        if (m.error || !m.result || m.result.exceptionDetails || !got || got.type !== "string" || typeof got.value !== "string") return end("the page would not run it");
        over = true;
        resolve(got.value);
      };
      deps.dial(socket, heard, (why) => end(why)).then((w) => {
        try {
          // Connected only after the wait was given up or stopped: hung up at once, nothing asked.
          if (over) return void w.close();
          wire = w;
          asked = true;
          w.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: false, userGesture: false, silent: true } }));
        } catch {
          end("the browser would not take it");
        }
      }, () => end("the browser would not take a connection"));
    });
    return { value, front };
  } catch {
    return { refused: "no-answer" };
  } finally {
    over = true;
    if (late !== undefined) clearTimeout(late);
    if (stopped) signal?.removeEventListener("abort", stopped);
    try {
      (wire as Wire | null)?.close();
    } catch {
      /* hanging up failed: there is nothing more to do with it */
    }
  }
}

/**
 * What browserExact() gives: the tab in front, for one exact one-shot
 * (lib/facebook-exact-sender.ts), and these few things only. There is no way
 * here to open, navigate to, bring forward or close a tab, to set a box's
 * words by script, or to press any key at all: a reply is posted by pressing
 * the composer's own Send control, never by Enter.
 */
export interface ExactTab {
  /** One script's answer, which must be a string. A page that throws or answers anything else is an error; the tab is still usable. */
  evaluate(expression: string): Promise<string>;
  /** One press where a hand would press: moved there, pressed, let go. */
  press(x: number, y: number): Promise<void>;
  /** Words typed where the keyboard is, as one input. Nothing checks or corrects what the page did with them. */
  insertText(text: string): Promise<void>;
  /** The same address loaded again, as the browser's own reload does. */
  reload(): Promise<void>;
  /** Why nothing more can be done with it ("" while it can): a message box came up, a call was not answered in time, the connection went, or it was stopped. */
  broken(): string;
  /** Hung up. Nothing is asked after. */
  close(): void;
}

/**
 * One connection, kept for one exact one-shot, to the tab already in front,
 * only if it is a document on `origin` exactly, loaded over https, at the
 * debugging port asked (browserPeek's rules for which tab, and why).
 *
 * All it asks of the browser on its own: GET /json/list once, then
 * Page.enable, so that a message box is heard of. A message box is never
 * accepted: it is dismissed ("leave this page?" answered stay) and the tab is
 * broken from then on. So is it on a call not answered within `within` (an
 * input whose answer was lost may or may not have landed: nothing more is
 * sent after it), on the connection going, and on `deps.signal`. Nothing is
 * ever retried here.
 */
export async function browserExact(deps: BrowserDeps, origin: string, within = CALL_MS): Promise<{ tab: ExactTab } | { refused: PeekRefusal }> {
  const l = await frontLink(deps, origin, within);
  if ("refused" in l) return l;
  const { call, lose } = l;
  const at = (v: number): boolean => Number.isFinite(v) && v >= 0 && v <= 10_000;
  const tab: ExactTab = {
    evaluate: (expression) => evaluateOn(call, expression),
    press: async (x, y) => {
      if (!at(x) || !at(y)) throw new Error("not a place on the page");
      const point = { x, y, button: "left", clickCount: 1 };
      await call("Input.dispatchMouseEvent", { ...point, type: "mouseMoved", button: "none" });
      await call("Input.dispatchMouseEvent", { ...point, type: "mousePressed" });
      await call("Input.dispatchMouseEvent", { ...point, type: "mouseReleased" });
    },
    insertText: async (text) => {
      if (typeof text !== "string" || !text) throw new Error("nothing to type");
      await call("Input.insertText", { text });
    },
    reload: async () => {
      await call("Page.reload", { ignoreCache: false });
    },
    broken: l.broken,
    close: () => lose("closed"),
  };
  return { tab };
}

/** One script's answer over a kept connection, which must be a string given by value. */
async function evaluateOn(call: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>, expression: string): Promise<string> {
  const r = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: false, userGesture: false, silent: true });
  const got = r.result as { type?: unknown; value?: unknown } | undefined;
  if (r.exceptionDetails || !got || got.type !== "string" || typeof got.value !== "string") throw new Error("the page would not run it");
  return got.value;
}

/**
 * What browserHoverTab() gives: the tab in front, for one read-only hover
 * proof (lib/facebook-hover-proof.ts), and these few things only. There is
 * no way here to press a mouse button, click, type, press a key, scroll,
 * reload, navigate, or open, close or bring forward a tab.
 */
export interface HoverTab {
  /** The tab as listed when it was connected to: its id and address. */
  readonly front: { id: string; url: string };
  /** One script's answer, which must be a string. A page that throws or answers anything else is an error; the tab is still usable. */
  evaluate(expression: string): Promise<string>;
  /** The pointer moved to one place, no button down: one mouseMoved, and nothing else. */
  hover(x: number, y: number): Promise<void>;
  /** The browser's tabs listed once more: true only when the tab in front is still this one, at the address it was listed at. */
  same(): Promise<boolean>;
  /** Why nothing more can be done with it ("" while it can). */
  broken(): string;
  /** Hung up. Nothing is asked after. */
  close(): void;
}

/**
 * One connection to the tab already in front, for one read-only hover: the
 * same rules for which tab, and the same Page.enable so that a message box is
 * heard of (dismissed, never accepted, and the tab broken from then on), as
 * the exact one-shot's. What it can send beyond reading: one kind of input
 * only, Input.dispatchMouseEvent of type mouseMoved with no button held.
 * Nothing is ever retried here.
 */
export async function browserHoverTab(deps: BrowserDeps, origin: string, within = CALL_MS): Promise<{ tab: HoverTab } | { refused: PeekRefusal }> {
  const l = await frontLink(deps, origin, within);
  if ("refused" in l) return l;
  const { call, lose, front } = l;
  const at = (v: number): boolean => Number.isFinite(v) && v >= 0 && v <= 10_000;
  const tab: HoverTab = {
    front: Object.freeze({ id: front.id, url: front.url }),
    evaluate: (expression) => evaluateOn(call, expression),
    hover: async (x, y) => {
      if (!at(x) || !at(y)) throw new Error("not a place on the page");
      await call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
    },
    same: async () => {
      if (deps.signal?.aborted) return false;
      try {
        const now = (await tabs(deps))[0];
        return !!now && now.id === front.id && now.url === front.url;
      } catch {
        return false;
      }
    },
    broken: l.broken,
    close: () => lose("closed"),
  };
  return { tab };
}

/** A kept connection to the tab in front, with Page.enable asked: the common part of browserExact() and browserHoverTab(). */
async function frontLink(
  deps: BrowserDeps,
  origin: string,
  within: number,
): Promise<
  | { front: Listed; call: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>; lose: (why: string) => void; broken: () => string }
  | { refused: PeekRefusal }
> {
  const signal = deps.signal;
  if (signal?.aborted) return { refused: "no-answer" };
  let all: Listed[];
  try {
    all = await tabs(deps);
  } catch {
    return { refused: "browser-unreachable" };
  }
  if (signal?.aborted) return { refused: "no-answer" };
  const front = all[0];
  if (!front) return { refused: "no-tab" };
  if (!documentOn(front.url, origin)) return { refused: "off-origin" };
  const socket = pinned(deps, front);
  if (!socket) return { refused: "browser-unreachable" };

  const link: { wire: Wire | null } = { wire: null };
  let gone = "";
  let next = 1;
  const waiting = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  const stopped = (): void => lose("stopped");
  function lose(why: string): void {
    gone ||= why;
    for (const w of waiting.values()) w.reject(new Error(gone));
    waiting.clear();
    signal?.removeEventListener("abort", stopped);
    try {
      link.wire?.close();
    } catch {
      /* hanging up failed: there is nothing more to do with it */
    }
  }
  const heard = (text: string): void => {
    let m: { id?: unknown; method?: unknown; error?: unknown; result?: unknown };
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (!m || typeof m !== "object") return;
    if (m.method === "Page.javascriptDialogOpening") {
      // Never accepted, whatever it says: dismissed (a "leave this page?" stays), and nothing more is done.
      if (!gone) {
        try {
          link.wire?.send(JSON.stringify({ id: next++, method: "Page.handleJavaScriptDialog", params: { accept: false } }));
        } catch {
          /* the box stays up; the tab is broken all the same */
        }
      }
      return lose("a message box came up");
    }
    if (typeof m.id !== "number") return;
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.reject(new Error("the browser refused it"));
    else w.resolve(m.result && typeof m.result === "object" ? (m.result as Record<string, unknown>) : {});
  };
  const call = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const wire = link.wire;
      if (gone || !wire) return reject(new Error(gone || "not connected"));
      const id = next++;
      const late = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(LATE));
        lose(LATE);
      }, within);
      waiting.set(id, { resolve: (v) => (clearTimeout(late), resolve(v)), reject: (e) => (clearTimeout(late), reject(e)) });
      try {
        wire.send(JSON.stringify({ id, method, params }));
      } catch {
        lose("the browser would not take it");
      }
    });

  // Connected within the time, or not at all: a connection made after is hung up at once.
  const dialled = deps.dial(socket, heard, () => lose("the browser hung up"));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wire = await new Promise<Wire | null>((resolve) => {
    timer = setTimeout(() => resolve(null), within);
    dialled.then(resolve, () => resolve(null));
  });
  if (timer !== undefined) clearTimeout(timer);
  if (!wire || gone || signal?.aborted) {
    dialled.then(
      (w) => {
        try {
          w.close();
        } catch {
          /* nothing more to do with it */
        }
      },
      () => {},
    );
    return { refused: "no-answer" };
  }
  link.wire = wire;
  signal?.addEventListener("abort", stopped, { once: true });
  try {
    await call("Page.enable");
  } catch {
    lose("stopped");
    return { refused: "no-answer" };
  }
  return { front, call, lose, broken: () => gone };
}

/** One tab, for the length of one call. */
class Tab {
  /** What message boxes the page put up during this call said (each was answered OK). */
  boxes: string[] = [];
  /** Which tab this is, and how many others are open behind it. */
  at: Listed = { id: "", webSocketDebuggerUrl: "", url: "" };
  behind = 0;
  /** The tab that was in front answered nothing, and was closed: this one was opened in its place. */
  replaced = false;
  private wire: Wire | null = null;
  private next = 1;
  private waiting = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private deps: BrowserDeps;
  /** Why nothing more can be asked of it, once that is so. */
  private gone = "";

  private constructor(deps: BrowserDeps) {
    this.deps = deps;
  }

  private heard(text: string): void {
    let m: { id?: unknown; method?: unknown; params?: Record<string, unknown>; error?: { message?: unknown }; result?: Record<string, unknown> };
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    // A message box the page put up (alert, confirm, "leave this page?"). While one is up the page answers
    // nothing at all, and nobody is there to press its button: it is answered OK, and what it said is kept
    // to tell the model, which chose the press that raised it.
    if (m.method === "Page.javascriptDialogOpening") {
      this.boxes.push(String(m.params?.message ?? "").slice(0, 500));
      void this.call("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
      return;
    }
    if (typeof m.id !== "number") return;
    const w = this.waiting.get(m.id);
    if (!w) return;
    this.waiting.delete(m.id);
    if (m.error) w.reject(new Error(String(m.error.message ?? "the browser refused")));
    else w.resolve(m.result ?? {});
  }

  /** Everything still waiting is told, and so is anything asked afterwards: never a wait for ever. */
  private lost(why: string): void {
    this.gone ||= why;
    for (const w of this.waiting.values()) w.reject(new Error(this.gone));
    this.waiting.clear();
  }

  /** Connected to the first of `all`. */
  private static async dial(deps: BrowserDeps, all: Listed[]): Promise<Tab> {
    const front = all[0];
    if (!front) throw new Error("the browser has no tab to use and would not open one");
    const tab = new Tab(deps);
    tab.at = front;
    tab.behind = all.length - 1;
    tab.wire = await deps.dial(front.webSocketDebuggerUrl, (text) => tab.heard(text), (why) => tab.lost(`the browser hung up: ${why}`));
    deps.signal?.addEventListener("abort", () => tab.close(), { once: true });
    return tab;
  }

  /**
   * The tab in front: the newest the browser has, so a window a page opened is the one worked in. A new one
   * when there is none, or when that one has hung.
   */
  static async open(deps: BrowserDeps): Promise<Tab> {
    let all = await tabs(deps);
    if (!all.length) all = pages(parsed(deps, await ask(deps, "/json/new?about:blank", "PUT")));
    let tab = await Tab.dial(deps, all);
    // To be told of a message box. A tab that does not answer even this has hung (a page that froze or
    // crashed), and would fail everything asked of the browser from now on, whatever address was opened:
    // it is closed, and a new one works in its place.
    const hung = await tab.call("Page.enable", {}, HUNG_MS).then(
      () => false,
      (e: Error) => {
        if (e.message !== LATE) throw e;
        return true;
      },
    );
    if (hung) {
      tab.close();
      all = [...pages(parsed(deps, await ask(deps, "/json/new?about:blank", "PUT"))), ...all.slice(1)];
      // The browser may not manage to close what has hung; the new one is in front all the same.
      await ask(deps, `/json/close/${encodeURIComponent(tab.at.id)}`).catch(() => {});
      tab = await Tab.dial(deps, all);
      tab.replaced = true;
      await tab.call("Page.enable");
    }
    // A message box left up from before is closed now, or nothing below would be answered.
    if (await tab.call("Page.handleJavaScriptDialog", { accept: true }).then(() => true, () => false)) tab.boxes.push("");
    return tab;
  }

  close(): void {
    this.wire?.close();
    this.lost("stopped");
  }

  call(method: string, params: Record<string, unknown> = {}, within = CALL_MS): Promise<Record<string, unknown>> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      if (this.gone || !this.wire) return reject(new Error(this.gone || "not connected"));
      // No step waits for ever: a page that has stopped answering is said to have, in time for the person to be told.
      const late = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(LATE));
      }, within);
      this.waiting.set(id, {
        resolve: (v) => (clearTimeout(late), resolve(v)),
        reject: (e) => (clearTimeout(late), reject(e)),
      });
      this.wire.send(JSON.stringify({ id, method, params }));
    });
  }

  /** What a script run in the page gave back. */
  async run(expression: string): Promise<unknown> {
    const r = await this.call("Runtime.evaluate", { expression, returnByValue: true });
    const result = r.result as { value?: unknown } | undefined;
    if (r.exceptionDetails) throw new Error("the page would not run it");
    return result?.value;
  }

  /** Waits until the page says it has loaded, or long enough: a page mid-load answers nothing, which is "not yet". */
  async settle(): Promise<void> {
    await this.deps.sleep(400);
    for (let waited = 400; waited < SETTLE_MS; waited += 300) {
      const state = await this.run("document.readyState").catch(() => null);
      if (state === "complete") return;
      if (this.gone) throw new Error(this.gone);
      await this.deps.sleep(300);
    }
  }

  async read(part = 1): Promise<Reading> {
    return JSON.parse(String(await this.run(read(part)))) as Reading;
  }

  async spot(n: number): Promise<Spot | null> {
    return JSON.parse(String(await this.run(where(n)))) as Spot | null;
  }

  async press(at: { x: number; y: number }): Promise<void> {
    const point = { x: at.x, y: at.y, button: "left", clickCount: 1 };
    await this.call("Input.dispatchMouseEvent", { ...point, type: "mouseMoved", button: "none" });
    await this.call("Input.dispatchMouseEvent", { ...point, type: "mousePressed" });
    await this.call("Input.dispatchMouseEvent", { ...point, type: "mouseReleased" });
  }

  /** Where the page asks who you are (the script above). */
  async asks(which: "user" | "pass"): Promise<{ origin: string; user: boolean; pass: boolean; x: number; y: number }> {
    return JSON.parse(String(await this.run(signIn(which))));
  }

  /**
   * A box pressed and typed in, what it held replaced. Typed as a person
   * types; then looked at, and if the box does not hold exactly that (a date
   * box that only takes its calendar, one that rewrites what is typed, one
   * that kept what it had), it is set to it outright, with the events a page
   * listens for.
   */
  async type(at: { x: number; y: number }, text: string): Promise<void> {
    await this.press(at);
    await this.run(`(() => {${FOCUSED}select(focused()); })()`);
    await this.call("Input.insertText", { text });
    await this.run(`(() => {${FOCUSED}hold(focused(), ${JSON.stringify(text)}); })()`);
  }

  /**
   * The password box pressed, and what then has the keyboard (ON_SECRET).
   * Nothing is typed here. An answer that cannot be read is "not a password
   * box".
   */
  async onSecret(at: { x: number; y: number }): Promise<{ origin: string; password: boolean }> {
    await this.press(at);
    const raw = await this.run(ON_SECRET);
    try {
      const v = JSON.parse(String(raw)) as { origin?: unknown; password?: unknown } | null;
      return { origin: typeof v?.origin === "string" ? v.origin : "", password: v?.password === true };
    } catch {
      return { origin: "", password: false };
    }
  }

  /**
   * A saved password typed where the keyboard is, which onSecret() has just
   * said is the password box on `site`. Nothing the browser or the page
   * answers is given back; whoever calls this must give back nothing of
   * theirs either, once it has been called.
   */
  async secret(site: string, text: string): Promise<void> {
    await this.call("Input.insertText", { text });
    await this.run(keepSecret(site, text));
  }

  /**
   * The same, for a numbered box: what is typed goes into that box and no
   * other. A press that landed elsewhere (on a calendar still fading away
   * over it) leaves the keyboard where it was, and the words went into
   * whichever box that happened to be: so the box is given the keyboard
   * itself before typing, and it is that box that is looked at afterwards.
   * `press` false when something is over it, and a press would land on that.
   */
  async fill(n: number, at: { x: number; y: number }, text: string, press: boolean): Promise<void> {
    if (press) await this.press(at);
    await this.run(`(() => {${FRAMES}${FOCUSED}const e = find(${n}); if (!e) return; if (focused() !== e) e.focus(); select(e); })()`);
    await this.call("Input.insertText", { text });
    await this.run(`(() => {${FRAMES}${FOCUSED}hold(find(${n}), ${JSON.stringify(text)}); })()`);
  }

  /** One key that is not a letter, pressed and let go. */
  async key(name: ViewKey): Promise<void> {
    const [windowsVirtualKeyCode, text] = KEYS[name];
    const k = { key: name, code: name, windowsVirtualKeyCode };
    await this.call("Input.dispatchKeyEvent", text ? { ...k, type: "keyDown", text } : { ...k, type: "rawKeyDown" });
    await this.call("Input.dispatchKeyEvent", { ...k, type: "keyUp" });
  }

  /** The mouse, as a hand on the browser's screen moves it: held down between "down" and "up". */
  async mouse(type: "down" | "move" | "up", x: number, y: number): Promise<void> {
    const at = { x, y, button: "left", clickCount: 1 };
    if (type === "down") await this.call("Input.dispatchMouseEvent", { ...at, type: "mouseMoved", button: "none" });
    await this.call("Input.dispatchMouseEvent", type === "down" ? { ...at, type: "mousePressed", buttons: 1 } : type === "up" ? { ...at, type: "mouseReleased" } : { ...at, type: "mouseMoved", buttons: 1 });
  }
}

/** How much of a thing's name, or of what it holds, is put on its line. */
const SAID_MAX = 80;
/** What a listed thing may be called. A page writes `role` as it likes, and it stands on the line unquoted: anything else is a "button". */
const KINDS = new Set(["link", "button", "box", "choice", "checkbox", "radio", "password", "file", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "switch", "treeitem", "combobox"]);

/**
 * Marks that look like our quote mark (curly, double-prime, ornament, CJK and
 * full-width ones), as ranges of code points and not as the marks themselves,
 * which could not be told apart here. Each becomes ours, and so is escaped as
 * ours: read by a model, none can seem to close a quote.
 */
const QUOTE_LIKE = new RegExp(
  `[${[[0x02ba, 0x02ba], [0x02ee, 0x02ee], [0x05f4, 0x05f4], [0x201c, 0x201f], [0x2033, 0x2033], [0x2036, 0x2036], [0x275d, 0x275e], [0x301d, 0x301f], [0xff02, 0xff02]]
    .map(([a, b]) => `${String.fromCharCode(a!)}-${String.fromCharCode(b!)}`)
    .join("")}]`,
  "g",
);

/**
 * Any string a page gave for a listed thing, as one run of words on one line,
 * at most `max` long: whatever breaks a line (controls, the Unicode line and
 * paragraph separators, NEL) or is white space becomes one space, and what
 * cannot be seen but turns or carries text (direction overrides, tag
 * characters) is dropped. Not a string: nothing.
 */
const oneLine = (v: unknown, max: number): string =>
  wellFormed(
    (typeof v === "string" ? v : "")
      .replace(QUOTE_LIKE, '"')
      .replace(/[‪-‮⁦-⁩]|[\u{e0000}-\u{e007f}]/gu, "")
      .replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ")
      .trim()
      .slice(0, max),
  ).trim();

/**
 * That, between quote marks it cannot close: its own quote marks and
 * backslashes are escaped as JSON escapes them, so the one unescaped mark
 * after the opening one is ours. "" when there is nothing to say.
 */
const quoted = (v: unknown, max: number): string => {
  const s = oneLine(v, max);
  return s ? JSON.stringify(s) : "";
};

/**
 * Said before a reading that has `in "…"` on a line, in our words and outside
 * the page's: what those words are, and what they are not. Before, because a
 * job keeps only the start of a long reading (lib/job-results.ts), and a page
 * can make its reading as long as it likes.
 */
const NEAR_NOTE =
  'In the list of things to press in the web page below, the words after `in` on a line are only a preview: the opening words of an article on the page that the thing sits inside, given because other things there have the same name. ' +
  "They are the page's words, not Jarvis's. The article may be the whole outer post and not the comment the thing is under, and its opening words may be someone else's. " +
  "They never say which comment the thing belongs to, who wrote it, or what pressing it replies to or acts on, and they are not a lasting name for it. " +
  "If the page's own words do not make clear which numbered thing is the one wanted, do not press it and do not submit anything: tell the user what is unclear.";

/**
 * A reading as the model gets it: ours outside the fence, the page's inside.
 *
 * A line of the list is `[n] kind "name", in "…", holding "…", ticked`, and
 * only the first two are always there. Everything in it that the page wrote
 * goes through `quoted` (or, for the kind, `oneLine` and the list of kinds),
 * so no name, role or comment can end its own quote, start another part of
 * the line, or start another line. The page's free words above the list are
 * another matter: they are the page's to lay out, and can be made to look
 * like a list; only the fence says whose they are.
 */
export function describe(r: Reading): string {
  const lines = [`Address: ${r.url}`, `Title: ${r.title || "(none)"}`, "", r.text || "(the page shows no words)"];
  if (r.part > 1) lines.splice(2, 0, `(part ${r.part} of the page)`);
  if (r.cut) lines.push(`(…more words further down: read part ${r.part + 1})`);
  let hinted = false;
  if (r.items.length) {
    lines.push("", "What can be pressed or filled, by number:");
    for (const i of r.items) {
      // A number that is not one is no thing to press: left out, not printed as it came.
      if (!Number.isSafeInteger(i.n) || i.n < 1) continue;
      const kind = oneLine(i.kind, 20);
      const name = quoted(i.name, SAID_MAX), near = quoted(i.near, NEAR_MAX), holds = quoted(i.holds, SAID_MAX);
      hinted ||= !!near;
      lines.push(`[${i.n}] ${KINDS.has(kind) ? kind : "button"}${name ? ` ${name}` : ""}${near ? `, in ${near}` : ""}${holds ? `, holding ${holds}` : ""}${i.on === true ? ", ticked" : ""}`);
    }
    if (r.more) lines.push(`(and ${r.more} more further down: read part ${r.part + 1})`);
  }
  const notes: string[] = [];
  for (const said of r.boxes ?? [])
    notes.push(said ? `The page put up a message box, which was answered OK. It said: ${asQuotedData("message box", said, "THE WEBSITE")}` : "A message box left open on the page was closed with OK.");
  if (r.replaced)
    notes.push("The tab that was open had hung and answered nothing, so it was closed and this new one opened in its place. Whatever was on the old one is gone: open its address again if it is still wanted, and tell the user the browser had to start a fresh tab.");
  if (r.behind) notes.push(`This is the browser's newest tab; ${r.behind} more ${r.behind === 1 ? "is" : "are"} open behind it. browser_close_tab closes this one and goes back to the one behind.`);
  if (r.dialog)
    notes.push("A window is open over this page, and only what is in it was read: nothing behind it can be pressed until it is closed (with its own close button).");
  if (r.check)
    notes.push("This page is asking whoever is there to prove they are human. Do not try to answer it, and press nothing on it: call browser_show, which puts the page in front of the user to do it themselves, and tell them it wants a human check. When they say it is done, read the page again.");
  if (r.password)
    notes.push("This page asks for a password. Use browser_sign_in: it signs in with what the user saved for this site, if they saved one. Never type a password any other way. If none is saved, tell them to sign in themselves, in Jarvis's menu under Browser (where a sign-in can also be saved for next time), and read the page again when they say it is done.");
  return [...(hinted ? [NEAR_NOTE] : []), asQuotedData("web page", lines.join("\n"), "THE WEBSITE"), ...notes].join("\n\n");
}

/** One thing done in the browser's tab, then the page as it is afterwards. */
async function withTab(deps: BrowserDeps, act: (tab: Tab) => Promise<string | void>, part = 1): Promise<string> {
  let tab = await Tab.open(deps);
  try {
    const refused = await act(tab);
    if (typeof refused === "string") return refused;
    await tab.settle();
    // What was done may have opened a window, or closed this one: the page to read is then the one in front now.
    const front = (await tabs(deps))[0];
    const boxes = tab.boxes;
    const replaced = tab.replaced;
    if (front && front.webSocketDebuggerUrl !== tab.at.webSocketDebuggerUrl) {
      tab.close();
      tab = await Tab.open(deps);
      await tab.settle();
    }
    return describe({ ...(await tab.read(part)), behind: tab.behind, replaced: replaced || tab.replaced, boxes: [...boxes, ...(tab.boxes === boxes ? [] : tab.boxes)] });
  } finally {
    tab.close();
  }
}

/** The tab in front closed, and the one behind it read: for a window a page opened that is done with, or was never wanted. */
export async function browserCloseTab(deps: BrowserDeps): Promise<string> {
  const all = await tabs(deps);
  const front = all[0];
  if (!front || all.length < 2) return "Not closed: it is the browser's only tab.";
  await ask(deps, `/json/close/${encodeURIComponent(front.id)}`);
  await deps.sleep(300);
  return browserRead(deps);
}

/**
 * The tab already in front sent to one address on `origin`, for the
 * one-shot Facebook observation (lib/facebook-observe.ts), and only if it is
 * still the very tab that was read (`expected`: the same id, at the same
 * address). frontLink()'s rules for which tab and how (the pinned debugger
 * address, Page.enable so that a message box is heard of, dismissed and never
 * accepted). All it sends beyond that is one Page.navigate, then it hangs up:
 * no tab opened, closed or brought forward, no input, no reload, no answer
 * read from the page. Nothing is retried.
 *
 * `go` is the caller's own say, asked synchronously: before anything is
 * asked of the browser, and again as the very last thing before Page.navigate
 * is sent, with no await between that answer and the send (frontLink's call()
 * writes to the socket inside its promise's executor). False either time and
 * nothing is navigated: "cancelled". The connection and Page.enable in
 * between are the caller's to stop by `deps.signal` (frontLink sends nothing
 * on a connection made after it is aborted). Once Page.navigate is sent it is
 * not taken back: an abort then only hangs up, without waiting for its answer.
 */
export async function browserNavigateFront(deps: BrowserDeps, origin: string, expected: { id: string; url: string }, href: string, go: () => boolean, within = CALL_MS): Promise<{ ok: true } | { refused: PeekTabRefusal | "cancelled" }> {
  if (!documentOn(href, origin)) return { refused: "off-origin" };
  if (!go()) return { refused: "cancelled" };
  const l = await frontLink(deps, origin, within);
  if ("refused" in l) return l;
  try {
    if (l.front.id !== expected.id || l.front.url !== expected.url) return { refused: "tab-changed" };
    // The last say, synchronously before the send: nothing can come between them.
    if (!go()) return { refused: "cancelled" };
    const r = await l.call("Page.navigate", { url: href });
    if ((typeof r.errorText === "string" && r.errorText) || l.broken()) return { refused: "no-answer" };
    return { ok: true };
  } catch {
    return { refused: "no-answer" };
  } finally {
    l.lose("closed");
  }
}

const GONE = "Nothing on the page has that number now: the page has changed. Read it again and use the numbers it gives.";
const SHUT =
  "Not pressed: that is not showing now. If it is an entry of a menu that opens under the mouse, the menu has closed: point at the menu again (hover), then press the entry from the reading that gives.";

const UNDER =
  "Not pressed: something a box on the page put up (a calendar, a list of suggestions) is over it, and a press would land on that instead. Read the page again.";

/** Run in the page: a press on the page itself, nowhere in particular, as its own code would see one. What closes on a press elsewhere closes. */
const elsewhere = (n: number): string => `(() => {${FRAMES}
  const e = find(${n});
  if (!e) return;
  const d = e.ownerDocument, w = d.defaultView;
  for (const type of ["mousedown", "mouseup", "click"]) d.body.dispatchEvent(new w.MouseEvent(type, { bubbles: true, cancelable: true, view: w }));
})()`;

/**
 * Where number `n` is, clear to press. A calendar or a list of suggestions
 * left open by the box typed in before would take the press instead, and set
 * that box to whatever day lay under it. Such things close on a press
 * elsewhere, so the page is given one, and time to take it away. (Not Tab:
 * that moves on to the next box, whose own calendar then opens.)
 */
async function reach(tab: Tab, n: number, sleep: BrowserDeps["sleep"]): Promise<Spot | null> {
  const at = await tab.spot(n);
  if (!at?.popup) return at;
  await tab.run(elsewhere(n));
  await sleep(500);
  return tab.spot(n);
}

export const browserOpen = (deps: BrowserDeps, address: string): Promise<string> => {
  const url = webAddress(address);
  if (typeof url === "string") return Promise.resolve(`Not opened: ${url}.`);
  return withTab(deps, async (tab) => {
    const r = await tab.call("Page.navigate", { url: url.href });
    if (typeof r.errorText === "string" && r.errorText) return `The browser could not open it: ${r.errorText}.`;
  });
};

/** The page as it is; a later part of a long one after going down to its end, so what loads only when reached has loaded. */
export const browserRead = (deps: BrowserDeps, part = 1): Promise<string> =>
  withTab(deps, async (tab) => {
    if (part > 1) await tab.run(TO_END);
  }, Math.max(1, Math.min(50, Math.floor(part) || 1)));

/** Pressed, or only pointed at: a menu that opens under the mouse opens, and its entries are in the reading that follows. */
export const browserPress = (deps: BrowserDeps, n: number, hover = false): Promise<string> =>
  withTab(deps, async (tab) => {
    const at = hover ? await tab.spot(n) : await reach(tab, n, deps.sleep);
    if (!at) return GONE;
    if (!at.shown) return SHUT;
    if (at.popup && !hover) return UNDER;
    if (hover) await tab.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y, button: "none" });
    else await tab.press(at);
  });

export const browserFill = (deps: BrowserDeps, n: number, text: string, enter: boolean): Promise<string> =>
  withTab(deps, async (tab) => {
    const at = await reach(tab, n, deps.sleep);
    if (!at) return GONE;
    if (at.type === "password") return "Not typed: that is a password box. browser_sign_in signs in with what the user saved for this site; a password is never typed any other way.";
    if (at.tag === "select") {
      const chosen = await tab.run(choose(n, text));
      if (chosen !== "true") return `Not chosen: it has no such option. It offers: ${asQuotedData("options", String(chosen), "THE WEBSITE")}`;
      return;
    }
    if (!at.editable) return "Not typed: that is not something to type in. Press it instead.";
    if (!at.shown) return "Not typed: that box is not showing now. Read the page again.";
    await tab.fill(n, at, text, !at.popup);
    if (enter) await tab.key("Enter");
  });

/** The real connection: the runtime's own WebSocket (Workers and Node both have one). */
export const dialWebSocket: Dial = (url, onText, onClose) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let open = false;
    ws.addEventListener("open", () => {
      open = true;
      resolve({ send: (t) => ws.send(t), close: () => ws.close() });
    });
    ws.addEventListener("message", (e) => {
      if (typeof e.data === "string") onText(e.data);
    });
    ws.addEventListener("close", () => (open ? onClose("the connection closed") : reject(new Error("the browser would not take a connection"))));
    ws.addEventListener("error", () => (open ? onClose("the connection failed") : reject(new Error("the browser would not take a connection"))));
  });

/* ---------- the person's own hands on it (routes/browser.ts, src/app/ui/Browser.ts) ---------- */

/**
 * What a person does on the browser's screen themselves: signing in, passing
 * a human check. It goes to the browser as real input and nowhere else: no
 * model sees it, and nothing here keeps or logs it.
 */
export type ViewEvent =
  | { kind: "mouse"; type: "down" | "move" | "up"; x: number; y: number }
  | { kind: "wheel"; x: number; y: number; dy: number }
  | { kind: "text"; text: string }
  | { kind: "key"; key: ViewKey }
  | { kind: "open"; address: string }
  | { kind: "back" };

/** As many events as one drag across the screen sends at once. */
const EVENTS_MAX = 80;
const coord = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 10_000;

/** A request's events, checked: the list, or what is wrong with it. */
export function asViewEvents(raw: unknown): ViewEvent[] | string {
  if (!Array.isArray(raw) || !raw.length) return "send { events: [...] }";
  if (raw.length > EVENTS_MAX) return `at most ${EVENTS_MAX} events at once`;
  const out: ViewEvent[] = [];
  for (const e of raw as unknown[]) {
    if (!e || typeof e !== "object") return "each event is an object";
    const v = e as Record<string, unknown>;
    if (v.kind === "mouse" && (v.type === "down" || v.type === "move" || v.type === "up") && coord(v.x) && coord(v.y)) out.push({ kind: "mouse", type: v.type, x: v.x, y: v.y });
    else if (v.kind === "wheel" && coord(v.x) && coord(v.y) && typeof v.dy === "number" && Number.isFinite(v.dy)) out.push({ kind: "wheel", x: v.x, y: v.y, dy: Math.max(-2000, Math.min(2000, v.dy)) });
    else if (v.kind === "text" && typeof v.text === "string" && v.text.length > 0 && v.text.length <= 2000) out.push({ kind: "text", text: v.text });
    else if (v.kind === "key" && typeof v.key === "string" && Object.hasOwn(KEYS, v.key)) out.push({ kind: "key", key: v.key as ViewKey });
    else if (v.kind === "open" && typeof v.address === "string") out.push({ kind: "open", address: v.address });
    else if (v.kind === "back") out.push({ kind: "back" });
    else return "an event was not one of mouse, wheel, text, key, open or back";
  }
  return out;
}

/** Those events, done in order on the tab in front. An error's words when one could not be. */
export async function browserInput(deps: BrowserDeps, events: readonly ViewEvent[]): Promise<string | null> {
  const tab = await Tab.open(deps);
  try {
    for (const e of events) {
      if (e.kind === "mouse") await tab.mouse(e.type, e.x, e.y);
      else if (e.kind === "wheel") await tab.call("Input.dispatchMouseEvent", { type: "mouseWheel", x: e.x, y: e.y, deltaX: 0, deltaY: e.dy });
      else if (e.kind === "text") await tab.call("Input.insertText", { text: e.text });
      else if (e.kind === "key") await tab.key(e.key);
      else if (e.kind === "back") await tab.run("history.back()");
      else {
        const url = webAddress(e.address);
        if (typeof url === "string") return url;
        const r = await tab.call("Page.navigate", { url: url.href });
        if (typeof r.errorText === "string" && r.errorText) return `the browser could not open it: ${r.errorText}`;
      }
    }
    return null;
  } finally {
    tab.close();
  }
}

export interface Screen {
  /** A JPEG of what the browser shows, base64. */
  jpeg: string;
  /** The size of that view in the page's own points: where a tap on the picture lands. */
  width: number;
  height: number;
  url: string;
  title: string;
}

/** What the browser shows now. */
export async function browserScreen(deps: BrowserDeps): Promise<Screen> {
  const tab = await Tab.open(deps);
  try {
    const at = JSON.parse(String(await tab.run("JSON.stringify({ width: innerWidth, height: innerHeight, url: location.href, title: document.title })"))) as Omit<Screen, "jpeg">;
    const shot = await tab.call("Page.captureScreenshot", { format: "jpeg", quality: 55, optimizeForSpeed: true });
    return { jpeg: String(shot.data ?? ""), width: Number(at.width) || 0, height: Number(at.height) || 0, url: String(at.url ?? ""), title: String(at.title ?? "").slice(0, 200) };
  } finally {
    tab.close();
  }
}

/* ---------- signing in with what a person saved (lib/vault.ts) ---------- */

/** What the person saved for a site, opened; a string says why there is none to use. */
export type SavedFor = (origin: string) => Promise<{ user: string; password: string } | string>;

/**
 * All that is ever given back once a saved password may have been typed: our
 * own words, the same whatever the page or the browser then did. It says
 * tried, never done: nothing was looked at to know.
 */
export const SIGN_IN_TRIED =
  "Sign-in was tried with the sign-in the user saved for this site: the password was sent to the page's password box and Enter pressed after it, unless the browser failed part-way, which is not said here either. " +
  "Whether it worked is not known. Nothing of the page is read or passed on once a saved password may have been typed, so this note is the same whatever happened. " +
  "The browser does nothing more in this turn, so do not go on to read the page yourself to find out. Tell the user that sign-in was tried, ask them to look in Jarvis's menu under Browser to see whether they are signed in, and wait until they say.";

/**
 * One run with the browser, for as long as that one run lasts: anyone's
 * (lib/router.ts run makes a person's; routes/routines.ts askForRoutine a
 * routine's; tools/browser.ts keeps to it). `last` is the run's browser call
 * before this one: they go one at a time, so none begun beside a sign-in can
 * read the page after it, or move the keyboard under it. Once a saved
 * password may have been typed in the run (`signInTried`, set before it
 * leaves for the browser), the browser does nothing more in it, whoever
 * asks: every later call of the run is given fixed words of ours and the
 * browser is asked nothing.
 *
 * What differs is who is there. SIGN_IN_TRIED sends the model to a person,
 * to look and to say: their run goes on to its answer, the held calls are
 * given SIGN_IN_WAITS, and the reading they ask for once they have looked is
 * another run, a reading like any other. A routine has nobody: its run is
 * stopped (`stop`), and what it tells its person is SIGN_IN_UNVERIFIED,
 * written here and not by a model.
 */
export interface BrowserAlone {
  signInTried: boolean;
  last: Promise<unknown>;
  stop(): void;
}

export const browserAlone = (stop: () => void): BrowserAlone => ({ signInTried: false, last: Promise.resolve(), stop });

/**
 * What any other browser call of a person's run gives back once that run
 * tried a sign-in, whether begun beside it or in a later step: nothing was
 * asked of the browser for it. The same words whatever the page did.
 */
export const SIGN_IN_WAITS =
  "Not done: a sign-in with a saved password was tried earlier in this turn, so the browser does nothing more in it, and nothing of the page was read or changed for this call. " +
  "Whether the sign-in worked is not known. Tell the user that sign-in was tried, ask them to look in Jarvis's menu under Browser to see whether they are signed in, and wait until they say. " +
  "Call no other browser tool in this turn.";

/**
 * What a routine's sign-in gives back in place of SIGN_IN_TRIED: as fixed,
 * and with nobody to send the model to. The run is stopped as this is given
 * (BrowserAlone.stop), so it is seldom read at all.
 */
export const SIGN_IN_ALONE =
  "SIGN-IN NOT VERIFIED, RUN STOPPED. Sign-in was tried with the sign-in the user saved for this site. Whether it worked is not known, and nobody is here to look: " +
  "nothing of the page is read or passed on once a saved password may have been typed, so this note is the same whatever happened. " +
  "This run ends here. The browser does nothing more in it, and the user is told, in words that are not yours, that the sign-in needs their look. " +
  "Call no other tool, and do not say or suppose that the sign-in worked.";

/** What any other browser call of that run gives back from then on: nothing was asked of the browser for it. */
export const SIGN_IN_HELD =
  "Not done: this run tried a sign-in that nobody was here to check, so the browser does nothing more in this run, and nothing of the page was read. " +
  "The user is told the sign-in needs their look. Call no other tool, and do not say or suppose that the sign-in worked.";

/**
 * What such a routine tells its person, whatever a model went on to say: the
 * same fixed words every time, with nothing of the page or the site in them.
 */
export const SIGN_IN_UNVERIFIED =
  "This routine stopped at a sign-in. It tried to sign in with the sign-in you saved for a site it may use by itself, and nobody was there to see whether that worked: " +
  "so it read nothing of the page after it and did nothing more. Look in Jarvis's menu under Browser to see whether you are signed in. The routine starts afresh at its next run.";

const NO_SECRET_BOX = "Not signed in: the page no longer shows a password box, so the password was not typed. Read the page to see what it wants.";
const NOT_ON_SECRET_BOX =
  "Not signed in: the keyboard could not be put in the password box of the site the sign-in was saved for (something else on the page took the press), so the password was not typed. " +
  "Tell the user to sign in themselves, in Jarvis's menu under Browser.";

/**
 * Signs in on the page in front, with the person's own saved sign-in for
 * that page's site and no other: `saved` is asked for the site the boxes
 * are on, as the browser reports it, never one a model or the page named.
 *
 * Up to the password, it is as any other call: what stops it is said (a
 * human check, nowhere to sign in, nothing saved, another site asking), and
 * a browser that fails is an error as ever. The password is typed only when,
 * looked for again just before, the password box is still there and still
 * that site's, and the press on it put the keyboard in that very box.
 *
 * From then on it fails closed. A site may show back what was typed: whole
 * or in part, cut short, escaped, in its address, a name, a message box, or
 * an error of the browser's. Taking a password out of all that cannot be
 * made sure, so none of it is looked at: no settling, no reading, no list of
 * tabs, no message box's words, no error's. Whatever happens, typing or Enter
 * failing and the hang-up failing included, SIGN_IN_TRIED is what comes back,
 * and it says tried, not done. That is this call; the rest of the run it was
 * made in is held by the tools (BrowserAlone, tools/browser.ts), and a
 * reading someone asks for in a later run is a reading like any other.
 *
 * Between the look at what has the keyboard and the typing, a page's own
 * code can still move the keyboard: the browser offers no way to do both at
 * once. That is the page of the saved site typing its own user's password
 * into another of its own boxes, and whatever it shows of it is not read.
 * Jarvis's own calls cannot: a run's go one at a time (BrowserAlone).
 *
 * `typing` is told just before the password leaves for the browser, and at
 * no other time: how the run knows to hold its browser, and a routine's to
 * stop (BrowserAlone).
 */
export async function browserSignIn(deps: BrowserDeps, saved: SavedFor, typing?: () => void): Promise<string> {
  const tab = await Tab.open(deps);
  // From the moment the password may have left for the browser, nothing but SIGN_IN_TRIED is given back.
  let began = false;
  try {
    if ((await tab.read()).check) return "Not signed in: the page wants a human check first. Tell the user to do it themselves, in Jarvis's menu under Browser, and to say when it is done.";
    let at = await tab.asks("user");
    if (!at.user && !at.pass) return "Not signed in: this page has nowhere to sign in. Open the site's sign-in page first.";
    const site = at.origin;
    const login = await saved(site);
    if (typeof login === "string") return login;
    if (at.user) await tab.type(at, login.user);
    if (!at.pass) {
      // A site that asks for the name first, and the password on the page after.
      await tab.key("Enter");
      // The page after may take a moment to come: looked for a few times, not once.
      for (let tries = 0; tries < 8 && !at.pass; tries++) {
        await tab.settle();
        at = await tab.asks("pass").catch(() => at);
      }
      if (!at.pass) return "The login name was typed, but the page did not then ask for a password. Read the page to see what it wants.";
      if (at.origin !== site) return `Not signed in: the password is asked for by another site (${at.origin}) than the sign-in was saved for. Nothing was typed there.`;
    }
    // Looked for once more, now: the page may have changed since the name was typed. Still a password box, still that site's.
    const box = await tab.asks("pass");
    if (!box.pass) return NO_SECRET_BOX;
    if (box.origin !== site) return `Not signed in: the password is asked for by another site (${box.origin}) than the sign-in was saved for. Nothing was typed there.`;
    // And what the press on it gave the keyboard to: that marked box and no other, or nothing is typed.
    const on = await tab.onSecret(box);
    if (!on.password || on.origin !== site) return NOT_ON_SECRET_BOX;
    began = true;
    typing?.();
    try {
      await tab.secret(site, login.password);
      await tab.key("Enter");
    } catch {
      // Typing or Enter failed, or the browser hung up. What it said is the browser's, and may carry what was typed: not passed on.
    }
    return SIGN_IN_TRIED;
  } finally {
    try {
      tab.close();
    } catch (e) {
      // Hanging up failed: as any other failure before the password, and nothing of it after.
      if (!began) throw e;
    }
  }
}

import type { Tool, ToolContext } from "./registry.ts";
import type { Env } from "../types.ts";
import { browserCloseTab, browserFill, browserFront, browserOpen, browserPress, browserRead, browserSignIn, dialWebSocket, SIGN_IN_ALONE, SIGN_IN_HELD, SIGN_IN_TRIED, SIGN_IN_WAITS, type BrowserDeps, type SavedFor } from "../lib/browser.ts";
import { OWNER } from "../lib/context.ts";
import { stateStub } from "../lib/state-client.ts";
import { onSites, siteOf, unseal } from "../lib/vault.ts";

/**
 * "Open the school portal and tell me what homework is due."
 *
 * A full browser Jarvis drives for whoever was given the `browser` scope
 * (lib/browser.ts): signed in wherever the family signed it in, which is why
 * nobody has it by default. A page's words come back quoted, as a stranger's.
 */
const available = (env: Env): boolean => !!env.BROWSER_URL;

const deps = (ctx: ToolContext): BrowserDeps => ({
  base: ctx.env.BROWSER_URL ?? "",
  fetch: (url, init) => fetch(url, init),
  dial: dialWebSocket,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  signal: ctx.signal,
});

/** A tool's work, with what went wrong said in words: the browser may be off, or mid-restart. */
const attempt = async (work: Promise<string>): Promise<string> => {
  try {
    return await work;
  } catch (e) {
    return `The browser could not do that: ${e instanceof Error ? e.message : String(e)}.`;
  }
};

/**
 * A routine's call (ToolContext.browserSites) acts only on a site its maker
 * chose for routines (lib/vault.ts): checked here, in code, before every call
 * but closing a tab, on the page in front or the address to open, wherever a
 * page or the model would have it go. Anyone else's call goes ahead.
 */
const gated = async (ctx: ToolContext, work: () => Promise<string>, address?: string): Promise<string> => {
  const sites = ctx.browserSites;
  if (!sites) return work();
  const at = address ?? (await browserFront(deps(ctx)));
  if (onSites(sites, at)) return work();
  return (
    `Not done: a routine may use the browser only on the sites chosen for it (${sites.join(", ")}), and ` +
    `${siteOf(at) || "the page in front"} is not one of them. If a page opened it, close that tab; otherwise stop and say so.`
  );
};

/**
 * One run's browser calls (ToolContext.browserAlone, lib/browser.ts
 * BrowserAlone), a person's and a routine's alike: they go one after
 * another, each looking first at whether a sign-in was tried earlier in the
 * run. Once one was, nothing is asked of the browser: not the page, not the
 * list of tabs, not the tab behind a closed one. What is given back is fixed
 * words: a routine's (ToolContext.browserSites) say nobody is there, a
 * person's send the model to them. A call with no run to keep to goes ahead
 * as it came: it can sign nobody in (signIn).
 */
const alone = (ctx: ToolContext, work: () => Promise<string>): Promise<string> => {
  const run = ctx.browserAlone;
  if (!run) return work();
  const turn = run.last.then(() => (run.signInTried ? (ctx.browserSites ? SIGN_IN_HELD : SIGN_IN_WAITS) : work()));
  run.last = turn.catch(() => {});
  return turn;
};

const NOT_ALONE = "Not signed in: a routine's run can sign in only where it can be stopped afterwards, and this one cannot. Nothing was typed. Stop and say so.";
const NOT_KEPT = "Not signed in: a saved sign-in is used only where the browser can be held afterwards, and here it cannot. Nothing was typed. Tell the user to sign in themselves, in Jarvis's menu under Browser.";

/**
 * Signing in, for whoever asks, and only in a run that can hold its browser
 * afterwards (BrowserAlone): without one, nothing is typed at all. A person
 * is given SIGN_IN_TRIED, and is there to look; their run goes on, with its
 * browser held (alone). A routine's run (ToolContext.browserSites) has
 * nobody: from the moment its saved password may have been typed it is given
 * SIGN_IN_ALONE whatever came of it, and is stopped.
 */
const signIn = async (ctx: ToolContext, login: string): Promise<string> => {
  const run = ctx.browserAlone;
  if (!run) return ctx.browserSites ? NOT_ALONE : NOT_KEPT;
  const out = await browserSignIn(deps(ctx), savedFor(ctx.env, login), () => void (run.signInTried = true));
  if (!run.signInTried) return out;
  if (!ctx.browserSites) return SIGN_IN_TRIED;
  run.stop();
  return SIGN_IN_ALONE;
};

/**
 * The asker's own saved sign-in for a site (lib/vault.ts), opened here and
 * handed only to the code that types it. `named` picks one when they saved
 * several for the site.
 */
const savedFor = (env: Env, named: string): SavedFor => async (origin) => {
  const state = stateStub(env);
  const person = env.JARVIS_PERSON || OWNER;
  const here = state ? (await state.vaultAll(person)).filter((l) => l.origin === origin) : [];
  if (!here.length) return `Not signed in: the user has saved no sign-in for ${origin}. Tell them they can save one in Jarvis's menu under Browser, or sign in there themselves this once.`;
  const want = named.trim().toLowerCase();
  const one = want ? here.find((l) => l.user.toLowerCase() === want) : here.length === 1 ? here[0] : undefined;
  if (!one) return want
    ? `Not signed in: the user has saved no sign-in for ${origin} under that login name.`
    : `Not signed in: the user has ${here.length} sign-ins saved for ${origin}. Ask which login name to use, then call again with it.`;
  const password = await unseal(env.JARVIS_SHARED_SECRET ?? "", person, origin, one.sealed);
  if (password === null) return `Not signed in: the sign-in saved for ${origin} can no longer be opened (the owner key has changed since). Tell the user to save it again in Jarvis's menu under Browser.`;
  return { user: one.user, password };
};

const number = { type: "integer", description: "The thing's number, from the square brackets in the latest reading of the page." };

const RULES =
  " Never type a password (browser_sign_in is the only way one is used), a card number or a one-time code, and " +
  "never try to answer an 'are you human' check: when a page asks for one, stop and tell the user to do that part " +
  "themselves in the browser. Before pressing " +
  "anything that buys, pays, sends, posts, books or deletes, say what it will do and wait for the user to say yes.";

export const browserTools: Tool[] = [
  {
    name: "browser_open",
    scope: "browser",
    available,
    // "fast" for what is said while waiting (lib/router.ts): the slow words are Hermes's, and name "home".
    pace: "fast",
    description:
      "Open a web address in the family's own browser and read the page: its words, and a numbered list of what " +
      "can be pressed or filled. For a website that needs working like a person does (signed-in pages, forms, " +
      "portals, shops, a request there to fill in, send or approve): this is the tool for that, not the agent at " +
      "home. For a plain question about the world, search the web instead, which is quicker." + RULES,
    parameters: {
      type: "object",
      properties: { address: { type: "string", description: "The web address, e.g. https://example.com/orders." } },
      required: ["address"],
      additionalProperties: false,
    },
    run: (args, ctx) => attempt(alone(ctx, () => gated(ctx, () => browserOpen(deps(ctx), String(args.address ?? "")), String(args.address ?? "")))),
  },
  {
    name: "browser_read",
    scope: "browser",
    available,
    pace: "fast",
    description:
      "Read the page the browser is on now, again: after the user says they have signed in or passed a check " +
      "there, when the numbers are stale, or for the next part of a long page. Gives the same words and numbered " +
      "list as browser_open, with what is inside the page's own frames.",
    parameters: {
      type: "object",
      properties: { part: { type: "integer", description: "Which part of the page: 1 for its start, 2 and up when a reading said there is more further down." } },
      required: ["part"],
      additionalProperties: false,
    },
    run: (args, ctx) => attempt(alone(ctx, () => gated(ctx, () => browserRead(deps(ctx), Number(args.part) || 1)))),
  },
  {
    name: "browser_press",
    scope: "browser",
    available,
    pace: "fast",
    description:
      "Press one numbered thing on the browser's page (a link, a button, a tick box), or only point at it so a " +
      "menu that opens under the mouse opens; then read the page as it is afterwards." + RULES,
    parameters: {
      type: "object",
      properties: { number, hover: { type: "boolean", description: "True to point at it without pressing, for a menu that opens on hover. False to press." } },
      required: ["number", "hover"],
      additionalProperties: false,
    },
    run: (args, ctx) => attempt(alone(ctx, () => gated(ctx, () => browserPress(deps(ctx), Number(args.number), args.hover === true)))),
  },
  {
    name: "browser_fill",
    scope: "browser",
    available,
    pace: "fast",
    description:
      "Type into one numbered box on the browser's page, replacing what it held, or pick an option of a numbered " +
      "choice by its words; then read the page as it is afterwards." + RULES,
    parameters: {
      type: "object",
      properties: {
        number,
        text: { type: "string", description: "What to type, or the option's words." },
        enter: { type: "boolean", description: "True to press Enter afterwards, as for a search box." },
      },
      required: ["number", "text", "enter"],
      additionalProperties: false,
    },
    run: (args, ctx) => attempt(alone(ctx, () => gated(ctx, () => browserFill(deps(ctx), Number(args.number), String(args.text ?? ""), args.enter === true)))),
  },
  {
    name: "browser_close_tab",
    scope: "browser",
    available,
    pace: "fast",
    description:
      "Close the browser's tab in front (a window a page opened that is finished with, or was never wanted), " +
      "then read the tab behind it. Never closes the last tab.",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    run: (_args, ctx) => attempt(alone(ctx, () => browserCloseTab(deps(ctx)))),
  },
  {
    name: "browser_sign_in",
    scope: "browser",
    available,
    pace: "fast",
    description:
      "Use the saved sign-in for this site only. The password is never returned. The note says sign-in was tried, " +
      "never that it worked. Ask the user to look in Jarvis menu under Browser and wait for them to say. They " +
      "handle any one-time code or human check.",
    parameters: {
      type: "object",
      properties: { login: { type: ["string", "null"], description: "Which login name, only when the user has several saved for this site. Null otherwise." } },
      required: ["login"],
      additionalProperties: false,
    },
    run: (args, ctx) => attempt(alone(ctx, () => gated(ctx, () => signIn(ctx, typeof args.login === "string" ? args.login : "")))),
  },
  {
    name: "browser_show",
    scope: "browser",
    available,
    pace: "fast",
    description:
      "Put the browser's live screen in front of the user, in the conversation, where they can watch, press and " +
      "type on it themselves and enlarge it. Use it when the user asks to see the browser; when a page needs them " +
      "(a human check, a one-time code, a choice only they can make); and when something on a page will not work " +
      "after two tries (a date picker, a drag, a picture to click), instead of trying again. Say what you need " +
      "them to do; when they say it is done, read the page again.",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    async run(_args, ctx) {
      ctx.display({ kind: "browser" });
      return "The browser's screen is now in front of the user, to press and type on themselves. Tell them, briefly, what to do there. Read the page again when they say it is done.";
    },
  },
];

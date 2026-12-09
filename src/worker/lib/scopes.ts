/**
 * What a credential is allowed to reach.
 *
 * Two layers, deliberately separate. Tools carry a scope so the router is only
 * ever *shown* what the caller may use — a tool that is absent cannot be talked
 * into existence, which is why this is a filter and not a prompt instruction.
 * Routes carry a scope so the HTTP surface is gated before any handler runs.
 *
 * The owner — whoever holds JARVIS_SHARED_SECRET — bypasses all of it.
 */

export const SCOPES = [
  "ask",
  "memory.read",
  "memory.write",
  /** Change what the whole family shares: its memory (lib/context.ts). */
  "family",
  "car.read",
  "car.control",
  "home",
  /**
   * Hermes, the user's own agent: it can run commands on the machine it lives
   * on, so it is its own scope, never part of sharing the house. Devices made
   * before it existed, with `home`, keep it (lib/devices.ts).
   */
  "hermes",
  /**
   * A browser Jarvis drives (lib/browser.ts): it is signed in wherever the
   * family signed it in, so, like Hermes, it is its own scope and never part
   * of a role, a device preset or a pass. Only who an admin gives it has it.
   */
  "browser",
  /**
   * The workshop, where a background job runs code and makes files
   * (lib/workshop.ts). It has no network, but code is code: like Hermes it is
   * its own scope, in no role but an admin's, and nothing that runs with
   * nobody asking has it.
   */
  "workshop",
  /**
   * The person's own Macs, through the Jarvis desktop app (tools/computer.ts):
   * commands run there as them, and other apps are used. Like Hermes, its own
   * scope, in no role but an admin's, and nothing that runs with nobody asking
   * has it. On a device it only marks one of their Macs, which uses it for
   * nothing but a Claude Code build their tap started (routes/computer.ts).
   */
  "computer",
  "media",
  "mail",
  "calendar",
  "screen",
  "voice",
  "alerts",
  "routines",
  /** Talk with the family: its chat, direct messages, and passing things on (lib/relays.ts). */
  "chat",
  /**
   * Skills: adding outside services in chat, and sending requests to them
   * (lib/skills.ts); an MCP server asked for there is added as a component,
   * waiting for an admin's approval (lib/components.ts). A service may act
   * on the house or send things, so no role but an admin's (`*`) has it.
   */
  "skills",
  /**
   * Components: outside systems an admin plugged in (lib/components.ts). Only
   * the ceiling, as the car scopes are: what someone reaches of a component
   * is what was shared with them, and an admin needs a share too.
   */
  "components",
] as const;

export type Scope = (typeof SCOPES)[number];

/** Everything, including capabilities that do not exist yet. */
export const WILDCARD = "*";

export type Grant = Scope | typeof WILDCARD;

const KNOWN = new Set<string>(SCOPES);

function isScope(v: unknown): v is Grant {
  return typeof v === "string" && (v === WILDCARD || KNOWN.has(v));
}

/**
 * What two sets of grants both allow: a member's device reaches only what the
 * device was given AND what its owner may (lib/auth.ts).
 */
export function narrow(a: readonly Grant[], b: readonly Grant[]): Grant[] {
  if (a.includes(WILDCARD)) return [...b];
  if (b.includes(WILDCARD)) return [...a];
  return a.filter((g) => b.includes(g));
}

/**
 * Whether `have` reaches all that `need` does. A device may only see, run or
 * change background work (routines, jobs) no stronger than itself, or that
 * it made (lib/context.ts mayWork).
 */
export function covers(have: readonly Grant[], need: readonly Grant[]): boolean {
  if (have.includes(WILDCARD)) return true;
  return !need.includes(WILDCARD) && need.every((g) => have.includes(g));
}

/**
 * What background work someone set going may reach now (a routine's ask, a
 * job's steps): what it was given, and no more than its maker still may, so
 * what an admin took from them is taken from their work too. Null when they
 * have left; as given when who they are could not be looked up.
 */
export function reachNow(given: readonly Grant[], view: { scopes?: readonly Grant[] | null } | null): Grant[] | null {
  if (!view) return [...given];
  return view.scopes ? narrow(given, view.scopes) : null;
}

/** Drop anything unrecognised rather than failing — a stored grant may predate a rename. */
export function saneGrants(raw: unknown): Grant[] {
  if (!Array.isArray(raw)) return [];
  const out: Grant[] = [];
  for (const g of raw) if (isScope(g) && !out.includes(g)) out.push(g);
  return out;
}

/**
 * Does this set of grants cover that scope?
 *
 * The wildcard is the whole reason this is a function rather than a `Set.has`:
 * a device granted `*` picks up new capabilities the moment they are added,
 * with no token re-issue. That is the intent for a personally-owned device, and
 * it is also the sharpest edge in the design — see docs/api.md.
 */
export function allows(grants: readonly Grant[], needed: Scope): boolean {
  return grants.includes(WILDCARD) || grants.includes(needed);
}

/** The same grants for somewhere with nothing to show things on: a wildcard becomes every scope but the screen. */
export function withoutScreen(grants: readonly Grant[]): Grant[] {
  return grants.includes(WILDCARD) ? SCOPES.filter((s) => s !== "screen") : grants.filter((g) => g !== "screen");
}

/* ---------- the HTTP surface --------------------------------------------- */

/**
 * `"owner"` means no device token may reach it, whatever it holds.
 * `"any"` means an authenticated caller of any kind may.
 */
/**
 * "person": something a signed-in person does for themselves — linking their
 * own Google or Spotify, their usage, the family's pages. Any member may; a
 * device may not, whatever its scopes.
 */
export type RouteRequirement = Scope | "owner" | "any" | "person";

/**
 * What a path requires.
 *
 * This MUST mirror the order in index.ts, which matches some paths by prefix
 * *before* the exact switch — so `/api/mcpanything` lands in `handleMcp`. If the
 * table below only matched exact paths, a device would slip through that gap
 * into the broadest-reach handler in the codebase.
 *
 * Unmatched paths resolve to `"owner"`. Every route added in future is therefore
 * closed to devices until someone deliberately opens it, which is the correct
 * direction for that mistake to fail in.
 */
export function requiredScope(pathname: string, method: string): RouteRequirement {
  const m = method.toUpperCase();

  // Prefix matches first, exactly as the router does them.
  if (pathname.startsWith("/api/mcp")) return "owner";
  // Each person links their own Spotify and Google (lib/context.ts). Linking,
  // unlinking and inspecting the grant affect the credential itself, so a
  // device, even one with `mail`, gets the tools and nothing else.
  if (pathname.startsWith("/api/spotify")) return "person";
  // A draft's Send (lib/mail-draft.ts): as far as mail_send reaches, and from their own mailbox only.
  if (pathname === "/api/google/drafts/send") return "mail";
  if (pathname.startsWith("/api/google")) return "person";
  // Each person's own memory (and, with ?book=family, the family's: the route
  // checks `family` for changing that). Devices only read here (routes/memory.ts).
  if (pathname.startsWith("/api/memory")) {
    if (pathname === "/api/memory/search") return "memory.read";
    if (pathname === "/api/memory") return m === "GET" ? "memory.read" : "memory.write";
    if (pathname === "/api/memory/move") return "memory.write";
    // One from Recently forgotten put back: what Jarvis learned by itself and they did not want, undone.
    if (pathname === "/api/memory/back") return "memory.write";
    // Read from their calendar, so a person's alone: the route checks `calendar`.
    if (pathname === "/api/memory/work") return "person";
    if (pathname === "/api/memory/true" || pathname === "/api/memory/specialties" || pathname.startsWith("/api/memory/specialties/") || pathname === "/api/memory/past") return m === "GET" ? "memory.read" : "memory.write";
    return "owner";
  }
  // Each person's own devices; an admin's view is everyone's (routes/v1.ts). Never a device's.
  if (pathname.startsWith("/api/v1/devices")) return "person";
  // Which model reads the house and the mailbox. Covered by the default below
  // anyway; stated so nobody later mistakes it for something a device may set.
  if (pathname.startsWith("/api/router")) return "owner";
  // Every credential Jarvis holds. Covered by the default too; stated so it is
  // never mistaken for something a device may read or change.
  if (pathname.startsWith("/api/settings")) return "owner";
  // Which devices get notifications, and every recent alert's text.
  if (pathname.startsWith("/api/alerts")) return "owner";

  // The family: each route checks for itself what a member may do there, and a
  // device may do none of it (routes/hub.ts).
  if (pathname.startsWith("/api/hub/")) return "person";
  // What Jarvis cost: each person their own, the admins everyone's (routes/usage.ts).
  if (pathname === "/api/usage") return "person";

  switch (pathname) {
    // How any client checks a credential, so it cannot itself need a scope.
    case "/api/health":
      return "any";

    case "/api/delegate":
    case "/api/v1/ask":
    case "/api/v1/stream":
    // Even Realities G2 glasses: the same delegation in the shape their app reads.
    case "/api/v1/chat/completions":
    // Grok and other MCP clients: /ask as an MCP tool (lib/mcp-server.ts).
    case "/api/v1/mcp":
      return "ask";

    case "/api/session":
    case "/api/tts":
    case "/api/voices":
    // Push-to-talk. It also needs `ask`, checked in the route: it asks things.
    case "/api/v1/voice":
    // How long a live session was open, reported by its screen for Usage.
    case "/api/v1/usage/live":
      return "voice";

    case "/api/map":
    case "/api/image":
    case "/api/page":
      return "screen";
    // Sharing a page is a person's, and only an admin's (routes/page.ts checks). The page itself,
    // /api/v1/p/<id>, is served before this gate, opened by the proof its link carries.
    case "/api/page/share":
      return "person";

    // Receiving alerts, and raising one. The same scope for both: a device
    // that may be told things may also ask to be told something. A skill's
    // answer, /api/v1/bot/<token>, is served before this gate, as a page is;
    // so is what a component reports, /api/v1/component/events.
    case "/api/v1/events":
    case "/api/v1/events/ticket":
    case "/api/v1/push":
    case "/api/v1/notify":
    case "/api/v1/alerts":
      return "alerts";

    // Routines: listing, making and changing them, and sending the events
    // that set them off. A routine's question runs with its creator's grants,
    // so this does not widen what a device can reach.
    case "/api/v1/routines":
    case "/api/v1/routines/run":
    case "/api/v1/routines/runs":
    case "/api/v1/trigger":
    // A person's places, which their phone sets routines off at (routes/spots.ts).
    case "/api/v1/places":
      return "routines";

    // Background jobs. A job asks things, so `ask`; one for Hermes also needs
    // `hermes`, checked in the route. Each runs with its creator's grants.
    case "/api/v1/jobs":
    case "/api/v1/jobs/cancel":
    case "/api/v1/jobs/key":
    case "/api/v1/jobs/card":
    case "/api/v1/jobs/tell":
    case "/api/v1/jobs/csv":
    case "/api/v1/jobs/file":
      return "ask";
    // The projects they may be in (routes/projects.ts): its person's own, as what is saved about them is.
    case "/api/v1/projects":
    case "/api/v1/projects/file":
      return m === "GET" ? "memory.read" : "memory.write";

    // What jobs built and a tap published (routes/sites.ts): for whoever may have one built.
    case "/api/v1/sites":
      return "workshop";
    // A Mac's build for a job (routes/computer.ts): what it says of it, what it made, and a repository's files to start from;
    // and a background command's end; by that Mac, whose device holds `computer`.
    case "/api/v1/computer/build":
    case "/api/v1/computer/build/file":
    case "/api/v1/computer/build/source":
    case "/api/v1/computer/command":
      return "computer";

    // Jarvis's component in Home Assistant: what to watch, and what changed. The route
    // takes these from the owner's devices and admins only: they are the house's.
    case "/api/v1/house/watch":
    case "/api/v1/house/events":
      return "home";
    case "/api/camera":
      return "home";

    // The browser under a person's own hands: its screen, and their taps and typing (routes/browser.ts).
    // …and the sign-ins they saved for it, which a device never sees (the route checks).
    case "/api/browser/screen":
    case "/api/browser/input":
    case "/api/browser/logins":
    case "/api/browser/alone":
      return "browser";

    // Skills and their keys (routes/skills.ts): an admin's, as the settings are.
    case "/api/skills":
      return "owner";
    // Components, their keys, what each offers and who reaches it (routes/components.ts): an admin's too.
    case "/api/components":
      return "owner";
    // The owner's handled ledger (routes/handled.ts). Covered by the default too; stated so it is never opened
    // to a device or a member. The route narrows it further, to the owner alone among admins.
    case "/api/facebook/handled":
      return "owner";
    // The comment-row structure diagnostic (routes/facebook-targets.ts): the same, and narrowed the same way.
    // Not "browser": holding that scope does not open this to a member or a device.
    case "/api/facebook/targets":
      return "owner";
    // The no-send routing preview (routes/facebook-routing.ts): the two above together, narrowed the same way.
    case "/api/facebook/routing":
      return "owner";
    // Facebook replies' status, no-send preflight, profile-card diagnostic, enable and disable (routes/facebook-replies.ts): the same, narrowed the same way.
    case "/api/facebook/replies":
      return "owner";

    // Diagnostics, the stored probe runs, the data export and moving another Jarvis here are the owner's business.
    case "/api/export":
    case "/api/move/import":
    case "/api/diag":
    case "/api/probe":
      return "owner";

    default:
      return "owner";
  }
}

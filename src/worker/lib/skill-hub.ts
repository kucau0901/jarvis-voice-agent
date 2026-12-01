import type { Env } from "../types.ts";
import { fetchPublic, pageUrl } from "./page-look.ts";
import { MAX_FILE, MAX_MD, MAX_OF_ONE, MAX_ZIP, draftOf, skillInZip, type Draft, type Provenance } from "./specialty-more.ts";
import { textIn } from "./skill-md.ts";
import { sha256Hex } from "./devices.ts";
import { b64u, fromB64u } from "./webauthn.ts";
import type { ZipFile } from "./zip.ts";

/**
 * The skill hub: skills other agents share as a SKILL.md (agentskills.io),
 * found where Hermes finds them: its makers' own and the repositories it
 * trusts on GitHub (its taps), skills.sh and ClawHub, or opened from an
 * address: a GitHub folder, a SKILL.md's address, or a site's
 * /.well-known/skills. For admins, in Memory → Specialties
 * (routes/specialties.ts); never a tool a model can call.
 *
 * Nothing found is kept here. What is opened comes back as a draft, shown
 * whole with its trust and what to read closely (lib/skill-scan.ts), and is
 * kept only when the admin saves it. Where it came from is signed here
 * (signFrom), so the form cannot say it came from somewhere it did not, and
 * its hash is what "Check for update" compares. Only public https addresses
 * are fetched, redirects included (pageUrl), with no account and no secret.
 */

type Trust = Provenance["trust"];

/** Hermes's makers' own and the repositories Hermes trusts, as Hermes reads them (its taps). */
const TAPS: { repo: string; folder: string }[] = [
  { repo: "NousResearch/hermes-agent", folder: "optional-skills" },
  { repo: "NousResearch/hermes-agent", folder: "skills" },
  { repo: "openai/skills", folder: "skills/.curated" },
  { repo: "openai/skills", folder: "skills/.system" },
  { repo: "anthropics/skills", folder: "skills" },
  { repo: "huggingface/skills", folder: "skills" },
  { repo: "NVIDIA/skills", folder: "skills" },
];
const OFFICIAL = "nousresearch/hermes-agent";
const TRUSTED = new Set(["openai/skills", "anthropics/skills", "huggingface/skills", "nvidia/skills"]);

export const trustOf = (repo: string): Trust => (repo.toLowerCase() === OFFICIAL ? "official" : TRUSTED.has(repo.toLowerCase()) ? "trusted" : "community");

const HEADERS = { "user-agent": "Jarvis skill hub", accept: "application/json, text/plain;q=0.9, */*;q=0.5" };
/** A repository's list of files, read once in a while: GitHub answers 60 an hour to an address with no account. */
const TREE_MS = 6 * 3_600_000;
const MAX_TREE = 8_000_000;
const MAX_TREES = 12;
/** One look, its requests together, ends by then: a slow source cannot hold it. */
const OPEN_MS = 60_000;
const SEARCH_MS = 30_000;
/** Files brought in one look: a Worker on the free plan makes at most 50 requests for one. */
const MAX_FETCHED = 40;
/** Found by name in the taps, and asked of skills.sh and ClawHub each. */
const MAX_TAP_FOUND = 20;
const MAX_ASKED = 10;
const WELL_KNOWN = "/.well-known/skills";

const SEG = /^(?!\.{1,2}$)[\w.-]{1,100}$/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** Where a skill is, as a person gives it or a search found it. */
export type Address =
  | { kind: "github"; repo: string; path: string }
  | { kind: "skills-sh"; repo: string; skill: string }
  | { kind: "clawhub"; owner: string; slug: string }
  | { kind: "url"; url: string }
  | { kind: "well-known"; base: string; name: string };

/** One found: `id` is what opens it. Its name and what it says of itself are someone else's words, shown, never followed. */
export interface Found {
  id: string;
  name: string;
  about: string;
  where: string;
  trust: Trust;
  installs?: number;
  url: string;
}

const segs = (path: string): string[] | null => {
  const parts = path.split("/").filter(Boolean);
  return parts.every((p) => SEG.test(p)) ? parts : null;
};

const github = (parts: readonly string[]): Address | null =>
  parts.length >= 2 && OWNER.test(parts[0]!) && SEG.test(parts[1]!) && parts.every((p) => SEG.test(p))
    ? { kind: "github", repo: `${parts[0]}/${parts[1]}`, path: parts.slice(2).join("/") }
    : null;

const withoutSkillMd = (p: readonly string[]): readonly string[] => (/^skill\.md$/i.test(p.at(-1) ?? "") ? p.slice(0, -1) : p);

/** An address on a host the hub knows is read as that host's, or not at all: never fetched as a page. */
function fromUrl(u: URL): Address | null {
  const parts = segs(u.pathname);
  const host = u.hostname.toLowerCase();
  if (host === "github.com") {
    // owner/repo, or owner/repo/tree|blob|raw/<ref>/path: the default branch is read, whatever the ref (of one word).
    const path = parts && parts.length > 4 && ["tree", "blob", "raw"].includes(parts[2]!) ? parts.slice(4) : [];
    return parts ? github([...parts.slice(0, 2), ...withoutSkillMd(path)]) : null;
  }
  if (host === "raw.githubusercontent.com") {
    if (!parts || parts.length < 4) return null;
    // owner/repo/<ref>/path, the ref as refs/heads/<branch> where GitHub's Raw button lands.
    const rest = parts[2] === "refs" && (parts[3] === "heads" || parts[3] === "tags") ? parts.slice(5) : parts.slice(3);
    return github([...parts.slice(0, 2), ...withoutSkillMd(rest)]);
  }
  if (host === "skills.sh") return parts?.length === 3 && OWNER.test(parts[0]!) ? { kind: "skills-sh", repo: `${parts[0]}/${parts[1]}`, skill: parts[2]! } : null;
  if (host === "clawhub.ai") return parts && (parts.length === 2 || (parts.length === 3 && parts[1] === "skills")) ? { kind: "clawhub", owner: parts[0]!, slug: parts.at(-1)! } : null;
  const at = u.pathname.indexOf(`${WELL_KNOWN}/`);
  if (at >= 0 || u.pathname === WELL_KNOWN || u.pathname === "/") {
    const base = `${u.origin}${at >= 0 ? u.pathname.slice(0, at) : ""}${WELL_KNOWN}`;
    const name = at >= 0 ? u.pathname.slice(at + WELL_KNOWN.length + 1).split("/")[0]! : "";
    if (name && name !== "index.json" && !SEG.test(name)) return null;
    return { kind: "well-known", base, name: name === "index.json" ? "" : name };
  }
  return { kind: "url", url: u.toString() };
}

/**
 * Where a skill is, from what a person typed or a search's id: `github:`,
 * `skills-sh:`, `clawhub:`, `url:` or `well-known:` and what names it there,
 * an address on GitHub, skills.sh or ClawHub, a site, a SKILL.md's address,
 * or owner/repo/path. Null for words to look for, or an address Jarvis does
 * not fetch.
 */
export function addressOf(raw: string): Address | null {
  const q = raw.trim();
  const pre = /^(github|skills-sh|clawhub|url|well-known):(.+)$/.exec(q);
  if (pre) {
    const kind = pre[1];
    const rest = pre[2]!;
    if (kind === "url" || kind === "well-known") {
      const u = pageUrl(rest);
      if (!u) return null;
      if (kind === "url") return { kind: "url", url: u.toString() };
      const a = fromUrl(u);
      return a?.kind === "well-known" && a.name ? a : null;
    }
    const parts = segs(rest);
    if (!parts) return null;
    if (kind === "github") return github(parts);
    if (kind === "skills-sh") return parts.length === 3 && OWNER.test(parts[0]!) ? { kind: "skills-sh", repo: `${parts[0]}/${parts[1]}`, skill: parts[2]! } : null;
    return parts.length === 2 ? { kind: "clawhub", owner: parts[0]!, slug: parts[1]! } : null;
  }
  if (/^https?:\/\//i.test(q)) {
    const u = pageUrl(q);
    return u ? fromUrl(u) : null;
  }
  return /^[\w.-]+\/[\w.-]+(\/[\w.-]+)*\/?$/.test(q) ? github(q.split("/").filter(Boolean)) : null;
}

/** What opens it again, and what its provenance's identifier is after the colon. */
export function idOf(a: Address): string {
  if (a.kind === "github") return `github:${a.repo}${a.path ? `/${a.path}` : ""}`;
  if (a.kind === "skills-sh") return `skills-sh:${a.repo}/${a.skill}`;
  if (a.kind === "clawhub") return `clawhub:${a.owner}/${a.slug}`;
  if (a.kind === "url") return `url:${a.url}`;
  return `well-known:${a.base}/${a.name}`;
}

const kb = (n: number): string => (n >= 1_000_000 ? `${n / 1_000_000} MB` : `${Math.round(n / 1000)} KB`);

/** Why an address gave nothing, in words; `big` when what is there is over what may be brought, which is the same each time. */
interface Miss {
  why: string;
  big?: true;
}
const missed = (b: Uint8Array | Miss): b is Miss => !(b instanceof Uint8Array);

/** A body, read until it comes to more than `max` bytes, whatever its headers say; null when it does. */
async function bodyOf(res: Response, max: number): Promise<Uint8Array | null> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** What a public address holds, up to `max` bytes; why not, in words. */
async function bytesAt(raw: string, max: number, f: typeof fetch, missing?: string): Promise<Uint8Array | Miss> {
  const url = pageUrl(raw);
  if (!url) return { why: `${raw} is not a public https address` };
  try {
    const res = await fetchPublic(url, { headers: HEADERS, signal: AbortSignal.timeout(20_000) }, f);
    if (typeof res === "string") return { why: `${url.host} ${res}` };
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 404) return { why: missing ?? `there is nothing at ${url.host}${url.pathname}` };
      return { why: res.status === 403 || res.status === 429 ? `${url.host} is being asked too often: try again in an hour` : `${url.host} answered ${res.status}` };
    }
    const big: Miss = { why: `what is at ${url.host}${url.pathname} is over ${kb(max)}`, big: true };
    if (Number(res.headers.get("content-length") ?? 0) > max) {
      await res.body?.cancel();
      return big;
    }
    return (await bodyOf(res, max)) ?? big;
  } catch {
    return { why: `${url.host} did not answer` };
  }
}

/** Every request of one look ends by `ms` from now at the latest. */
function within(f: typeof fetch, ms: number): typeof fetch {
  const deadline = AbortSignal.timeout(ms);
  return (input, init) => f(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
}

async function jsonAt(raw: string, max: number, f: typeof fetch, missing?: string): Promise<unknown> {
  const b = await bytesAt(raw, max, f, missing);
  if (missed(b)) return b.why;
  try {
    return JSON.parse(new TextDecoder().decode(b)) as unknown;
  } catch {
    return `${new URL(raw).host} did not answer in JSON`;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 300): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

interface Blob {
  path: string;
  size: number;
}
const trees = new Map<string, { at: number; blobs: Blob[]; truncated: boolean }>();

/** The files of a folder of a repository (the whole of it for ""), by their place under it, on its default branch. */
async function treeOf(repo: string, folder: string, f: typeof fetch, now: number): Promise<{ blobs: Blob[]; truncated: boolean } | string> {
  const key = `${repo.toLowerCase()}:${folder}`;
  const had = trees.get(key);
  if (had && now - had.at < TREE_MS) return had;
  const t = await jsonAt(`https://api.github.com/repos/${repo}/git/trees/HEAD${folder ? `:${folder}` : ""}?recursive=1`, MAX_TREE, f, folder ? `there is no ${folder} in it` : "there is no such repository");
  if (typeof t === "string") return t;
  if (!isObj(t) || !Array.isArray(t.tree)) return `GitHub did not list ${repo}`;
  const blobs = t.tree.filter(isObj).filter((e) => e.type === "blob" && typeof e.path === "string").map((e) => ({ path: e.path as string, size: typeof e.size === "number" ? e.size : 0 }));
  const got = { at: now, blobs, truncated: t.truncated === true };
  trees.delete(key);
  trees.set(key, got);
  if (trees.size > MAX_TREES) trees.delete(trees.keys().next().value!);
  return got;
}

/** Looked for by name in the taps, and asked of skills.sh and ClawHub; or, for an address, what is there. Sources that did not answer are said. */
export async function searchHub(q: string, now: number, fetchImpl: typeof fetch = fetch): Promise<{ found: Found[]; notes: string[] }> {
  const f = within(fetchImpl, SEARCH_MS);
  const a = addressOf(q);
  if (a) return addressed(a, now, f);
  if (/^https?:\/\//i.test(q.trim())) return { found: [], notes: ["Only a public https address is opened."] };
  const words = q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
  if (!words.length) return { found: [], notes: ["Say what to look for."] };
  const notes: string[] = [];
  const [taps, sh, claw] = await Promise.all([
    Promise.all(TAPS.map(async (tap) => ({ tap, tree: await treeOf(tap.repo, tap.folder, f, now) }))),
    jsonAt(`https://skills.sh/api/search?q=${encodeURIComponent(q.trim())}&limit=${MAX_ASKED}`, 1_000_000, f),
    jsonAt(`https://clawhub.ai/api/v1/search?q=${encodeURIComponent(q.trim())}&limit=${MAX_ASKED}`, 2_000_000, f),
  ]);
  const found: Found[] = [];
  const seenAt = new Set<string>();
  const unread = taps.filter((t) => typeof t.tree === "string").map((t) => t.tap.repo);
  if (unread.length) notes.push(`GitHub did not list ${[...new Set(unread)].join(", ")} just now.`);
  for (const { tap, tree } of taps) {
    if (typeof tree === "string") continue;
    for (const b of tree.blobs) {
      if (!/(^|\/)SKILL\.md$/.test(b.path)) continue;
      const folder = b.path.slice(0, -"SKILL.md".length).replace(/\/$/, "");
      if (!folder || !words.every((w) => folder.toLowerCase().includes(w))) continue;
      const name = folder.split("/").at(-1)!;
      seenAt.add(`${tap.repo}/${name}`.toLowerCase());
      found.push({ id: `github:${tap.repo}/${tap.folder}/${folder}`, name, about: "", where: tap.repo, trust: trustOf(tap.repo), url: `https://github.com/${tap.repo}/tree/HEAD/${tap.folder}/${folder}` });
    }
  }
  found.splice(MAX_TAP_FOUND);
  if (isObj(sh) && Array.isArray(sh.skills)) {
    for (const s of sh.skills.filter(isObj).slice(0, MAX_ASKED)) {
      const id = addressOf(`skills-sh:${str(s.id)}`);
      if (id?.kind !== "skills-sh" || seenAt.has(`${id.repo}/${id.skill}`.toLowerCase())) continue;
      found.push({ id: idOf(id), name: str(s.name, 100) || id.skill, about: "", where: `skills.sh · ${id.repo}`, trust: trustOf(id.repo), ...(typeof s.installs === "number" ? { installs: s.installs } : {}), url: `https://skills.sh/${id.repo}/${id.skill}` });
    }
  } else notes.push("skills.sh did not answer just now.");
  if (isObj(claw) && Array.isArray(claw.results)) {
    for (const s of claw.results.filter(isObj).slice(0, MAX_ASKED)) {
      const install = isObj(s.install) ? s.install : {};
      const id = install.kind === "clawhub" ? addressOf(`clawhub:${str(install.reference)}`) : null;
      if (id?.kind !== "clawhub") continue;
      const flagged = isObj(s.native) && isObj(s.native.skill) && s.native.skill.isSuspicious === true;
      found.push({ id: idOf(id), name: str(s.displayName, 100) || id.slug, about: `${flagged ? "ClawHub marks it suspicious. " : ""}${str(s.summary)}`, where: `ClawHub · ${id.owner}`, trust: "community", ...(typeof s.downloads === "number" ? { installs: s.downloads } : {}), url: `https://clawhub.ai/${id.owner}/skills/${id.slug}` });
    }
  } else notes.push("ClawHub did not answer just now.");
  return { found, notes };
}

/** What is at an address: the skills of a repository or a site, or the one there. */
async function addressed(a: Address, now: number, f: typeof fetch): Promise<{ found: Found[]; notes: string[] }> {
  if (a.kind === "github" && !a.path) {
    const tree = await treeOf(a.repo, "", f, now);
    if (typeof tree === "string") return { found: [], notes: [`${a.repo}: ${tree}.`] };
    const found = tree.blobs
      .filter((b) => /(^|\/)SKILL\.md$/.test(b.path))
      .map((b) => b.path.slice(0, -"SKILL.md".length).replace(/\/$/, ""))
      .map((folder): Found => ({ id: idOf({ kind: "github", repo: a.repo, path: folder }), name: folder.split("/").at(-1) || a.repo.split("/")[1]!, about: folder, where: a.repo, trust: trustOf(a.repo), url: `https://github.com/${a.repo}${folder ? `/tree/HEAD/${folder}` : ""}` }));
    return { found, notes: found.length ? (tree.truncated ? ["GitHub listed only part of it: it is very large."] : []) : [`There is no SKILL.md in ${a.repo}.`] };
  }
  if (a.kind === "well-known" && !a.name) {
    const index = await jsonAt(`${a.base}/index.json`, 1_000_000, f);
    if (typeof index === "string") return { found: [], notes: [`${new URL(a.base).host} shares no skills: ${index}.`] };
    const skills = isObj(index) && Array.isArray(index.skills) ? index.skills.filter(isObj) : [];
    const found = skills
      .map((s) => ({ s, name: str(s.name, 100) }))
      .filter(({ name }) => SEG.test(name))
      .map(({ s, name }): Found => ({ id: idOf({ ...a, name }), name, about: str(s.description), where: new URL(a.base).host, trust: "community", url: `${a.base}/${name}/SKILL.md` }));
    return { found, notes: found.length ? [] : [`${new URL(a.base).host} lists no skills.`] };
  }
  const id = idOf(a);
  const name = a.kind === "github" ? a.path.split("/").at(-1)! : a.kind === "skills-sh" ? a.skill : a.kind === "clawhub" ? a.slug : a.kind === "well-known" ? a.name : new URL(a.url).pathname.split("/").filter(Boolean).at(-1) ?? id;
  const repo = a.kind === "github" || a.kind === "skills-sh" ? a.repo : "";
  return { found: [{ id, name, about: "", where: repo || (a.kind === "clawhub" ? `ClawHub · ${a.owner}` : new URL(urlOf(a)).host), trust: repo ? trustOf(repo) : "community", url: urlOf(a) }], notes: [] };
}

function urlOf(a: Address): string {
  if (a.kind === "github") return `https://github.com/${a.repo}${a.path ? `/tree/HEAD/${a.path}` : ""}`;
  if (a.kind === "skills-sh") return `https://skills.sh/${a.repo}/${a.skill}`;
  if (a.kind === "clawhub") return `https://clawhub.ai/${a.owner}/skills/${a.slug}`;
  if (a.kind === "url") return a.url;
  return `${a.base}/${a.name}/SKILL.md`;
}

interface Bundle {
  md: Uint8Array;
  files: ZipFile[];
  /** What was not brought, in words. */
  left: string[];
  fallback: string;
}

const encPath = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

/** A skill's folder in a repository: its SKILL.md and as many of its files as one look brings. */
async function fromRepo(repo: string, root: string, folder: string, blobs: readonly Blob[], f: typeof fetch): Promise<Bundle | string> {
  const at = folder ? `${folder}/` : "";
  const mine = blobs.filter((b) => b.path.startsWith(at)).map((b) => ({ ...b, name: b.path.slice(at.length) }));
  const md = mine.find((b) => b.name === "SKILL.md");
  if (!md) return `there is no SKILL.md in ${[repo, root, folder].filter(Boolean).join("/")}`;
  const raw = (path: string) => `https://raw.githubusercontent.com/${repo}/HEAD/${encPath([root, path].filter(Boolean).join("/"))}`;
  const mdBytes = await bytesAt(raw(md.path), MAX_MD, f);
  if (missed(mdBytes)) return mdBytes.why;
  const others = mine.filter((b) => b !== md && !b.name.split("/").some((p) => p.startsWith(".git")));
  const tooBig = others.filter((b) => b.size > MAX_FILE);
  const want: typeof others = [];
  let total = 0;
  for (const b of others) {
    if (b.size > MAX_FILE || want.length >= MAX_FETCHED || total + b.size > MAX_OF_ONE) continue;
    want.push(b);
    total += b.size;
  }
  const files: ZipFile[] = [];
  const failed: string[] = [];
  for (let i = 0; i < want.length; i += 6) {
    await Promise.all(want.slice(i, i + 6).map(async (b) => {
      const bytes = await bytesAt(raw(b.path), MAX_FILE, f);
      if (missed(bytes)) failed.push(b.name);
      else files.push({ name: b.name, bytes });
    }));
  }
  // Brought in part, it would read as changed there, and be kept without what did not come.
  if (failed.length) return `${failed.length} of its files could not be brought just now (${failed.slice(0, 3).join(", ")}): try again later`;
  files.sort((x, y) => (x.name < y.name ? -1 : 1));
  const left: string[] = [];
  if (tooBig.length) left.push(`${tooBig.length} of its files ${tooBig.length === 1 ? "is" : "are"} over ${kb(MAX_FILE)}, so ${tooBig.length === 1 ? "it was" : "they were"} left out: ${tooBig.slice(0, 5).map((b) => b.name).join(", ")}.`);
  const rest = others.length - tooBig.length - want.length;
  if (rest > 0) left.push(`${rest} more of its files were left out: one look brings ${MAX_FETCHED}, or ${kb(MAX_OF_ONE)}.`);
  return { md: mdBytes, files, left, fallback: (folder || root).split("/").at(-1) || repo.split("/")[1]! };
}

async function bundleOf(a: Address, f: typeof fetch, now: number): Promise<Bundle | string> {
  if (a.kind === "github") {
    const tree = await treeOf(a.repo, a.path, f, now);
    return typeof tree === "string" ? `${a.repo}: ${tree}` : fromRepo(a.repo, a.path, "", tree.blobs, f);
  }
  if (a.kind === "skills-sh") {
    // skills.sh names a skill in a repository: its folder is found by its name.
    const tree = await treeOf(a.repo, "", f, now);
    if (typeof tree === "string") return `${a.repo}: ${tree}`;
    const want = a.skill.toLowerCase();
    const at = tree.blobs
      .map((b) => b.path)
      .filter((p) => p.toLowerCase().endsWith(`/${want}/skill.md`) || p.toLowerCase() === `${want}/skill.md`)
      .sort((x, y) => x.length - y.length)[0];
    // A repository of one skill, at its root, by whatever name skills.sh gives it.
    const only = tree.blobs.filter((b) => /(^|\/)SKILL\.md$/.test(b.path));
    const folder = at ? at.slice(0, -"/SKILL.md".length) : only.length === 1 && only[0]!.path === "SKILL.md" ? "" : null;
    return folder === null ? `${a.skill} could not be found in ${a.repo}` : fromRepo(a.repo, "", folder, tree.blobs, f);
  }
  if (a.kind === "clawhub") {
    const q = `slug=${encodeURIComponent(a.slug)}&owner=${encodeURIComponent(a.owner)}`;
    const detail = await jsonAt(`https://clawhub.ai/api/v1/skills/${encodeURIComponent(a.slug)}?owner=${encodeURIComponent(a.owner)}`, 1_000_000, f);
    if (typeof detail === "string") return `ClawHub: ${detail}`;
    const version = isObj(detail) && isObj(detail.latestVersion) ? str(detail.latestVersion.version, 40) : "";
    if (!/^[\w.+-]+$/.test(version)) return `ClawHub has no version of ${a.owner}/${a.slug}`;
    const zip = await bytesAt(`https://clawhub.ai/api/v1/download?${q}&version=${encodeURIComponent(version)}`, MAX_ZIP, f);
    if (missed(zip)) return `ClawHub: ${zip.why}`;
    const z = await skillInZip(zip);
    return typeof z === "string" ? `ClawHub: ${z}` : { md: z.md, files: z.files, left: [`ClawHub's version ${version}.`], fallback: a.slug };
  }
  if (a.kind === "url") {
    const md = await bytesAt(a.url, MAX_MD, f);
    if (missed(md)) return md.why;
    const text = textIn(md);
    const names = text !== null && /\]\((?!https?:|#|mailto:)[^)\s]+\)/.test(text);
    const segsOf = new URL(a.url).pathname.split("/").filter(Boolean);
    const last = segsOf.at(-1) ?? "";
    return { md, files: [], left: names ? ["It names files beside it, which an address alone does not bring."] : [], fallback: (/^skill\.md$/i.test(last) ? segsOf.at(-2) : last.replace(/\.md$/i, "")) ?? "" };
  }
  const index = await jsonAt(`${a.base}/index.json`, 1_000_000, f);
  if (typeof index === "string") return index;
  const entry = (isObj(index) && Array.isArray(index.skills) ? index.skills.filter(isObj) : []).find((s) => s.name === a.name);
  if (!entry) return `${new URL(a.base).host} lists no skill called ${a.name}`;
  const listed = (Array.isArray(entry.files) ? entry.files : []).filter((p): p is string => typeof p === "string" && p !== "SKILL.md" && segs(p) !== null);
  const md = await bytesAt(`${a.base}/${a.name}/SKILL.md`, MAX_MD, f);
  if (missed(md)) return md.why;
  const got: { name: string; bytes: Uint8Array | Miss }[] = [];
  for (let i = 0; i < Math.min(listed.length, MAX_FETCHED); i += 6) {
    got.push(...(await Promise.all(listed.slice(i, Math.min(i + 6, MAX_FETCHED)).map(async (p) => ({ name: p, bytes: await bytesAt(`${a.base}/${a.name}/${encPath(p)}`, MAX_FILE, f) })))));
  }
  const failed = got.filter((g) => missed(g.bytes) && !g.bytes.big).map((g) => g.name);
  if (failed.length) return `${failed.length} of its files could not be brought just now (${failed.slice(0, 3).join(", ")}): try again later`;
  const files: ZipFile[] = [];
  const tooBig: string[] = [];
  let total = 0;
  for (const g of got) {
    if (missed(g.bytes) || total + g.bytes.length > MAX_OF_ONE) tooBig.push(g.name);
    else {
      files.push({ name: g.name, bytes: g.bytes });
      total += g.bytes.length;
    }
  }
  const left: string[] = [];
  if (tooBig.length) left.push(`${tooBig.length} of its files were left out, over ${kb(MAX_FILE)} each or ${kb(MAX_OF_ONE)} in all: ${tooBig.slice(0, 5).join(", ")}.`);
  if (listed.length > MAX_FETCHED) left.push(`${listed.length - MAX_FETCHED} more of its files were left out: one look brings ${MAX_FETCHED}.`);
  return { md, files, left, fallback: a.name };
}

const TRUST_SAYS: Record<Trust, string> = {
  official: "official: from Hermes's makers",
  trusted: "trusted: from a repository Hermes trusts",
  community: "community: anyone can publish there. Read all of it before you save it",
  family: "family",
};

/** Of a skill as it came, its SKILL.md and files: what an update is told apart by. */
export async function digestOf(md: Uint8Array, files: readonly ZipFile[]): Promise<string> {
  const enc = new TextEncoder();
  const parts = [md, ...[...files].sort((x, y) => (x.name < y.name ? -1 : 1)).flatMap((f) => [enc.encode(`\0${f.name}\0`), f.bytes])];
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return sha256Hex(all.buffer);
}

/** A skill brought from where it is, as a draft to read over, and where it came from, signed; why not, in words. Keeps nothing. */
export const NOT_AN_ADDRESS = "that is not a skill's address";

export async function openHub(env: Env, id: string, now: number, f: typeof fetch = fetch): Promise<{ draft: Draft; from: Provenance; sig: string } | string> {
  const a = addressOf(id);
  if (!a || (a.kind === "well-known" && !a.name)) return NOT_AN_ADDRESS;
  const b = await bundleOf(a, within(f, OPEN_MS), now);
  if (typeof b === "string") return b;
  const draft = draftOf(b.md, b.files, b.fallback);
  if (typeof draft === "string") return draft;
  const repo = a.kind === "github" || a.kind === "skills-sh" ? a.repo : "";
  const from: Provenance = { kind: a.kind, identifier: idOf(a).slice(a.kind.length + 1), trust: repo ? trustOf(repo) : "community", sha256: await digestOf(b.md, b.files), at: now, url: urlOf(a) };
  draft.notes = [`From ${repo || (a.kind === "clawhub" ? "ClawHub" : new URL(from.url!).host)}, ${TRUST_SAYS[from.trust]}.`, ...b.left, ...draft.notes];
  return { draft, from, sig: await signFrom(env, from) };
}

/** A newer one of a specialty brought from elsewhere, as a draft to read over; `same` when nothing changed there. */
export async function newerOf(env: Env, from: Provenance, now: number, f: typeof fetch = fetch): Promise<{ same: true } | { draft: Draft; from: Provenance; sig: string } | string> {
  if (from.kind === "file" || from.kind === "shared") return "it came from a file or a person, so there is nowhere to look for a newer one";
  const r = await openHub(env, `${from.kind}:${from.identifier}`, now, f);
  return typeof r === "string" || r.from.sha256 !== from.sha256 ? r : { same: true };
}

const signing = async (env: Env): Promise<CryptoKey> =>
  crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`jarvis skill source v1\n${env.JARVIS_SHARED_SECRET}`)), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
const signed = (p: Provenance) => new TextEncoder().encode(JSON.stringify([p.kind, p.identifier, p.trust, p.sha256, p.at, p.url ?? ""]));

/** Where one came from, signed by the Worker: what a save sends back with it. */
export async function signFrom(env: Env, from: Provenance): Promise<string> {
  return b64u(await crypto.subtle.sign("HMAC", await signing(env), signed(from)));
}

const KINDS: readonly string[] = ["file", "github", "skills-sh", "clawhub", "url", "well-known"];
const TRUSTS: readonly string[] = ["official", "trusted", "community"];
const isKind = (v: unknown): v is Provenance["kind"] => typeof v === "string" && KINDS.includes(v);
const isTrust = (v: unknown): v is Trust => typeof v === "string" && TRUSTS.includes(v);

/** How long a draft may be read over before it is saved: past that, it is brought again, and nothing older is vouched for. */
const DRAFT_MS = 86_400_000;

/** Where a save says one came from, if the Worker signed it so, and lately; null for anything else. */
export async function fromSigned(env: Env, v: unknown, sig: unknown, now: number): Promise<Provenance | null> {
  if (!isObj(v) || typeof sig !== "string" || sig.length > 100) return null;
  const { kind, identifier, trust, sha256, at, url } = v;
  if (!isKind(kind) || typeof identifier !== "string" || identifier.length > 2_000 || !isTrust(trust)) return null;
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256) || typeof at !== "number" || !(at <= now && now - at <= DRAFT_MS) || (url !== undefined && (typeof url !== "string" || url.length > 2_100))) return null;
  const from: Provenance = { kind, identifier, trust, sha256, at, ...(url ? { url } : {}) };
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = new Uint8Array(fromB64u(sig));
  } catch {
    return null;
  }
  return (await crypto.subtle.verify("HMAC", await signing(env), bytes, signed(from))) ? from : null;
}

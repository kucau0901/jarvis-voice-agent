// What a source file actually imports: its import and export-from declarations, import() and require() calls, read
// from its tokens (comments, strings, templates and regular expressions skipped as such), never from a word appearing
// anywhere in its text. A form it does not recognise is an error, not a silence, so a check built on it cannot pass by
// missing an import. For the isolation checks in the tests; nothing in src/ uses it.

export interface Imported {
  /** How it is imported. */
  form: "import" | "import-type" | "side-effect" | "export-from" | "dynamic" | "require";
  /** The module asked for, as written. */
  spec: string;
  /** The exported names taken ("default" for a default import); "*" when the whole module is reachable (namespace, export *, import(), require()). */
  names: string[];
  /** 1-based line of the declaration. */
  line: number;
}

type Tok = { k: "id" | "str" | "num" | "p"; v: string; line: number };

const KEYWORDS_BEFORE_EXPR = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "instanceof", "yield", "await"]);

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  let line = 1;
  // Brace depths at which a template literal resumes: one per open "${".
  const resume: number[] = [];
  let depth = 0;
  const fail = (why: string): never => {
    throw new Error(`imports: ${why} at line ${line}`);
  };
  const regexOk = (): boolean => {
    const p = out[out.length - 1];
    if (!p) return true;
    if (p.k === "str" || p.k === "num") return false;
    if (p.k === "id") return KEYWORDS_BEFORE_EXPR.has(p.v);
    return !")]".includes(p.v);
  };
  const template = (): void => {
    // At the character after "`" or after the "}" closing a "${".
    while (i < src.length) {
      const c = src[i]!;
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "\n") line++;
      if (c === "`") {
        i++;
        out.push({ k: "str", v: "`", line });
        return;
      }
      if (c === "$" && src[i + 1] === "{") {
        i += 2;
        depth++;
        resume.push(depth);
        out.push({ k: "p", v: "${", line });
        return;
      }
      i++;
    }
    fail("unterminated template");
  };
  while (i < src.length) {
    const c = src[i]!;
    if (c === "\n") {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const e = src.indexOf("*/", i + 2);
      if (e < 0) fail("unterminated comment");
      for (let j = i; j < e; j++) if (src[j] === "\n") line++;
      i = e + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      let v = "";
      i++;
      while (i < src.length && src[i] !== c) {
        if (src[i] === "\n") fail("line break in a string");
        if (src[i] === "\\") {
          v += src[i + 1] ?? "";
          i += 2;
          continue;
        }
        v += src[i];
        i++;
      }
      if (i >= src.length) fail("unterminated string");
      i++;
      out.push({ k: "str", v, line });
      continue;
    }
    if (c === "`") {
      i++;
      template();
      continue;
    }
    if (c === "/" && regexOk()) {
      let cls = false;
      i++;
      while (i < src.length) {
        const d = src[i]!;
        if (d === "\n") fail("line break in a regular expression");
        if (d === "\\") {
          i += 2;
          continue;
        }
        if (d === "[") cls = true;
        else if (d === "]") cls = false;
        else if (d === "/" && !cls) break;
        i++;
      }
      i++;
      while (i < src.length && /[a-z]/.test(src[i]!)) i++;
      out.push({ k: "str", v: "/re/", line });
      continue;
    }
    const id = /^[A-Za-z_$ -￿][\w$ -￿]*/.exec(src.slice(i, i + 200));
    if (id) {
      out.push({ k: "id", v: id[0], line });
      i += id[0].length;
      continue;
    }
    const num = /^[0-9][\w.]*/.exec(src.slice(i, i + 100));
    if (num) {
      out.push({ k: "num", v: num[0], line });
      i += num[0].length;
      continue;
    }
    if (c === "{") depth++;
    if (c === "}") {
      if (resume.length && resume[resume.length - 1] === depth) {
        resume.pop();
        depth--;
        i++;
        out.push({ k: "p", v: "}", line });
        template();
        continue;
      }
      depth--;
    }
    if (c === "." && src[i + 1] === "." && src[i + 2] === ".") {
      out.push({ k: "p", v: "...", line });
      i += 3;
      continue;
    }
    out.push({ k: "p", v: c, line });
    i++;
  }
  if (resume.length) fail("unterminated template expression");
  return out;
}

/** Every import of `src`, in order. Throws on an import or export-from it cannot read. */
export function importsOf(src: string): Imported[] {
  const t = tokenize(src);
  const out: Imported[] = [];
  const is = (j: number, k: Tok["k"], v?: string): boolean => !!t[j] && t[j]!.k === k && (v === undefined || t[j]!.v === v);
  // A property (x.import, a?.require, Array.from): "?." reaches here as "?" then ".".
  const afterDot = (j: number): boolean => is(j - 1, "p", ".");
  const fail = (j: number, why: string): never => {
    throw new Error(`imports: ${why} at line ${t[j]?.line ?? "?"}`);
  };

  /** `{ a, b as c, type d, "x" as e }` from j (at "{"): the exported names, and the index after "}". */
  const braces = (j: number): [string[], number] => {
    const names: string[] = [];
    j++;
    while (!is(j, "p", "}")) {
      if (is(j, "id", "type") && (is(j + 1, "id") || is(j + 1, "str")) && !is(j + 1, "id", "as")) j++;
      if (!is(j, "id") && !is(j, "str")) fail(j, "an import list it cannot read");
      names.push(t[j]!.v);
      j++;
      if (is(j, "id", "as")) {
        if (!is(j + 1, "id") && !is(j + 1, "str")) fail(j, "an alias it cannot read");
        j += 2;
      }
      if (is(j, "p", ",")) j++;
      else if (!is(j, "p", "}")) fail(j, "an import list it cannot read");
    }
    return [names, j + 1];
  };

  for (let j = 0; j < t.length; j++) {
    const k = t[j]!;
    if (k.k !== "id" || afterDot(j)) continue;

    if (k.v === "require" && is(j + 1, "p", "(")) {
      if (is(j + 2, "str")) out.push({ form: "require", spec: t[j + 2]!.v, names: ["*"], line: k.line });
      else fail(j, "a require() of a module not named plainly");
      continue;
    }

    if (k.v === "import") {
      if (is(j + 1, "p", ".")) continue; // import.meta
      if (is(j + 1, "p", "(")) {
        if (is(j + 2, "str") && t[j + 2]!.v !== "`" && t[j + 2]!.v !== "/re/") {
          out.push({ form: "dynamic", spec: t[j + 2]!.v, names: ["*"], line: k.line });
          continue;
        }
        // A method called import (`async import(f: File) {`, `{ import(x) {} }`), not import(): its ")" is followed by
        // its body, or by its return type after a modifier or at a member's start.
        let close = j + 1;
        for (let open = 0; close < t.length; close++) {
          if (is(close, "p", "(")) open++;
          else if (is(close, "p", ")") && --open === 0) break;
        }
        const MODIFIERS = ["async", "private", "public", "protected", "static", "override", "get", "set"];
        const member = is(j - 1, "p", "{") || is(j - 1, "p", "}") || is(j - 1, "p", ";") || (t[j - 1]?.k === "id" && MODIFIERS.includes(t[j - 1]!.v));
        if (is(close + 1, "p", "{") || (is(close + 1, "p", ":") && member)) continue;
        fail(j, "an import() of a module not named plainly");
      }
      // A property or binding called import (`{ import: 1 }`, `x.import`), not a declaration.
      if (t[j + 1]?.k === "p" && !is(j + 1, "p", "{") && !is(j + 1, "p", "*")) continue;
      if (is(j + 1, "str")) {
        out.push({ form: "side-effect", spec: t[j + 1]!.v, names: [], line: k.line });
        continue;
      }
      let n = j + 1;
      let typeOnly = false;
      if (is(n, "id", "type") && !is(n + 1, "id", "from") && !is(n + 1, "p", ",")) {
        typeOnly = true;
        n++;
      }
      const names: string[] = [];
      if (is(n, "id") && !is(n, "id", "from")) {
        // A default import, or `import x = require(...)` (that require is found on its own).
        if (is(n + 1, "p", "=")) continue;
        names.push("default");
        n++;
        if (is(n, "p", ",")) n++;
      }
      if (is(n, "p", "*")) {
        if (!is(n + 1, "id", "as") || !is(n + 2, "id")) fail(n, "a namespace import it cannot read");
        names.push("*");
        n += 3;
      } else if (is(n, "p", "{")) {
        const [got, next] = braces(n);
        names.push(...got);
        n = next;
      }
      if (!is(n, "id", "from") || !is(n + 1, "str")) fail(n, "an import it cannot read");
      out.push({ form: typeOnly ? "import-type" : "import", spec: t[n + 1]!.v, names, line: k.line });
      j = n + 1;
      continue;
    }

    if (k.v === "export") {
      let n = j + 1;
      if (is(n, "id", "type") && (is(n + 1, "p", "{") || is(n + 1, "p", "*"))) n++;
      let names: string[] | null = null;
      if (is(n, "p", "*")) {
        names = ["*"];
        n++;
        if (is(n, "id", "as")) n += 2;
      } else if (is(n, "p", "{")) {
        const [got, next] = braces(n);
        names = got;
        n = next;
      }
      // `export { a }` and `export const …` export from here, not from elsewhere.
      if (names && is(n, "id", "from")) {
        if (!is(n + 1, "str")) fail(n, "an export-from it cannot read");
        out.push({ form: "export-from", spec: t[n + 1]!.v, names, line: k.line });
        j = n + 1;
      } else if (names && names[0] === "*") fail(n, "an export * it cannot read");
      continue;
    }

    // `from "x"` anywhere else would be an import this file did not see begin: never let one pass silently.
    if (k.v === "from" && is(j + 1, "str") && !afterDot(j)) fail(j, "a from-clause outside any import it read");
  }
  return out;
}

/**
 * Where a relative import lands, as a path under the same root as `file`, with no extension (so "./browser",
 * "./browser.js" and "./browser.ts" are one module). A package name is given back as it is.
 */
export function landsAt(file: string, spec: string): string {
  if (!spec.startsWith(".")) return spec;
  const parts = file.split("/").slice(0, -1);
  for (const p of spec.split("/")) {
    if (p === "." || p === "") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  return parts.join("/").replace(/\.(d\.ts|ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, "");
}

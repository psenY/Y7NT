/**
 * Zero-dependency ES2020 source compactor for `serializeSettingsUiSource()`.
 *
 * Pure ES2020 pipeline (never imports `esbuild` at runtime), memoized with a
 * bounded cache:
 *   1. Full ES2020 tokenizer preserving string escapes, nested template
 *      literals (`${...}` including braces inside nested strings/comments/
 *      templates), regex literals vs division, and multi-char operators.
 *   2. Quote-flip compaction for `"..."` literals containing `\"` and no `'`.
 *   3. Conservative, scope-aware local binding shortener (skips global bindings,
 *      `eval`, `with`, template literals, labels, destructuring, and object
 *      shorthand identifiers; prevents shadowing in both directions).
 *   4. Aggressive whitespace/newline/redundant-semicolon emitter that preserves
 *      100% ASI safety and operator separation.
 */

type TokenKind = "word" | "num" | "str" | "tpl" | "regex" | "punct";

interface Token {
  kind: TokenKind;
  text: string;
  nlBefore: boolean;
  spBefore: boolean;
}

const REGEX_PREV_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "delete",
  "void",
  "typeof",
  "yield",
  "await",
  "in",
  "of",
  "instanceof",
  "new",
  "else",
  "do",
  "export",
  "default",
]);

const RESTRICTED_KEYWORDS = new Set([
  "return",
  "throw",
  "break",
  "continue",
  "yield",
  "await",
]);

const NO_SEMI_AFTER_KEYWORDS = new Set([
  "else",
  "do",
  "if",
  "for",
  "while",
  "with",
]);

const HEADER_PAREN_KEYWORDS = new Set(["if", "for", "while", "with"]);

const OBJ_BRACE_PREV_KEYWORDS = new Set([
  "return",
  "throw",
  "yield",
  "await",
  "typeof",
  "void",
  "delete",
  "in",
  "instanceof",
  "of",
  "new",
  "case",
]);

const OBJ_BRACE_PREV_PUNCT = new Set([
  "(",
  "[",
  ",",
  ":",
  "?",
  "!",
  "~",
  "&&",
  "||",
  "??",
  "==",
  "===",
  "!=",
  "!==",
  "<",
  ">",
  "<=",
  ">=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "**",
  "^",
  "&",
  "|",
  "<<",
  ">>",
  ">>>",
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "**=",
  "&=",
  "|=",
  "^=",
  "<<=",
  ">>=",
  ">>>=",
  "&&=",
  "||=",
  "??=",
  "...",
]);

const NO_NL_AFTER_PUNCT = new Set([
  ";",
  "{",
  ",",
  ":",
  "(",
  "[",
  ".",
  "?.",
  "=>",
  "?",
  "!",
  "~",
  "&&",
  "||",
  "??",
  "==",
  "===",
  "!=",
  "!==",
  "<",
  ">",
  "<=",
  ">=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "**",
  "^",
  "&",
  "|",
  "<<",
  ">>",
  ">>>",
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "**=",
  "&=",
  "|=",
  "^=",
  "<<=",
  ">>=",
  ">>>=",
  "&&=",
  "||=",
  "??=",
  "...",
]);

const RESERVED_WORDS = new Set([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "let",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  "await",
  "async",
  "static",
  "implements",
  "interface",
  "package",
  "private",
  "protected",
  "public",
  "arguments",
  "eval",
  "of",
  "from",
  "as",
  "get",
  "set",
]);

const UNMANGLEABLE_NAMES = new Set([
  ...RESERVED_WORDS,
  "undefined",
  "NaN",
  "Infinity",
  "globalThis",
  "window",
  "document",
  "console",
  "Symbol",
  "Object",
  "Array",
  "Function",
  "String",
  "Number",
  "Boolean",
  "RegExp",
  "Date",
  "Math",
  "JSON",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "Promise",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "URL",
  "Proxy",
  "Reflect",
]);

const FOUR_CHAR_OPS = new Set([">>>="]);
const THREE_CHAR_OPS = new Set([
  "===",
  "!==",
  ">>>",
  "<<=",
  ">>=",
  "**=",
  "&&=",
  "||=",
  "??=",
  "...",
]);
const TWO_CHAR_OPS = new Set([
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "??",
  "?.",
  "=>",
  "++",
  "--",
  "<<",
  ">>",
  "**",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
]);

const IDENT_FIRST_RE = /[a-zA-Z_$]/;
const IDENT_PART_RE = /[a-zA-Z0-9_$]/;
const DIGIT_RE = /[0-9]/;
const NUM_PART_RE = /[0-9a-zA-Z_.]/;
const REGEX_FLAG_RE = /[a-z]/i;

const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_$";
const MAX_CACHE_ENTRIES = 8;

let _lastInput: string | null = null;
let _lastOutput: string | null = null;
const _cache = new Map<string, string>();

function isIdentStart(ch: string): boolean {
  return ch !== "" && IDENT_FIRST_RE.test(ch);
}

function isIdentPart(ch: string): boolean {
  return ch !== "" && IDENT_PART_RE.test(ch);
}

function canStartRegex(
  prev: Token | undefined,
  prevParenWasHeader: boolean,
): boolean {
  if (!prev) return true;
  if (prev.kind === "word") {
    return REGEX_PREV_KEYWORDS.has(prev.text);
  }
  if (prev.kind !== "punct") return false;
  if (prev.text === ")") return prevParenWasHeader;
  if (prev.text === "]" || prev.text === "++" || prev.text === "--" || prev.text === "." || prev.text === "?.") {
    return false;
  }
  return true;
}

/**
 * Safely flips `"..."` literals containing `\"` and no `'` into `'...'`,
 * saving one backslash per embedded double quote with identical runtime value.
 */
function optimizeStringQuote(raw: string): string {
  if (raw.length < 4 || raw[0] !== '"' || raw[raw.length - 1] !== '"') {
    return raw;
  }
  const inner = raw.slice(1, -1);
  if (inner.includes("'") || inner.includes("\n") || inner.includes("\r") || inner.includes("\u2028") || inner.includes("\u2029")) {
    return raw;
  }
  let escapedQuotes = 0;
  let out = "'";
  let i = 0;
  while (i < inner.length) {
    const c = inner[i]!;
    if (c === "\\" && i + 1 < inner.length) {
      const next = inner[i + 1]!;
      if (next === '"') {
        out += '"';
        escapedQuotes++;
        i += 2;
        continue;
      }
      out += c + next;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  if (escapedQuotes === 0) return raw;
  return out + "'";
}

function scanTemplateLiteral(source: string, start: number): number {
  const n = source.length;
  let i = start + 1;
  while (i < n) {
    const c = source[i]!;
    if (c === "\\" && i + 1 < n) {
      i += 2;
      continue;
    }
    if (c === "$" && source[i + 1] === "{") {
      i = scanTemplateExpression(source, i + 2);
      continue;
    }
    if (c === "`") {
      return i + 1;
    }
    i++;
  }
  return n;
}

/**
 * Scans inside `${ ... }` in a template literal until its matching `}`,
 * properly skipping nested strings, comments, regexes, and template literals.
 */
function scanTemplateExpression(source: string, start: number): number {
  const n = source.length;
  let i = start;
  let braceDepth = 0;
  let prevChar = "{";
  while (i < n) {
    const ch = source[i]!;
    const next = i + 1 < n ? source[i + 1]! : "";
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i + 1 < n && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      while (i < n) {
        if (source[i] === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (source[i] === q) {
          i++;
          break;
        }
        i++;
      }
      prevChar = q;
      continue;
    }
    if (ch === "`") {
      i = scanTemplateLiteral(source, i);
      prevChar = "`";
      continue;
    }
    if (ch === "/" && "(,=:[!&|?{};+-*%^~<>".includes(prevChar)) {
      let inClass = false;
      i++;
      while (i < n) {
        const c = source[i]!;
        if (c === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) {
          i++;
          while (i < n && REGEX_FLAG_RE.test(source[i]!)) i++;
          break;
        }
        i++;
      }
      prevChar = "/";
      continue;
    }
    if (ch === "{") {
      braceDepth++;
      prevChar = "{";
      i++;
      continue;
    }
    if (ch === "}") {
      if (braceDepth === 0) return i + 1;
      braceDepth--;
      prevChar = "}";
      i++;
      continue;
    }
    prevChar = ch;
    i++;
  }
  return n;
}

function tokenize(source: string): Token[] {
  const n = source.length;
  const tokens: Token[] = [];
  const parenHeaderStack: boolean[] = [];
  let i = 0;
  let nlBefore = false;
  let spBefore = false;
  let lastParenWasHeader = false;

  const push = (kind: TokenKind, text: string): void => {
    tokens.push({ kind, text, nlBefore, spBefore });
    nlBefore = false;
    spBefore = false;
  };

  while (i < n) {
    const ch = source[i]!;
    const next = i + 1 < n ? source[i + 1]! : "";

    if (ch === " " || ch === "\t" || ch === "\r") {
      spBefore = true;
      i++;
      continue;
    }
    if (ch === "\n") {
      nlBefore = true;
      spBefore = false;
      i++;
      continue;
    }

    // Single-line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && source[i] !== "\n") i++;
      nlBefore = true;
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i + 1 < n && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") nlBefore = true;
        i++;
      }
      i += 2;
      spBefore = true;
      continue;
    }

    // String literal
    if (ch === '"' || ch === "'") {
      const q = ch;
      const start = i;
      i++;
      while (i < n) {
        const c = source[i]!;
        if (c === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (c === q) {
          i++;
          break;
        }
        i++;
      }
      const rawLit = source.slice(start, i);
      const lit = minifyCssStringLiteral(q === '"' ? optimizeStringQuote(rawLit) : rawLit);
      push("str", lit);
      lastParenWasHeader = false;
      continue;
    }

    // Template literal
    if (ch === "`") {
      const end = scanTemplateLiteral(source, i);
      push("tpl", source.slice(i, end));
      i = end;
      lastParenWasHeader = false;
      continue;
    }

    // Regex literal
    const prev = tokens.length > 0 ? tokens[tokens.length - 1] : undefined;
    if (ch === "/" && canStartRegex(prev, lastParenWasHeader)) {
      const start = i;
      let inClass = false;
      i++;
      while (i < n) {
        const c = source[i]!;
        if (c === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (c === "[") {
          inClass = true;
        } else if (c === "]") {
          inClass = false;
        } else if (c === "/" && !inClass) {
          i++;
          while (i < n && REGEX_FLAG_RE.test(source[i]!)) {
            i++;
          }
          break;
        }
        i++;
      }
      push("regex", source.slice(start, i));
      lastParenWasHeader = false;
      continue;
    }

    // Identifier / keyword
    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < n && isIdentPart(source[i]!)) i++;
      push("word", source.slice(start, i));
      lastParenWasHeader = false;
      continue;
    }

    // Number literal
    if (DIGIT_RE.test(ch)) {
      const start = i;
      i++;
      while (i < n && NUM_PART_RE.test(source[i]!)) {
        const c = source[i]!;
        // Keep exponent sign attached (e.g. `1e-5`, `1e+5`)
        if ((c === "e" || c === "E") && i + 1 < n && (source[i + 1] === "+" || source[i + 1] === "-")) {
          i += 2;
          continue;
        }
        i++;
      }
      push("num", source.slice(start, i));
      lastParenWasHeader = false;
      continue;
    }

    // Multi-char punctuators (longest match first)
    if (i + 4 <= n && FOUR_CHAR_OPS.has(source.slice(i, i + 4))) {
      push("punct", source.slice(i, i + 4));
      i += 4;
      lastParenWasHeader = false;
      continue;
    }
    if (i + 3 <= n && THREE_CHAR_OPS.has(source.slice(i, i + 3))) {
      push("punct", source.slice(i, i + 3));
      i += 3;
      lastParenWasHeader = false;
      continue;
    }
    if (i + 2 <= n) {
      const two = source.slice(i, i + 2);
      if (TWO_CHAR_OPS.has(two) && !(two === "?." && i + 2 < n && DIGIT_RE.test(source[i + 2]!))) {
        push("punct", two);
        i += 2;
        lastParenWasHeader = false;
        continue;
      }
    }

    // Single-char punctuator
    if (ch === "(") {
      const isHeader = Boolean(
        prev &&
          prev.kind === "word" &&
          HEADER_PAREN_KEYWORDS.has(prev.text) &&
          !(tokens.length > 1 && tokens[tokens.length - 2]?.kind === "punct" && (tokens[tokens.length - 2]!.text === "." || tokens[tokens.length - 2]!.text === "?.")),
      );
      parenHeaderStack.push(isHeader);
      lastParenWasHeader = false;
    } else if (ch === ")") {
      lastParenWasHeader = parenHeaderStack.length > 0 ? parenHeaderStack.pop()! : false;
    } else {
      lastParenWasHeader = false;
    }
    push("punct", ch);
    i++;
  }

  return tokens;
}

type BraceKind = "block" | "fn" | "obj" | "class" | "switch";

interface SyntaxMap {
  parenMatch: Int32Array;
  parenKind: string[]; // "if"|"for"|"while"|"with"|"switch"|"catch"|"fn"|"fnexpr"|"method"|"other"
  braceMatch: Int32Array;
  braceKind: BraceKind[];
  braceIsExpr: Uint8Array;
  headerCloseParens: Uint8Array;
}

function isExprStartPrev(prev: Token | undefined): boolean {
  if (!prev) return false;
  return (
    (prev.kind === "punct" && OBJ_BRACE_PREV_PUNCT.has(prev.text)) ||
    (prev.kind === "word" && OBJ_BRACE_PREV_KEYWORDS.has(prev.text))
  );
}

function isMemberPrev(tokens: Token[], idx: number): boolean {
  if (idx <= 0) return false;
  const p = tokens[idx - 1]!;
  return p.kind === "punct" && (p.text === "." || p.text === "?.");
}

function analyzeStructure(tokens: Token[]): SyntaxMap {
  const len = tokens.length;
  const parenMatch = new Int32Array(len).fill(-1);
  const parenKind = new Array<string>(len).fill("");
  const braceMatch = new Int32Array(len).fill(-1);
  const braceKind = new Array<BraceKind>(len).fill("block");
  const braceIsExpr = new Uint8Array(len);
  const headerCloseParens = new Uint8Array(len);

  const parenStack: number[] = [];
  const braceStack: { idx: number; kind: BraceKind; isExpr: boolean }[] = [];

  for (let i = 0; i < len; i++) {
    const t = tokens[i]!;
    if (t.kind !== "punct") continue;

    if (t.text === "(") {
      let pk = "other";
      const prev = i > 0 ? tokens[i - 1] : undefined;
      if (prev) {
        if (prev.kind === "word" && !isMemberPrev(tokens, i - 1)) {
          if (HEADER_PAREN_KEYWORDS.has(prev.text)) pk = prev.text;
          else if (prev.text === "switch") pk = "switch";
          else if (prev.text === "catch") pk = "catch";
          else if (prev.text === "function") {
            pk = isExprStartPrev(i > 1 ? tokens[i - 2] : undefined) ? "fnexpr" : "fn";
          } else {
            const topBrace = braceStack.length > 0 ? braceStack[braceStack.length - 1]!.kind : "block";
            if (topBrace === "class" || topBrace === "obj") {
              pk = "method";
            }
          }
        } else if (prev.kind === "word" && i > 1 && tokens[i - 2]?.kind === "word" && tokens[i - 2]!.text === "function") {
          pk = isExprStartPrev(i > 2 ? tokens[i - 3] : undefined) ? "fnexpr" : "fn";
        } else if (prev.kind === "punct" && prev.text === "*") {
          pk = i > 1 && tokens[i - 2]?.kind === "word" && tokens[i - 2]!.text === "function" && isExprStartPrev(i > 2 ? tokens[i - 3] : undefined)
            ? "fnexpr"
            : "fn";
        }
      }
      parenKind[i] = pk;
      parenStack.push(i);
    } else if (t.text === ")") {
      const openIdx = parenStack.pop();
      if (openIdx !== undefined) {
        parenMatch[openIdx] = i;
        parenMatch[i] = openIdx;
        const pk = parenKind[openIdx]!;
        parenKind[i] = pk;
        if (pk === "if" || pk === "for" || pk === "while" || pk === "with") {
          headerCloseParens[i] = 1;
        }
      }
    } else if (t.text === "{") {
      let bk: BraceKind = "block";
      let isExpr = false;
      const prev = i > 0 ? tokens[i - 1] : undefined;
      const enclosing = braceStack.length > 0 ? braceStack[braceStack.length - 1]!.kind : "block";
      if (!prev) {
        bk = "block";
      } else if (prev.kind === "punct" && prev.text === "=>") {
        bk = "fn";
        isExpr = true;
      } else if (prev.kind === "punct" && prev.text === ")") {
        const pk = parenKind[i - 1] || "other";
        if (pk === "fnexpr") {
          bk = "fn";
          isExpr = true;
        } else if (pk === "fn" || pk === "method") {
          bk = "fn";
        } else if (pk === "switch") {
          bk = "switch";
        } else if (pk === "if" || pk === "for" || pk === "while" || pk === "with" || pk === "catch") {
          bk = "block";
        } else {
          bk = "block";
        }
      } else if (prev.kind === "word" && !isMemberPrev(tokens, i - 1)) {
        if (prev.text === "else" || prev.text === "try" || prev.text === "finally" || prev.text === "do" || prev.text === "catch") {
          bk = "block";
        } else if (prev.text === "class") {
          bk = "class";
          isExpr = isExprStartPrev(i > 1 ? tokens[i - 2] : undefined);
        } else if (OBJ_BRACE_PREV_KEYWORDS.has(prev.text)) {
          bk = "obj";
          isExpr = true;
        } else {
          // Check if preceded by `class Name` or `class Name extends Base`
          let k = i - 1;
          while (k >= 0 && tokens[k]!.kind === "word") k--;
          if (k >= 0 && tokens[k]!.kind === "punct" && tokens[k]!.text === ".") {
            while (k >= 0 && (tokens[k]!.kind === "word" || (tokens[k]!.kind === "punct" && tokens[k]!.text === "."))) k--;
          }
          if (k >= 0 && tokens[k]!.kind === "word" && (tokens[k]!.text === "extends" || tokens[k]!.text === "class")) {
            bk = "class";
            isExpr = k > 0 && tokens[k]!.text === "class" ? isExprStartPrev(tokens[k - 1]) : false;
          } else {
            bk = "obj";
            isExpr = true;
          }
        }
      } else if (prev.kind === "punct" && prev.text === ":") {
        bk = enclosing === "switch" ? "block" : "obj";
        isExpr = bk === "obj";
      } else if (prev.kind === "punct" && OBJ_BRACE_PREV_PUNCT.has(prev.text)) {
        bk = "obj";
        isExpr = true;
      } else if (prev.kind === "punct" && (prev.text === ";" || prev.text === "{" || prev.text === "}")) {
        bk = "block";
      }
      braceKind[i] = bk;
      braceIsExpr[i] = isExpr ? 1 : 0;
      braceStack.push({ idx: i, kind: bk, isExpr });
    } else if (t.text === "}") {
      const top = braceStack.pop();
      if (top !== undefined) {
        braceMatch[top.idx] = i;
        braceMatch[i] = top.idx;
        braceKind[i] = top.kind;
        braceIsExpr[i] = top.isExpr ? 1 : 0;
      }
    }
  }

  return { parenMatch, parenKind, braceMatch, braceKind, braceIsExpr, headerCloseParens };
}

interface Binding {
  name: string;
  scope: Scope;
  safe: boolean;
  declTokenIndices: number[];
  refTokenIndices: number[];
  shortName: string | null;
}

interface Scope {
  id: number;
  kind: "global" | "fn" | "block" | "catch";
  parent: Scope | null;
  children: Scope[];
  bindings: Map<string, Binding>;
  rawRefs: { name: string; tokenIdx: number }[];
  blockedNames: Set<string>;
  referencedAncestorBindings: Set<Binding>;
  unsafe: boolean;
}

function makeScope(id: number, kind: Scope["kind"], parent: Scope | null): Scope {
  const s: Scope = {
    id,
    kind,
    parent,
    children: [],
    bindings: new Map(),
    rawRefs: [],
    blockedNames: new Set(),
    referencedAncestorBindings: new Set(),
    unsafe: false,
  };
  if (parent) parent.children.push(s);
  return s;
}

function getVarScope(scope: Scope): Scope {
  let cur: Scope = scope;
  while (cur.kind !== "fn" && cur.kind !== "global" && cur.parent) {
    cur = cur.parent;
  }
  return cur;
}

function isSimpleBindingName(name: string): boolean {
  return !UNMANGLEABLE_NAMES.has(name) && isIdentStart(name[0] || "");
}

function indexToShortName(n: number): string {
  const base = ALPHABET.length;
  let num = n;
  let name = "";
  do {
    name = ALPHABET[num % base]! + name;
    num = Math.floor(num / base) - 1;
  } while (num >= 0);
  return name;
}

function mangleLocalBindings(tokens: Token[], syntax: SyntaxMap): void {
  const len = tokens.length;
  // Bail out conservatively if dynamic scope or template literal is present
  for (let i = 0; i < len; i++) {
    const t = tokens[i]!;
    if (t.kind === "tpl") return;
    if (t.kind === "word" && (t.text === "eval" || t.text === "with") && !isMemberPrev(tokens, i)) {
      return;
    }
  }

  let nextScopeId = 0;
  const globalScope = makeScope(nextScopeId++, "global", null);
  const scopeByCloseBrace = new Map<number, Scope>();
  const scopeByOpenBrace = new Map<number, Scope>();

  // Track which paren pairs are parameter lists and the scope attached to their body brace
  const paramScopeForOpenBrace = new Map<number, Scope>();
  const fnExprNameForOpenBrace = new Map<number, { name: string; tokenIdx: number }>();

  const declare = (scope: Scope, name: string, tokenIdx: number, forceUnsafe = false): void => {
    if (!isSimpleBindingName(name)) return;
    let b = scope.bindings.get(name);
    if (!b) {
      b = {
        name,
        scope,
        safe: scope.kind !== "global" && !forceUnsafe,
        declTokenIndices: [],
        refTokenIndices: [],
        shortName: null,
      };
      scope.bindings.set(name, b);
    } else if (forceUnsafe) {
      b.safe = false;
    }
    b.declTokenIndices.push(tokenIdx);
  };

  // Pre-scan function / catch / arrow headers so parameter bindings join the body scope
  const skipParamIndices = new Uint8Array(len);
  const skipHeaderNameIndices = new Uint8Array(len);

  const recordSimpleParams = (openParen: number, closeParen: number, targetScope: Scope): void => {
    let depth = 0;
    let expectParam = true;
    for (let k = openParen + 1; k < closeParen; k++) {
      const tk = tokens[k]!;
      if (tk.kind === "punct") {
        if (tk.text === "(" || tk.text === "[" || tk.text === "{") {
          if (depth === 0 && expectParam && (tk.text === "[" || tk.text === "{")) {
            // Destructured parameter: keep scope safe by blocking names inside pattern
            let pd = 1;
            let p = k + 1;
            skipParamIndices[k] = 1;
            while (p < closeParen && pd > 0) {
              const pt = tokens[p]!;
              if (pt.kind === "punct" && (pt.text === "[" || pt.text === "{")) pd++;
              else if (pt.kind === "punct" && (pt.text === "]" || pt.text === "}")) pd--;
              else if (pt.kind === "word" && !RESERVED_WORDS.has(pt.text)) {
                targetScope.blockedNames.add(pt.text);
              }
              skipParamIndices[p] = 1;
              p++;
            }
            k = p - 1;
            expectParam = false;
            continue;
          }
          depth++;
        } else if (tk.text === ")" || tk.text === "]" || tk.text === "}") {
          depth--;
        } else if (tk.text === "," && depth === 0) {
          expectParam = true;
        } else if (tk.text === "=" && depth === 0) {
          expectParam = false;
        }
      } else if (depth === 0 && expectParam && tk.kind === "word") {
        declare(targetScope, tk.text, k);
        skipParamIndices[k] = 1;
        expectParam = false;
      }
    }
  };

  // Single linear walk building scopes, declarations, and raw identifier references
  let curScope: Scope = globalScope;
  const braceKindStack: BraceKind[] = [];
  const objDepthStack: number[] = []; // tracks paren/bracket nesting inside obj literals

  for (let i = 0; i < len; i++) {
    const t = tokens[i]!;

    // Handle opening braces
    if (t.kind === "punct" && t.text === "{") {
      const bk = syntax.braceKind[i]!;
      braceKindStack.push(bk);
      objDepthStack.push(0);

      let nextScope = curScope;
      if (paramScopeForOpenBrace.has(i)) {
        nextScope = paramScopeForOpenBrace.get(i)!;
      } else if (bk === "fn") {
        nextScope = makeScope(nextScopeId++, "fn", curScope);
      } else if (bk === "block" && i > 0 && tokens[i - 1]!.kind === "punct" && tokens[i - 1]!.text === ")" && syntax.parenKind[i - 1] === "catch") {
        nextScope = makeScope(nextScopeId++, "catch", curScope);
      } else if (bk === "block") {
        // Check if any `let`/`const`/`class` might be inside; creating a block scope is harmless for `var` (hoists via getVarScope)
        nextScope = makeScope(nextScopeId++, "block", curScope);
      }
      const closeIdx = syntax.braceMatch[i]!;
      if (nextScope !== curScope && closeIdx >= 0) {
        scopeByOpenBrace.set(i, nextScope);
        scopeByCloseBrace.set(closeIdx, curScope);
        curScope = nextScope;
      }
      const fnExprName = fnExprNameForOpenBrace.get(i);
      if (fnExprName) {
        declare(curScope, fnExprName.name, fnExprName.tokenIdx);
      }
      continue;
    }

    if (t.kind === "punct" && t.text === "}") {
      braceKindStack.pop();
      objDepthStack.pop();
      const prevScope = scopeByCloseBrace.get(i);
      if (prevScope) curScope = prevScope;
      continue;
    }

    if (t.kind === "punct" && (t.text === "(" || t.text === "[")) {
      if (objDepthStack.length > 0) objDepthStack[objDepthStack.length - 1]!++;
    } else if (t.kind === "punct" && (t.text === ")" || t.text === "]")) {
      if (objDepthStack.length > 0 && objDepthStack[objDepthStack.length - 1]! > 0) {
        objDepthStack[objDepthStack.length - 1]!--;
      }
    }

    // Handle `function [name] (params) {`
    if (t.kind === "word" && t.text === "function" && !isMemberPrev(tokens, i)) {
      let idx = i + 1;
      if (idx < len && tokens[idx]!.kind === "punct" && tokens[idx]!.text === "*") idx++;
      let fnNameIdx = -1;
      if (idx < len && tokens[idx]!.kind === "word") {
        fnNameIdx = idx;
        idx++;
      }
      if (idx < len && tokens[idx]!.kind === "punct" && tokens[idx]!.text === "(") {
        const closeParen = syntax.parenMatch[idx]!;
        const bodyOpen = closeParen + 1;
        if (closeParen > idx && bodyOpen < len && tokens[bodyOpen]!.kind === "punct" && tokens[bodyOpen]!.text === "{") {
          const prev = i > 0 ? tokens[i - 1] : undefined;
          const isExpr = Boolean(
            prev &&
              ((prev.kind === "punct" && OBJ_BRACE_PREV_PUNCT.has(prev.text)) ||
                (prev.kind === "word" && OBJ_BRACE_PREV_KEYWORDS.has(prev.text))),
          );
          const fnScope = makeScope(nextScopeId++, "fn", curScope);
          paramScopeForOpenBrace.set(bodyOpen, fnScope);
          if (fnNameIdx >= 0) {
            const fnName = tokens[fnNameIdx]!.text;
            skipHeaderNameIndices[fnNameIdx] = 1;
            if (isExpr) {
              fnExprNameForOpenBrace.set(bodyOpen, { name: fnName, tokenIdx: fnNameIdx });
            } else {
              declare(getVarScope(curScope), fnName, fnNameIdx);
            }
          }
          recordSimpleParams(idx, closeParen, fnScope);
        }
      }
      continue;
    }

    // Handle `catch (err) {`
    if (t.kind === "word" && t.text === "catch" && !isMemberPrev(tokens, i)) {
      if (i + 1 < len && tokens[i + 1]!.kind === "punct" && tokens[i + 1]!.text === "(") {
        const closeParen = syntax.parenMatch[i + 1]!;
        const bodyOpen = closeParen + 1;
        if (closeParen > i + 1 && bodyOpen < len && tokens[bodyOpen]!.kind === "punct" && tokens[bodyOpen]!.text === "{") {
          const catchScope = makeScope(nextScopeId++, "catch", curScope);
          paramScopeForOpenBrace.set(bodyOpen, catchScope);
          if (closeParen === i + 3 && tokens[i + 2]!.kind === "word") {
            declare(catchScope, tokens[i + 2]!.text, i + 2);
            skipParamIndices[i + 2] = 1;
          }
        }
      }
      continue;
    }

    // Handle class/object methods: `name(params) {`
    const curBraceKind = braceKindStack.length > 0 ? braceKindStack[braceKindStack.length - 1]! : "block";
    const curObjDepth = objDepthStack.length > 0 ? objDepthStack[objDepthStack.length - 1]! : 0;
    if (
      t.kind === "word" &&
      (curBraceKind === "class" || curBraceKind === "obj") &&
      curObjDepth === 0 &&
      i + 1 < len &&
      tokens[i + 1]!.kind === "punct" &&
      tokens[i + 1]!.text === "("
    ) {
      const closeParen = syntax.parenMatch[i + 1]!;
      const bodyOpen = closeParen + 1;
      if (closeParen > i + 1 && bodyOpen < len && tokens[bodyOpen]!.kind === "punct" && tokens[bodyOpen]!.text === "{") {
        const methodScope = makeScope(nextScopeId++, "fn", curScope);
        paramScopeForOpenBrace.set(bodyOpen, methodScope);
        recordSimpleParams(i + 1, closeParen, methodScope);
        continue;
      }
    }

    // Handle arrow functions with block body: `(a, b) => {` or `x => {`
    if (t.kind === "punct" && t.text === "=>" && i + 1 < len && tokens[i + 1]!.kind === "punct" && tokens[i + 1]!.text === "{") {
      const bodyOpen = i + 1;
      const arrowScope = makeScope(nextScopeId++, "fn", curScope);
      paramScopeForOpenBrace.set(bodyOpen, arrowScope);
      const prev = i > 0 ? tokens[i - 1] : undefined;
      if (prev && prev.kind === "punct" && prev.text === ")") {
        const openParen = syntax.parenMatch[i - 1]!;
        if (openParen >= 0) {
          recordSimpleParams(openParen, i - 1, arrowScope);
        }
      } else if (prev && prev.kind === "word") {
        // Reclassify single arrow param from previous rawRef to declaration
        const lastRef = curScope.rawRefs.length > 0 ? curScope.rawRefs[curScope.rawRefs.length - 1] : undefined;
        if (lastRef && lastRef.tokenIdx === i - 1) {
          curScope.rawRefs.pop();
        }
        declare(arrowScope, prev.text, i - 1);
      }
      continue;
    }

    // Handle expression-bodied arrow functions: `x => expr` or `(a, b) => expr` (bail conservatively on params!)
    if (t.kind === "punct" && t.text === "=>") {
      const prev = i > 0 ? tokens[i - 1] : undefined;
      if (prev && prev.kind === "punct" && prev.text === ")") {
        const openParen = syntax.parenMatch[i - 1]!;
        if (openParen >= 0) {
          for (let k = openParen + 1; k < i - 1; k++) {
            const tk = tokens[k]!;
            if (tk.kind === "word" && !RESERVED_WORDS.has(tk.text)) {
              curScope.blockedNames.add(tk.text);
            }
          }
        }
      } else if (prev && prev.kind === "word" && !RESERVED_WORDS.has(prev.text)) {
        curScope.blockedNames.add(prev.text);
      }
      continue;
    }

    // Handle `var` / `let` / `const` declarations (comma-separated, simple identifiers only)
    if (
      t.kind === "word" &&
      (t.text === "var" || t.text === "let" || t.text === "const") &&
      !isMemberPrev(tokens, i)
    ) {
      const targetScope = t.text === "var" ? getVarScope(curScope) : curScope;
      let k = i + 1;
      let depth = 0;
      let expectDecl = true;
      while (k < len) {
        const tk = tokens[k]!;
        if (tk.kind === "punct") {
          if (tk.text === "(" || tk.text === "[" || tk.text === "{") {
            if (depth === 0 && expectDecl && (tk.text === "[" || tk.text === "{")) {
              // Destructuring binding: block identifiers inside pattern
              let pd = 1;
              k++;
              while (k < len && pd > 0) {
                const pt = tokens[k]!;
                if (pt.kind === "punct" && (pt.text === "[" || pt.text === "{")) pd++;
                else if (pt.kind === "punct" && (pt.text === "]" || pt.text === "}")) pd--;
                else if (pt.kind === "word" && !RESERVED_WORDS.has(pt.text)) {
                  targetScope.blockedNames.add(pt.text);
                }
                k++;
              }
              expectDecl = false;
              continue;
            }
            depth++;
          } else if (tk.text === ")" || tk.text === "]" || tk.text === "}") {
            if (depth === 0) break;
            depth--;
          } else if (depth === 0 && tk.text === ";") {
            break;
          } else if (depth === 0 && tk.text === ",") {
            expectDecl = true;
            k++;
            continue;
          } else if (depth === 0 && (tk.text === "=" || tk.text === ":")) {
            // Stop decl scan once inside initializer (we'll walk initializer normally in main loop)
            break;
          }
        } else if (depth === 0 && expectDecl && tk.kind === "word") {
          if (tk.text === "in" || tk.text === "of") break;
          declare(targetScope, tk.text, k);
          skipHeaderNameIndices[k] = 1;
          expectDecl = false;
          // Stop after single `var x = ...` so the initializer is walked cleanly by main loop
          if (k + 1 < len && tokens[k + 1]!.kind === "punct" && tokens[k + 1]!.text === "=") {
            break;
          }
          // Continue scanning comma-separated uninitialized `var a, b, c;`
          if (k + 1 < len && tokens[k + 1]!.kind === "punct" && tokens[k + 1]!.text === ",") {
            k++;
            continue;
          }
          break;
        } else if (depth === 0 && !expectDecl) {
          break;
        }
        k++;
      }
      // Also handle `var a = expr, b = expr2;` cleanly by only checking top-level comma right after `var` stmt init
      if (k < len && tokens[k]!.kind === "punct" && tokens[k]!.text === "=") {
        let m = k + 1;
        let md = 0;
        let inVarList = true;
        while (m < len && inVarList) {
          const mt = tokens[m]!;
          if (mt.kind === "punct") {
            if (mt.text === "(" || mt.text === "[" || mt.text === "{") md++;
            else if (mt.text === ")" || mt.text === "]" || mt.text === "}") {
              if (md === 0) break;
              md--;
            } else if (md === 0 && mt.text === ";") {
              break;
            } else if (md === 0 && mt.text === ",") {
              // Next declarator!
              if (m + 1 < len && tokens[m + 1]!.kind === "word" && !RESERVED_WORDS.has(tokens[m + 1]!.text)) {
                declare(targetScope, tokens[m + 1]!.text, m + 1);
                skipHeaderNameIndices[m + 1] = 1;
                if (m + 2 < len && tokens[m + 2]!.kind === "punct" && tokens[m + 2]!.text === "=") {
                  m += 3;
                  continue;
                }
                m += 2;
                continue;
              }
              break;
            }
          } else if (md === 0 && mt.nlBefore && tokens[m - 1]!.kind !== "punct") {
            // ASI ended the var statement
            break;
          }
          m++;
        }
      }
      continue;
    }

    // Handle `class Name` (only declare inside non-global scope)
    if (t.kind === "word" && t.text === "class" && !isMemberPrev(tokens, i)) {
      if (i + 1 < len && tokens[i + 1]!.kind === "word" && tokens[i + 1]!.text !== "extends") {
        declare(curScope, tokens[i + 1]!.text, i + 1);
        skipHeaderNameIndices[i + 1] = 1;
      }
      continue;
    }

    if (t.kind !== "word") continue;
    if (skipParamIndices[i] || skipHeaderNameIndices[i]) continue;
    if (RESERVED_WORDS.has(t.text)) continue;

    // Property access (`.foo` / `?.foo`) — never a variable binding/reference
    if (isMemberPrev(tokens, i)) continue;

    const prev = i > 0 ? tokens[i - 1] : undefined;
    const next = i + 1 < len ? tokens[i + 1] : undefined;

    // Object literal key or shorthand property
    if (curBraceKind === "obj" && curObjDepth === 0) {
      if (
        prev &&
        prev.kind === "punct" &&
        (prev.text === "{" || prev.text === ",") &&
        next &&
        next.kind === "punct" &&
        next.text === ":"
      ) {
        continue;
      }
      if (
        prev &&
        prev.kind === "punct" &&
        (prev.text === "{" || prev.text === ",") &&
        next &&
        next.kind === "punct" &&
        (next.text === "," || next.text === "}" || next.text === "=")
      ) {
        // Shorthand property `{ foo }` — must not mangle
        curScope.blockedNames.add(t.text);
        continue;
      }
    }

    // Class member field / getter / setter name
    if (curBraceKind === "class" && curObjDepth === 0) {
      if (
        prev &&
        prev.kind === "punct" &&
        (prev.text === "{" || prev.text === ";" || prev.text === "}") &&
        (!next || next.kind !== "punct" || next.text === "=" || next.text === ";" || next.text === "(")
      ) {
        continue;
      }
    }

    // Statement label (`lbl: for (...)`)
    if (
      curBraceKind !== "obj" &&
      next &&
      next.kind === "punct" &&
      next.text === ":" &&
      prev &&
      prev.kind === "punct" &&
      (prev.text === "{" || prev.text === ";" || prev.text === "}")
    ) {
      curScope.blockedNames.add(t.text);
      continue;
    }

    // Record reference for resolution
    curScope.rawRefs.push({ name: t.text, tokenIdx: i });
  }

  // Pass 2b: Resolve references to declaring bindings and propagate blockedNames
  const allBindings: Binding[] = [];
  const collectScopes = (scope: Scope): void => {
    for (const b of scope.bindings.values()) allBindings.push(b);
    for (const ref of scope.rawRefs) {
      let cur: Scope | null = scope;
      let resolved: Binding | null = null;
      while (cur) {
        const hit = cur.bindings.get(ref.name);
        if (hit) {
          resolved = hit;
          break;
        }
        cur = cur.parent;
      }
      if (resolved && resolved.safe && !scope.blockedNames.has(ref.name)) {
        resolved.refTokenIndices.push(ref.tokenIdx);
        // Mark ancestor binding referenced inside every intermediate scope up to owner
        let s: Scope | null = scope;
        while (s && s !== resolved.scope) {
          s.referencedAncestorBindings.add(resolved);
          s = s.parent;
        }
      } else {
        // Free/global/unsafe identifier: block its name in every scope up to owner/root
        let s: Scope | null = scope;
        while (s) {
          s.blockedNames.add(ref.name);
          if (resolved && s === resolved.scope) break;
          s = s.parent;
        }
      }
    }
    for (const child of scope.children) collectScopes(child);
  };
  collectScopes(globalScope);

  // If a binding's own name is in its scope's blockedNames (or any descendant that could observe it), keep it unmangled
  const propagateBlockedUp = (scope: Scope): Set<string> => {
    const merged = new Set(scope.blockedNames);
    for (const child of scope.children) {
      const childBlocked = propagateBlockedUp(child);
      for (const name of childBlocked) {
        if (!child.bindings.has(name)) {
          merged.add(name);
        }
      }
    }
    for (const name of merged) {
      const b = scope.bindings.get(name);
      if (b) b.safe = false;
    }
    scope.blockedNames = merged;
    return merged;
  };
  propagateBlockedUp(globalScope);

  // Pass 2c: Assign shortest valid non-colliding names top-down
  const assignNames = (scope: Scope): void => {
    if (scope.kind !== "global") {
      const used = new Set<string>(scope.blockedNames);
      for (const ab of scope.referencedAncestorBindings) {
        used.add(ab.shortName ?? ab.name);
      }
      // Also reserve names already used by unsafe or unrenamed (length <= 1) local bindings in this scope
      for (const b of scope.bindings.values()) {
        if (!b.safe || b.name.length <= 1) used.add(b.name);
      }
      // Also reserve names of single-letter bindings that exist in descendant scopes
      // to prevent `var` hoisting colliding with an inner `class` / `let` / `const`
      const reserveSelfNames = (s: Scope): void => {
        for (const b of s.bindings.values()) {
          if (!b.safe || b.name.length <= 1) used.add(b.name);
        }
        for (const ch of s.children) reserveSelfNames(ch);
      };
      for (const ch of scope.children) reserveSelfNames(ch);
      // Sort safe bindings by total occurrences descending for maximum byte savings
      const candidates = [...scope.bindings.values()]
        .filter((b) => b.safe && b.name.length > 1)
        .sort(
          (a, b) =>
            (b.declTokenIndices.length + b.refTokenIndices.length) * b.name.length -
            (a.declTokenIndices.length + a.refTokenIndices.length) * a.name.length,
        );

      let cursor = 0;
      for (const b of candidates) {
        while (true) {
          const short = indexToShortName(cursor++);
          if (RESERVED_WORDS.has(short) || UNMANGLEABLE_NAMES.has(short)) continue;
          if (used.has(short)) continue;
          if (short.length >= b.name.length && !used.has(b.name)) {
            b.shortName = null;
            used.add(b.name);
            break;
          }
          b.shortName = short;
          used.add(short);
          break;
        }
      }
    }
    for (const child of scope.children) assignNames(child);
  };
  assignNames(globalScope);

  // Pass 2d: Rewrite tokens in place
  for (const b of allBindings) {
    if (!b.safe || !b.shortName) continue;
    for (const idx of b.declTokenIndices) tokens[idx]!.text = b.shortName;
    for (const idx of b.refTokenIndices) tokens[idx]!.text = b.shortName;
  }
}

function canEndStatement(tok: Token): boolean {
  if (tok.kind === "num" || tok.kind === "str" || tok.kind === "tpl" || tok.kind === "regex") {
    return true;
  }
  if (tok.kind === "word") {
    return !REGEX_PREV_KEYWORDS.has(tok.text) && tok.text !== "async" && tok.text !== "class" && tok.text !== "function";
  }
  return tok.text === ")" || tok.text === "]" || tok.text === "}" || tok.text === "++" || tok.text === "--";
}

function needsSpaceBetween(prev: Token, next: Token): boolean {
  const p = prev.text;
  const n = next.text;
  const pLast = p[p.length - 1]!;
  const nFirst = n[0]!;

  // Two word/number tokens (or word before number, e.g. `return 1`, `var a`)
  if (isIdentPart(pLast) && isIdentPart(nFirst)) return true;

  // Keyword `return` followed by `{` inside expression? Actually `return{` is valid JS!
  // Only guard token-merging hazards:
  if (prev.kind === "punct" && next.kind === "punct") {
    if ((p === "+" || p === "++") && (n === "+" || n === "++")) return true;
    if ((p === "-" || p === "--") && (n === "-" || n === "--")) return true;
    if (p === "/" && (n === "/" || n === "*")) return true;
    if (p === "<" && (n === "!" || n === "--")) return true;
    if (p === "!" && n === "=") return true;
    if (p === "=" && n === "=") return true;
    if (p === "=" && n === ">") return true;
    if (p === "&" && n === "&") return true;
    if (p === "|" && n === "|") return true;
    if (p === "?" && (n === "?" || n === ".")) return true;
    if (p === "<" && n === "<") return true;
    if (p === ">" && (n === ">" || n === "=")) return true;
    if (p === "*" && n === "*") return true;
    if (p === "." && n === ".") return true;
  }

  // `1.toString()` hazard if integer followed by `.` (rare since tokenizer keeps decimals together)
  if (prev.kind === "num" && next.kind === "punct" && nFirst === "." && !p.includes(".")) {
    return true;
  }

  // Division `/` followed by `/` or `*`
  if (prev.kind === "punct" && p === "/" && (next.kind === "regex" || nFirst === "/" || nFirst === "*")) {
    return true;
  }

  // `a in /re/` or `return /re/` — actually `return/re/` is valid in ES2020, keep no space!
  return false;
}

function shouldKeepNewline(
  prev: Token,
  next: Token,
  prevBraceKind: BraceKind | undefined,
  prevBraceIsExpr: boolean,
): boolean {
  if (!next.nlBefore) return false;
  if (prev.kind === "punct" && NO_NL_AFTER_PUNCT.has(prev.text)) return false;
  if (next.kind === "punct" && (next.text === "}" || next.text === ")" || next.text === "]" || next.text === ";" || next.text === "," || next.text === "?" || next.text === ":" || next.text === "." || next.text === "?.")) {
    return false;
  }

  // Restricted productions: `return\nfoo`, `throw\nfoo`, `break\nlbl`, `continue\nlbl`, `yield\nfoo`, `await\nfoo`
  if (prev.kind === "word" && RESTRICTED_KEYWORDS.has(prev.text)) {
    return true;
  }

  // After a closing brace of a block / class / function declaration body, newline is usually unnecessary
  // EXCEPT for expression braces (`obj`, `function(){}`, `()=>{}`, `class{}`) or before tokens that continue an expression
  if (prev.kind === "punct" && prev.text === "}" && prevBraceKind && prevBraceKind !== "obj" && !prevBraceIsExpr) {
    if (
      next.kind === "tpl" ||
      next.kind === "regex" ||
      (next.kind === "punct" &&
        (next.text === "(" ||
          next.text === "[" ||
          next.text === "+" ||
          next.text === "-" ||
          next.text === "++" ||
          next.text === "--" ||
          next.text === "/"))
    ) {
      return true;
    }
    return false;
  }

  // After `else`/`do`/`typeof`/`void`/`delete`/`in`/`instanceof`/`of`/`new`/`case`, newline is never needed
  if (prev.kind === "word" && REGEX_PREV_KEYWORDS.has(prev.text)) {
    return false;
  }

  // Before `else`, `catch`, `finally`, newline is unnecessary after a statement block `}`
  if (next.kind === "word" && (next.text === "else" || next.text === "catch" || next.text === "finally")) {
    return false;
  }

  // When previous token can end a statement, keep `\n` for ASI safety
  if (canEndStatement(prev)) {
    return true;
  }
  return false;
}

/**
 * Safely compacts a CSS string literal by stripping comments, redundant
 * whitespace around `{}:;,`, and trailing semicolons before `}`, while
 * preserving quoted strings, `calc(...)` spacing, and `var(...)` tokens.
 */
function minifyCssStringLiteral(raw: string): string {
  if (raw.length < 16) return raw;
  const q = raw[0]!;
  if ((q !== '"' && q !== "'") || raw[raw.length - 1] !== q) return raw;
  const inner = raw.slice(1, -1);
  if (!inner.includes("{") || !inner.includes("}") || !inner.includes(":")) return raw;
  if (!/^(?:\.|#|:host|@media|@keyframes|h[12]\{|li\{|ul\{|svg\{|button\{|span\{|setting-)/.test(inner.trim())) {
    return raw;
  }
  let out = "";
  let i = 0;
  let calcDepth = 0;
  let parenDepth = 0;
  const n = inner.length;
  while (i < n) {
    const ch = inner[i]!;
    const next = i + 1 < n ? inner[i + 1]! : "";
    if (ch === "\\" && i + 1 < n) {
      out += ch + next;
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i + 1 < n && !(inner[i] === "*" && inner[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const sq = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = inner[i]!;
        if (c === "\\" && i + 1 < n) {
          out += c + inner[i + 1]!;
          i += 2;
          continue;
        }
        out += c;
        i++;
        if (c === sq) break;
      }
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      if (calcDepth > 0 || out.endsWith("calc")) calcDepth++;
      out += ch;
      i++;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) parenDepth--;
      if (calcDepth > 0) calcDepth--;
      out += ch;
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      while (i < n && (inner[i] === " " || inner[i] === "\t" || inner[i] === "\n" || inner[i] === "\r")) i++;
      const prev = out.length > 0 ? out[out.length - 1]! : "";
      const nxt = i < n ? inner[i]! : "";
      if (
        prev === "" ||
        nxt === "" ||
        "{}:;,>".includes(prev) ||
        "{}:;,>".includes(nxt) ||
        (calcDepth === 0 && (prev === "(" || nxt === ")"))
      ) {
        continue;
      }
      out += " ";
      continue;
    }
    if (ch === ";" && i + 1 < n && inner[i + 1] === "}") {
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out.length < inner.length ? q + out + q : raw;
}

/**
 * Safely rewrites `true`/`false` to `!0`/`!1` where unambiguous (outside
 * member accesses and object-literal property keys).
 */
function compactBooleans(tokens: Token[]): void {
  const len = tokens.length;
  for (let i = 0; i < len; i++) {
    const t = tokens[i]!;
    if (t.kind !== "word" || (t.text !== "true" && t.text !== "false")) continue;
    if (isMemberPrev(tokens, i)) continue;
    const next = i + 1 < len ? tokens[i + 1] : undefined;
    if (next && next.kind === "punct" && next.text === ":") continue;
    t.text = t.text === "true" ? "!0" : "!1";
    t.kind = "num";
  }
}

function emitCompacted(tokens: Token[], syntax: SyntaxMap): string {
  const len = tokens.length;
  const out: string[] = [];
  let prevEmitted: Token | undefined;
  let prevEmittedIdx = -1;

  for (let i = 0; i < len; i++) {
    const tok = tokens[i]!;

    // Drop redundant `;` immediately before `}` when it is NOT an empty statement body
    if (tok.kind === "punct" && tok.text === ";") {
      const next = i + 1 < len ? tokens[i + 1] : undefined;
      if (next && next.kind === "punct" && next.text === "}" && prevEmitted) {
        const isEmptyBody =
          (prevEmitted.kind === "punct" &&
            (prevEmitted.text === "{" ||
              prevEmitted.text === ";" ||
              prevEmitted.text === ":" ||
              (prevEmitted.text === ")" && prevEmittedIdx >= 0 && syntax.headerCloseParens[prevEmittedIdx] === 1))) ||
          (prevEmitted.kind === "word" && NO_SEMI_AFTER_KEYWORDS.has(prevEmitted.text));
        if (!isEmptyBody) {
          continue;
        }
      }
      // Merge consecutive `var a=...;var b=...;` into `var a=...,b=...;`
      if (
        next &&
        next.kind === "word" &&
        next.text === "var" &&
        prevEmitted &&
        !(prevEmitted.kind === "punct" && (prevEmitted.text === "{" || prevEmitted.text === ";" || prevEmitted.text === "}"))
      ) {
        // Walk back at statement level to verify previous statement started with `var`
        let depth = 0;
        let sawVar = false;
        for (let k = out.length - 1; k >= 0; k--) {
          const piece = out[k]!;
          if (piece === ")" || piece === "]" || piece === "}") depth++;
          else if (piece === "(" || piece === "[" || piece === "{") {
            if (depth === 0) break;
            depth--;
          } else if (depth === 0) {
            if (piece === ";" || piece === "\n") break;
            if (piece === "var") {
              const prevPiece = k > 0 ? out[k - 1] : "";
              if (!prevPiece || prevPiece === "{" || prevPiece === ";" || prevPiece === "}" || prevPiece === "\n") {
                sawVar = true;
              }
              break;
            }
          }
        }
        if (sawVar) {
          out.push(",");
          i++; // skip the following `var`
          prevEmitted = { kind: "punct", text: ",", nlBefore: false, spBefore: false };
          prevEmittedIdx = i;
          continue;
        }
      }
    }

    // Drop redundant trailing `,` immediately before `}` or `]` (never sparse arrays)
    if (tok.kind === "punct" && tok.text === "," && prevEmitted) {
      const next = i + 1 < len ? tokens[i + 1] : undefined;
      if (
        next &&
        next.kind === "punct" &&
        (next.text === "}" || next.text === "]") &&
        !(prevEmitted.kind === "punct" && (prevEmitted.text === "," || prevEmitted.text === "[" || prevEmitted.text === "{"))
      ) {
        continue;
      }
    }

    if (prevEmitted) {
      const prevBk =
        prevEmitted.kind === "punct" && prevEmitted.text === "}" && prevEmittedIdx >= 0
          ? syntax.braceKind[prevEmittedIdx]
          : undefined;
      const prevIsExpr =
        prevEmitted.kind === "punct" && prevEmitted.text === "}" && prevEmittedIdx >= 0
          ? syntax.braceIsExpr[prevEmittedIdx] === 1
          : false;
      if (shouldKeepNewline(prevEmitted, tok, prevBk, prevIsExpr)) {
        out.push("\n");
      } else if (needsSpaceBetween(prevEmitted, tok)) {
        out.push(" ");
      }
    }

    out.push(tok.text);
    prevEmitted = tok;
    prevEmittedIdx = i;
  }

  return out.join("");
}

/**
 * Safely compacts a JavaScript source string with zero runtime dependencies.
 * Memoized with a bounded cache for sub-millisecond repeated lookups.
 */
export function compactSettingsUiSource(source: string): string {
  if (source === _lastInput && _lastOutput !== null) {
    return _lastOutput;
  }
  const hit = _cache.get(source);
  if (hit !== undefined) {
    _lastInput = source;
    _lastOutput = hit;
    return hit;
  }

  const tokens = tokenize(source);
  const syntax = analyzeStructure(tokens);
  mangleLocalBindings(tokens, syntax);
  compactBooleans(tokens);
  const result = emitCompacted(tokens, syntax);

  if (_cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = _cache.keys().next().value;
    if (oldest !== undefined) _cache.delete(oldest);
  }
  _cache.set(source, result);
  _lastInput = source;
  _lastOutput = result;
  return result;
}

/**
 * Zero-dependency ES2020 source compactor for `serializeSettingsUiSource()`.
 *
 * Strips comments, blank lines, and redundant indentation/whitespace outside
 * string, template, and regex literals while preserving newlines for safe ASI.
 * No external dependencies (never imports `esbuild` at runtime).
 */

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
]);

function canStartRegex(prevChar: string, prevWord: string): boolean {
  if (!prevChar) return true;
  if (REGEX_PREV_KEYWORDS.has(prevWord)) return true;
  return "(,=:[!&|?{};+-*%^~<>".includes(prevChar);
}

/**
 * Safely compacts a JavaScript source string by removing comments, empty lines,
 * leading/trailing line whitespace, and collapsing runs of horizontal spaces
 * outside literals.
 */
export function compactSettingsUiSource(source: string): string {
  const n = source.length;
  const chunks: string[] = [];
  let i = 0;
  let lastOut = "";
  let prevSigChar = "";
  let prevWord = "";
  let pendingNewline = false;
  let pendingSpace = false;

  const emit = (str: string): void => {
    if (!str) return;
    chunks.push(str);
    lastOut = str[str.length - 1]!;
  };

  const flushBreak = (isWordStart = false): void => {
    if (!lastOut) {
      pendingNewline = false;
      pendingSpace = false;
      return;
    }
    if (pendingNewline) {
      // Safe to omit newline directly after tokens that cannot end a statement
      if (
        lastOut !== ";" &&
        lastOut !== "{" &&
        lastOut !== "," &&
        lastOut !== ":" &&
        lastOut !== "(" &&
        lastOut !== "["
      ) {
        emit("\n");
      }
      pendingNewline = false;
      pendingSpace = false;
    } else if (pendingSpace) {
      // Keep space only when needed (e.g., keyword before string/regex: `return "x"`, `typeof "x"`, `case "x"`)
      if (
        lastOut !== " " &&
        lastOut !== "\n" &&
        (isWordStart || /[a-zA-Z0-9_$]/.test(lastOut))
      ) {
        emit(" ");
      }
      pendingSpace = false;
    }
  };

  while (i < n) {
    const ch = source[i]!;
    const next = i + 1 < n ? source[i + 1]! : "";

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r") {
      pendingSpace = true;
      i++;
      continue;
    }
    if (ch === "\n") {
      pendingNewline = true;
      pendingSpace = false;
      i++;
      continue;
    }

    // Single-line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && source[i] !== "\n") i++;
      pendingNewline = true;
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i + 1 < n && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") pendingNewline = true;
        i++;
      }
      i += 2;
      pendingSpace = true;
      continue;
    }

    // String literals ("..." or '...')
    if (ch === '"' || ch === "'") {
      flushBreak(false);
      const quote = ch;
      const start = i;
      i++;
      while (i < n) {
        const c = source[i]!;
        if (c === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        i++;
      }
      emit(source.slice(start, i));
      prevSigChar = quote;
      prevWord = "";
      continue;
    }

    // Template literal (`...`)
    if (ch === "`") {
      flushBreak(false);
      const start = i;
      i++;
      let depth = 0;
      while (i < n) {
        const c = source[i]!;
        if (c === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (c === "$" && source[i + 1] === "{") {
          depth++;
          i += 2;
          continue;
        }
        if (c === "}" && depth > 0) {
          depth--;
        } else if (c === "`" && depth === 0) {
          i++;
          break;
        }
        i++;
      }
      emit(source.slice(start, i));
      prevSigChar = "`";
      prevWord = "";
      continue;
    }

    // Regex literal
    if (ch === "/" && canStartRegex(prevSigChar, prevWord)) {
      flushBreak(false);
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
          while (i < n && /[a-z]/i.test(source[i]!)) {
            i++;
          }
          break;
        }
        i++;
      }
      emit(source.slice(start, i));
      prevSigChar = "/";
      prevWord = "";
      continue;
    }

    // Identifier / keyword
    if (/[a-zA-Z_$]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[a-zA-Z0-9_$]/.test(source[i]!)) {
        i++;
      }
      const word = source.slice(start, i);
      if (pendingNewline) {
        if (
          lastOut &&
          lastOut !== ";" &&
          lastOut !== "{" &&
          lastOut !== "," &&
          lastOut !== ":" &&
          lastOut !== "(" &&
          lastOut !== "["
        ) {
          emit("\n");
        }
      } else if (pendingSpace && lastOut && /[a-zA-Z0-9_$]/.test(lastOut)) {
        emit(" ");
      }
      pendingNewline = false;
      pendingSpace = false;
      emit(word);
      prevSigChar = word[word.length - 1]!;
      prevWord = word;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[0-9a-zA-Z_.]/.test(source[i]!)) {
        i++;
      }
      const num = source.slice(start, i);
      if (pendingNewline) {
        if (
          lastOut &&
          lastOut !== ";" &&
          lastOut !== "{" &&
          lastOut !== "," &&
          lastOut !== ":" &&
          lastOut !== "(" &&
          lastOut !== "["
        ) {
          emit("\n");
        }
      } else if (pendingSpace && lastOut && /[a-zA-Z0-9_$]/.test(lastOut)) {
        emit(" ");
      }
      pendingNewline = false;
      pendingSpace = false;
      emit(num);
      prevSigChar = num[num.length - 1]!;
      prevWord = "";
      continue;
    }

    // Punctuation / operators: keep spaces only when needed to avoid token merging
    if (pendingNewline) {
      if (
        lastOut &&
        lastOut !== ";" &&
        lastOut !== "{" &&
        lastOut !== "," &&
        lastOut !== ":" &&
        (ch === "(" || ch === "[" || ch === "+" || ch === "-" || ch === "`" || ch === "/")
      ) {
        emit("\n");
      } else if (
        lastOut &&
        lastOut !== ";" &&
        lastOut !== "{" &&
        lastOut !== "," &&
        lastOut !== ":" &&
        lastOut !== "}" &&
        ch !== "}" &&
        ch !== ")" &&
        ch !== "]" &&
        ch !== ";" &&
        ch !== "," &&
        ch !== "." &&
        ch !== "?" &&
        ch !== ":"
      ) {
        if (
          prevSigChar !== "." &&
          prevSigChar !== "(" &&
          prevSigChar !== "[" &&
          !"=+-*%&|^!<>?".includes(prevSigChar)
        ) {
          emit("\n");
        }
      }
    } else if (pendingSpace && lastOut) {
      // Prevent turning `+ +` into `++`, `- -` into `--`, `/ *` into `/*`, etc.
      if (
        (lastOut === "+" && ch === "+") ||
        (lastOut === "-" && ch === "-") ||
        (lastOut === "/" && (ch === "/" || ch === "*")) ||
        (prevWord === "return" && ch === "{") ||
        (lastOut === ch && "<>&|=?".includes(ch))
      ) {
        emit(" ");
      }
    }
    pendingNewline = false;
    pendingSpace = false;
    emit(ch);
    prevSigChar = ch;
    prevWord = "";
    i++;
  }

  return chunks.join("");
}

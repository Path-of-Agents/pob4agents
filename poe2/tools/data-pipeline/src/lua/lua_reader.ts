// SPDX-License-Identifier: GPL-3.0-only
export type LuaValue = null | boolean | number | string | LuaTableValue;

export interface LuaTableValue {
  readonly kind: "table";
  readonly array: readonly LuaValue[];
  readonly entries: Readonly<Record<string, LuaValue>>;
}

export function isLuaTable(value: LuaValue | undefined): value is LuaTableValue {
  return typeof value === "object" && value !== null && value.kind === "table";
}

type TokenKind =
  | "lbrace"
  | "rbrace"
  | "lbracket"
  | "rbracket"
  | "lparen"
  | "rparen"
  | "equals"
  | "comma"
  | "semi"
  | "op"
  | "string"
  | "number"
  | "ident"
  | "eof";

interface Token {
  readonly kind: TokenKind;
  readonly value: string;
  readonly pos: number;
}

function readLongBracket(src: string, start: number): { text: string; end: number } | null {
  if (src[start] !== "[") {
    return null;
  }
  let eq = 0;
  let i = start + 1;
  while (i < src.length && src[i] === "=") {
    eq += 1;
    i += 1;
  }
  if (src[i] !== "[") {
    return null;
  }
  const contentStart = i + 1;
  const closeSeq = `]${"=".repeat(eq)}]`;
  const closeIdx = src.indexOf(closeSeq, contentStart);
  if (closeIdx === -1) {
    throw new Error(`Unterminated Lua long bracket string at offset ${start}`);
  }
  let text = src.slice(contentStart, closeIdx);
  if (text.startsWith("\r\n")) {
    text = text.slice(2);
  } else if (text.startsWith("\n")) {
    text = text.slice(1);
  }
  return { text, end: closeIdx + closeSeq.length };
}

function readQuotedString(src: string, start: number): { text: string; end: number } {
  const quote = src[start];
  let out = "";
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === quote) {
      return { text: out, end: i + 1 };
    }
    if (ch === "\\") {
      const next = src[i + 1];
      if (next === undefined) {
        break;
      }
      if (next === "n") {
        out += "\n";
      } else if (next === "r") {
        out += "\r";
      } else if (next === "t") {
        out += "\t";
      } else {
        out += next;
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  throw new Error(`Unterminated Lua quoted string at offset ${start}`);
}

function tokenizeLua(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = src.length;

  while (i < len) {
    const ch = src[i];
    if (ch === undefined) {
      break;
    }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if (ch === "-" && src[i + 1] === "-") {
      const longComment = readLongBracket(src, i + 2);
      if (longComment !== null) {
        i = longComment.end;
      } else {
        const nl = src.indexOf("\n", i + 2);
        i = nl === -1 ? len : nl + 1;
      }
      continue;
    }
    if (ch === "{") {
      tokens.push({ kind: "lbrace", value: "{", pos: i });
      i += 1;
      continue;
    }
    if (ch === "}") {
      tokens.push({ kind: "rbrace", value: "}", pos: i });
      i += 1;
      continue;
    }
    if (ch === "[") {
      const longStr = readLongBracket(src, i);
      if (longStr !== null) {
        tokens.push({ kind: "string", value: longStr.text, pos: i });
        i = longStr.end;
      } else {
        tokens.push({ kind: "lbracket", value: "[", pos: i });
        i += 1;
      }
      continue;
    }
    if (ch === "]") {
      tokens.push({ kind: "rbracket", value: "]", pos: i });
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen", value: "(", pos: i });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", value: ")", pos: i });
      i += 1;
      continue;
    }
    if (ch === "." && src[i + 1] === ".") {
      tokens.push({ kind: "op", value: "..", pos: i });
      i += 2;
      continue;
    }
    if (ch === "=" && src[i + 1] !== "=") {
      tokens.push({ kind: "equals", value: "=", pos: i });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma", value: ",", pos: i });
      i += 1;
      continue;
    }
    if (ch === ";") {
      tokens.push({ kind: "semi", value: ";", pos: i });
      i += 1;
      continue;
    }
    if (ch === "+" || ch === "*" || ch === "/" || ch === "%") {
      tokens.push({ kind: "op", value: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const str = readQuotedString(src, i);
      tokens.push({ kind: "string", value: str.text, pos: i });
      i = str.end;
      continue;
    }
    const nextChar = src[i + 1];
    if (
      (ch >= "0" && ch <= "9") ||
      (ch === "-" && nextChar !== undefined && nextChar >= "0" && nextChar <= "9")
    ) {
      const start = i;
      if (ch === "-") {
        i += 1;
      }
      while (i < len && /[0-9a-fA-FxX._eE+-]/.test(src[i] ?? "")) {
        const cur = src[i];
        if ((cur === "+" || cur === "-") && src[i - 1] !== "e" && src[i - 1] !== "E") {
          break;
        }
        i += 1;
      }
      tokens.push({ kind: "number", value: src.slice(start, i), pos: start });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_.]/.test(src[i] ?? "")) {
        i += 1;
      }
      tokens.push({ kind: "ident", value: src.slice(start, i), pos: start });
      continue;
    }
    i += 1;
  }

  tokens.push({ kind: "eof", value: "", pos: len });
  return tokens;
}

class LuaParser {
  private readonly tokens: readonly Token[];
  private cursor = 0;

  constructor(tokens: readonly Token[]) {
    this.tokens = tokens;
  }

  peek(offset = 0): Token {
    const idx = Math.min(this.cursor + offset, this.tokens.length - 1);
    return this.tokens[idx] ?? { kind: "eof", value: "", pos: 0 };
  }

  consume(): Token {
    const tok = this.peek();
    if (this.cursor < this.tokens.length - 1) {
      this.cursor += 1;
    }
    return tok;
  }

  expect(kind: TokenKind): Token {
    const tok = this.consume();
    if (tok.kind !== kind) {
      throw new Error(
        `Expected Lua token '${kind}', got '${tok.kind}' (${tok.value}) at ${tok.pos}`,
      );
    }
    return tok;
  }

  private skipBalancedParens(): void {
    this.expect("lparen");
    let depth = 1;
    while (depth > 0 && this.peek().kind !== "eof") {
      const tok = this.consume();
      if (tok.kind === "lparen") {
        depth += 1;
      } else if (tok.kind === "rparen") {
        depth -= 1;
      }
    }
  }

  private skipLuaFunction(): void {
    if (this.peek().kind === "lparen") {
      this.skipBalancedParens();
    }
    let blockDepth = 1;
    while (blockDepth > 0 && this.peek().kind !== "eof") {
      const tok = this.consume();
      if (tok.kind === "ident") {
        // In Lua, `for ... do` and `while ... do` share one `end` with their `do` keyword.
        if (tok.value === "function" || tok.value === "if" || tok.value === "do") {
          blockDepth += 1;
        } else if (tok.value === "end") {
          blockDepth -= 1;
        }
      }
    }
  }

  private parsePrimaryValue(): LuaValue {
    const tok = this.peek();
    if (tok.kind === "lbrace") {
      return this.parseTable();
    }
    if (tok.kind === "lparen") {
      this.skipBalancedParens();
      return null;
    }
    if (tok.kind === "string") {
      this.consume();
      return tok.value;
    }
    if (tok.kind === "number") {
      this.consume();
      const num = Number(tok.value);
      if (Number.isNaN(num)) {
        throw new Error(`Invalid Lua number '${tok.value}' at ${tok.pos}`);
      }
      return num;
    }
    if (tok.kind === "ident") {
      this.consume();
      if (tok.value === "function") {
        this.skipLuaFunction();
        return null;
      }
      if (this.peek().kind === "lparen") {
        this.skipBalancedParens();
        return null;
      }
      if (tok.value === "true") {
        return true;
      }
      if (tok.value === "false") {
        return false;
      }
      if (tok.value === "nil") {
        return null;
      }
      return tok.value;
    }
    throw new Error(`Unexpected Lua token '${tok.kind}' (${tok.value}) at ${tok.pos}`);
  }

  parseValue(): LuaValue {
    let val = this.parsePrimaryValue();
    while (this.peek().kind === "op") {
      const op = this.consume();
      const rhs = this.parsePrimaryValue();
      if (op.value === ".." && typeof val === "string" && typeof rhs === "string") {
        val = `${val}${rhs}`;
      }
    }
    return val;
  }

  parseTable(): LuaTableValue {
    this.expect("lbrace");
    const array: LuaValue[] = [];
    const entries: Record<string, LuaValue> = Object.create(null);

    while (this.peek().kind !== "rbrace" && this.peek().kind !== "eof") {
      const tok = this.peek();
      if (tok.kind === "lbracket") {
        this.consume();
        const keyTok = this.consume();
        if (keyTok.kind !== "string" && keyTok.kind !== "number" && keyTok.kind !== "ident") {
          throw new Error(`Invalid Lua table key token '${keyTok.kind}' at ${keyTok.pos}`);
        }
        this.expect("rbracket");
        this.expect("equals");
        setLuaEntry(entries, keyTok.value, this.parseValue());
      } else if (tok.kind === "ident" && this.peek(1).kind === "equals") {
        const keyTok = this.consume();
        this.consume();
        setLuaEntry(entries, keyTok.value, this.parseValue());
      } else {
        array.push(this.parseValue());
      }

      const sep = this.peek();
      if (sep.kind === "comma" || sep.kind === "semi") {
        this.consume();
      }
    }

    this.expect("rbrace");
    return { kind: "table", array, entries };
  }

  parseReturnTable(): LuaTableValue {
    while (this.peek().kind !== "eof") {
      const tok = this.peek();
      if (tok.kind === "ident" && tok.value === "return") {
        this.consume();
        return this.parseTable();
      }
      this.consume();
    }
    throw new Error("No top-level 'return { ... }' table found in Lua source");
  }

  parseIndexedAssignments(targetTableName: string): Readonly<Record<string, LuaValue>> {
    const out: Record<string, LuaValue> = Object.create(null);
    while (this.peek().kind !== "eof") {
      const tok = this.peek();
      if (
        tok.kind === "ident" &&
        tok.value === targetTableName &&
        this.peek(1).kind === "lbracket"
      ) {
        this.consume();
        this.consume();
        const keyTok = this.consume();
        if (keyTok.kind !== "string" && keyTok.kind !== "number") {
          throw new Error(`Invalid indexed key for ${targetTableName} at ${keyTok.pos}`);
        }
        this.expect("rbracket");
        this.expect("equals");
        setLuaEntry(out, keyTok.value, this.parseValue());
        continue;
      }
      this.consume();
    }
    return out;
  }

  parsePropertyAssignments(objectPrefix: string): Readonly<Record<string, LuaValue>> {
    const out: Record<string, LuaValue> = Object.create(null);
    const prefix = `${objectPrefix}.`;
    while (this.peek().kind !== "eof") {
      const tok = this.peek();
      if (tok.kind === "ident" && tok.value.startsWith(prefix) && this.peek(1).kind === "equals") {
        const propName = tok.value.slice(prefix.length);
        this.consume();
        this.consume();
        if (propName.length > 0) {
          setLuaEntry(out, propName, this.parseValue());
        }
        continue;
      }
      this.consume();
    }
    return out;
  }
}

function setLuaEntry(target: Record<string, LuaValue>, key: string, value: LuaValue): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function orderedLuaTableValues(tbl: LuaTableValue): LuaValue[] {
  const numVals = Object.keys(tbl.entries)
    .filter((k) => /^\d+$/.test(k))
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => tbl.entries[k] ?? null);
  return [...tbl.array, ...numVals];
}

export function parseLuaReturnTable(source: string): LuaTableValue {
  const parser = new LuaParser(tokenizeLua(source));
  return parser.parseReturnTable();
}

export function parseLuaIndexedTable(
  source: string,
  targetTableName: string,
): Readonly<Record<string, LuaValue>> {
  const parser = new LuaParser(tokenizeLua(source));
  return parser.parseIndexedAssignments(targetTableName);
}

export function parseLuaPropertyAssignments(
  source: string,
  objectPrefix: string,
): Readonly<Record<string, LuaValue>> {
  const parser = new LuaParser(tokenizeLua(source));
  return parser.parsePropertyAssignments(objectPrefix);
}

export function luaString(val: LuaValue | undefined): string | undefined {
  return typeof val === "string" ? val : undefined;
}

export function luaNumber(val: LuaValue | undefined): number | undefined {
  return typeof val === "number" ? val : undefined;
}

export function luaBoolean(val: LuaValue | undefined): boolean | undefined {
  return typeof val === "boolean" ? val : undefined;
}

export function luaStringArray(val: LuaValue | undefined): string[] {
  if (!isLuaTable(val)) {
    return [];
  }
  const out: string[] = [];
  for (const elem of val.array) {
    if (typeof elem === "string" && elem.length > 0) {
      out.push(elem);
    }
  }
  return out;
}

export function luaTrueTagKeys(val: LuaValue | undefined): string[] {
  if (!isLuaTable(val)) {
    return [];
  }
  const out: string[] = [];
  for (const [k, v] of Object.entries(val.entries)) {
    if (v === true) {
      out.push(k);
    }
  }
  for (const elem of val.array) {
    if (typeof elem === "string" && elem.length > 0 && !out.includes(elem)) {
      out.push(elem);
    }
  }
  out.sort();
  return out;
}

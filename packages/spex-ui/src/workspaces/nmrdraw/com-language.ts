// A small CodeMirror 6 language mode for NMRPipe `.com` scripts: comments,
// program names, `-fn` function names, flags, numbers and strings.

import { StreamLanguage, type StreamParser } from "@codemirror/language";

interface ComState {
  /** The next word is a function name (after `-fn`). */
  afterFn: boolean;
  /** At the start of a pipeline stage (line start or after `|`). */
  atProgram: boolean;
}

const parser: StreamParser<ComState> = {
  name: "nmrpipe-com",
  startState: () => ({ afterFn: false, atProgram: true }),
  token(stream, state) {
    if (stream.sol() && !state.afterFn) {
      state.atProgram = true;
    }
    if (stream.eatSpace()) {
      return null;
    }
    if (stream.peek() === "#") {
      stream.skipToEnd();
      return "comment";
    }
    const ch = stream.next()!;
    if (ch === "|" || ch === ";") {
      state.atProgram = true;
      return "operator";
    }
    if (ch === "\\") {
      return "operator";
    }
    if (ch === "'" || ch === '"') {
      while (!stream.eol()) {
        if (stream.next() === ch) {
          break;
        }
      }
      state.atProgram = false;
      return "string";
    }
    stream.eatWhile(/[^\s|;#'"\\]/);
    const word = stream.current();
    if (state.afterFn) {
      state.afterFn = false;
      return "keyword";
    }
    if (word === "-fn") {
      state.afterFn = true;
      return "keyword";
    }
    if (state.atProgram) {
      state.atProgram = false;
      return "variableName.special";
    }
    if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?%?$/.test(word)) {
      return "number";
    }
    if (/^-[A-Za-z]/.test(word)) {
      return "attributeName";
    }
    return null;
  },
  languageData: { commentTokens: { line: "#" } },
};

export const comLanguage = StreamLanguage.define(parser);

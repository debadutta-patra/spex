import { describe, expect, it } from "vitest";

import { logProblems } from "./problems";

function setUp(answer: () => Promise<void> = async () => undefined) {
  const page = new EventTarget();
  const written: [string, string, string | undefined][] = [];
  const stop = logProblems(page, {
    writeLog: (level, message, detail) => {
      written.push([level, message, detail]);
      return answer();
    },
  });
  const fire = (type: string, fields: object) => page.dispatchEvent(Object.assign(new Event(type), fields));
  return { fire, written, stop };
}

describe("logProblems", () => {
  it("writes errors and unhandled rejections with their stack", () => {
    const { fire, written } = setUp();
    const error = new TypeError("x is undefined");
    error.stack = "draw@app.js:1:2";
    fire("error", { error, message: "ignored" });
    fire("unhandledrejection", { reason: error });
    // A script error without an object, and a command of the backend that failed.
    fire("error", { error: null, message: "Script error.", filename: "a.js", lineno: 3, colno: 4 });
    fire("unhandledrejection", { reason: "no such file" });
    fire("unhandledrejection", { reason: { message: "odd" } });
    expect(written).toEqual([
      ["error", "error: TypeError: x is undefined", "draw@app.js:1:2"],
      ["error", "unhandled rejection: TypeError: x is undefined", "draw@app.js:1:2"],
      ["error", "error: Script error.", "at a.js:3:4"],
      ["error", "unhandled rejection: no such file", ""],
      ["error", "unhandled rejection: odd", ""],
    ]);
  });

  it("writes a repeated error once and leaves out harmless ones", () => {
    const { fire, written } = setUp();
    for (let i = 0; i < 5; i++) {
      fire("error", { error: new Error("each frame") });
      fire("webglcontextlost", {});
      fire("error", { message: "ResizeObserver loop completed with undelivered notifications." });
    }
    expect(written.map((w) => w[1])).toEqual(["error: Error: each frame", "error: a plot lost its graphics context"]);
    for (let i = 0; i < 500; i++) {
      fire("error", { error: new Error(`number ${i}`) });
    }
    expect(written).toHaveLength(100);
  });

  it("does not make an error of a log that cannot be written", async () => {
    // Vitest fails the run on an unhandled rejection.
    const { fire, written, stop } = setUp(() => Promise.reject(new Error("no backend")));
    fire("error", { error: new Error("one") });
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop();
    fire("error", { error: new Error("two") });
    expect(written).toHaveLength(1);
  });
});

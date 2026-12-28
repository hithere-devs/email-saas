import { describe, expect, it, vi } from "vitest";
import { runCode } from "./sandbox";

describe("code the agent wrote", () => {
  it("gets input and gives an answer", async () => {
    expect(await runCode("return input.a + input.b", { a: 2, b: 3 })).toBe("5");
    expect(await runCode("return { list: [1, 2].map((n) => n * 2) }", null)).toBe('{"list":[2,4]}');
    expect(await runCode("await null; return 'text'", {})).toBe("text");
  });

  it("sees nothing of this server", async () => {
    const seen = await runCode(
      "return ['process', 'require', 'fetch', 'module', 'Buffer', 'setTimeout'].filter((n) => n in globalThis)",
      {},
    );
    expect(seen).toBe("[]");
    await expect(
      runCode("return (await import('node:fs')).readFileSync('/etc/hosts')", {}),
    ).rejects.toThrow();
  });

  it("is stopped when it runs too long, or uses too much memory", async () => {
    await expect(runCode("while (true) {}", {})).rejects.toThrow("too long");
    await expect(runCode("await new Promise(() => {})", {})).rejects.toThrow("never happens");
    await expect(
      runCode("const all = []; while (true) all.push('x'.repeat(1e6) + all.length)", {}),
    ).rejects.toThrow();
    // The next one is not affected.
    expect(await runCode("return 1", {})).toBe("1");
  }, 20_000);

  it("explains what went wrong", async () => {
    await expect(runCode("throw new Error('No rate for ' + input)", "XYZ")).rejects.toThrow(
      "No rate for XYZ",
    );
    await expect(runCode("return (", {})).rejects.toThrow();
  });

  it("reaches only the hosts that were approved", async () => {
    const request = vi.fn(async (url: string) => ({ status: 200, text: JSON.stringify({ url }) }));
    const code =
      "const [a, b] = await Promise.all([fetch('https://a.example/1'), fetch('https://a.example/2')]); return [(await a.json()).url, b.ok]";
    expect(await runCode(code, {}, { hosts: ["a.example"], request })).toBe(
      '["https://a.example/1",true]',
    );
    expect(request.mock.calls[0]).toMatchObject(["https://a.example/1", {}, ["a.example"]]);
    // The real one refuses other hosts and this machine, before any request is made.
    for (const url of ["https://b.example/", "http://127.0.0.1:4000/", "http://localhost:4000/"])
      await expect(
        runCode(`return (await fetch('${url}')).status`, {}, { hosts: ["a.example", "127.0.0.1"] }),
      ).rejects.toThrow("not approved");
  });

  it("cannot ask the web forever", async () => {
    const request = vi.fn(async () => ({ status: 200, text: "" }));
    await expect(
      runCode(
        "while (true) await fetch('https://a.example/')",
        {},
        { hosts: ["a.example"], request },
      ),
    ).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(20);
  });
});

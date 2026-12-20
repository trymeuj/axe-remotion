import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";

function run(t, scenario, args = [], keys = {TWITTERAPI_IO_KEY: "old", BLIPBIRD_API_KEY: "new"}) {
  const cwd = mkdtempSync(join(tmpdir(), "x-reference-"));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const out = join(cwd, "public/x-reference");
  mkdirSync(out, {recursive: true});
  writeFileSync(join(out, "creators.json"), "{}");
  mkdirSync(join(cwd, "scripts"));
  cpSync(join(import.meta.dirname, "fetch-x-references.mjs"), join(cwd, "scripts/fetch.mjs"));
  const mock = `
    globalThis.fetch = async (input, options) => {
      const url = new URL(input);
      console.log(JSON.stringify([url.host, url.pathname + url.search, options?.headers?.["x-api-key"], options?.redirect]));
      if (url.host === "pbs.twimg.com") return new Response("image");
      if (process.env.SCENARIO === "gone") return new Response("private error", {status: 410});
      const userName = url.searchParams.get("userName");
      if (userName) return Response.json({status: "success", data: {
        id: "42", userName, profilePicture: process.env.SCENARIO === "badAvatar" ? "https://example.org/a.jpg" : "https://pbs.twimg.com/a_normal.jpg",
      }});
      const tweets = [{id: "5", text: "audience"}, {id: "6", text: "other"}];
      if (process.env.SCENARIO === "error") return Response.json({status: "error", tweets: []});
      if (process.env.SCENARIO === "invalid") return Response.json({status: "success"});
      if (process.env.SCENARIO === "legacy") return Response.json({data: {tweets}});
      return Response.json({status: "success", tweets, has_next_page: true, next_cursor: "more"});
    };
    await import("./scripts/fetch.mjs");
  `;
  const p = spawnSync(process.execPath, ["--input-type=module", "-e", mock, "fetch.mjs", ...args], {
    cwd, encoding: "utf8", env: {SCENARIO: scenario, ...keys},
  });
  const calls = p.stdout.split("\n").filter((s) => s.startsWith("[")).map((s) => JSON.parse(s));
  return {...p, calls, saved: JSON.parse(readFileSync(join(out, "creators.json"), "utf8"))};
}

for (const mode of ["flat", "legacy"]) {
  test(mode + " timeline preserves the matching post and fetches one page", (t) => {
    const optIn = mode === "flat";
    const p = run(t, mode, optIn ? ["--blipbird"] : []);
    assert.equal(p.status, 0, p.stderr);
    assert.deepEqual(p.saved.relevantJustinWelshPosts.map((post) => post.id), ["5"]);
    assert.equal(p.calls.length, 5);
    for (const [host, , key, redirect] of p.calls) {
      if (host === "pbs.twimg.com") assert.equal(key, null);
      else {
        assert.equal(host, optIn ? "api.blipbird.com" : "api.twitterapi.io");
        assert.equal(key, optIn ? "new" : "old");
        assert.equal(redirect, "error");
      }
    }
    assert.equal(p.calls.at(-1)[1], "/twitter/user/tweet_timeline?userId=42&includeReplies=false");
  });
}

test("the viewer option only downloads the viewer avatar", (t) => {
  const p = run(t, "flat", ["--viewer-avatar", "--blipbird"]);
  assert.equal(p.status, 0, p.stderr);
  assert.deepEqual(p.calls, [
    ["api.blipbird.com", "/twitter/user/info?userName=ujjwalmathur03", "new", "error"],
    ["pbs.twimg.com", "/a_400x400.jpg", null, "error"],
  ]);
  assert.deepEqual(p.saved, {});
});

test("no key fallback or sharing", (t) => {
  for (const key of ["", "  ", "old"]) {
    const p = run(t, "flat", ["--blipbird"], {TWITTERAPI_IO_KEY: "old", BLIPBIRD_API_KEY: key});
    assert.equal(p.status, 1);
    assert.deepEqual(p.calls, []);
  }
});

for (const reason of ["error", "invalid", "gone"]) {
  test(reason + " stops without overwriting creators.json or falling back", (t) => {
    const p = run(t, reason, reason === "gone" ? [] : ["--blipbird"]);
    assert.equal(p.status, 1);
    assert.deepEqual(p.saved, {});
    assert.equal(p.calls.length, reason === "gone" ? 1 : 5);
    assert.doesNotMatch(p.stderr, /private error/);
    if (reason === "gone") assert.match(p.stderr, /410/);
  });
}

test("unexpected avatar origin stops before download", (t) => {
  const p = run(t, "badAvatar", ["--blipbird"]);
  assert.equal(p.status, 1);
  assert.equal(p.calls.length, 1);
  assert.match(p.stderr, /Unexpected avatar/);
});

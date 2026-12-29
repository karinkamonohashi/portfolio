import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { UserError } from "./build.mjs";
import { fetchProject, run, summarizeCommits, toJstDate } from "./update-github.mjs";

test("日付を日本時間に直す", () => {
  assert.equal(toJstDate("2026-12-27T14:59:59Z"), "2026-12-27");
  assert.equal(toJstDate("2026-12-27T15:00:00Z"), "2026-12-28");
  assert.equal(toJstDate("2026-12-31T15:00:00Z"), "2027-01-01");
  assert.throws(() => toJstDate("x"), UserError);
});

test("コミットを集計し、マージを除いた数も出す", () => {
  assert.deepEqual(
    summarizeCommits([
      { parents: 2, date: "2026-12-27T15:00:00Z" },
      { parents: 1, date: "2026-12-01T00:00:00Z" },
      { parents: 0, date: "2026-11-27T15:00:00Z" },
    ]),
    { commitsTotal: 3, commits: 2, firstCommit: "2026-11-28", lastCommit: "2026-12-28" },
  );
  assert.throws(() => summarizeCommits([]), UserError);
});

// ghの代わり。2ページ分がつながった出力を返す
const fakeGet = async (endpoint, ...options) => {
  if (endpoint.includes("/commits?")) {
    assert.ok(options.includes("--paginate"));
    assert.match(endpoint, /sha=abc&per_page=100/);
    return '{"parents":2,"date":"2026-12-02T00:00:00Z"}\n{"parents":0,"date":"2026-12-01T00:00:00Z"}\n';
  }
  if (endpoint.includes("/commits/")) return "abc\n";
  return '"main"\n';
};
const record = { commitsTotal: 2, commits: 1, firstCommit: "2026-12-01", lastCommit: "2026-12-02" };

test("取得結果をまとめる", async () => {
  assert.deepEqual(await fetchProject("o/r", fakeGet), record);
});

test("実行: repo のある作品だけを書き込む、--check、取得失敗", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "update-github-"));
  t.after(() => rm(root, { recursive: true }));
  const works = path.join(root, "content/works");
  await mkdir(works, { recursive: true });
  const put = (name, work) => writeFile(path.join(works, `${name}.json`), JSON.stringify(work));
  await put("a", { order: 1, repo: "owner/secret-a" });
  await put("b", { order: 2, repo: "" });
  await put("c", { order: 3, repo: "owner/secret-c" });
  await put("_template", { order: 9, repo: "owner/template" });

  const file = path.join(root, "data", "github.json");
  const options = { root, get: fakeGet, log: { log() {} }, now: new Date("2026-12-28T00:00:00Z") };

  assert.equal(await run({ ...options, check: true }), 1);
  await assert.rejects(access(file), "--check では書き込まない");

  assert.equal(await run(options), 0);
  const written = await readFile(file, "utf8");
  assert.deepEqual(JSON.parse(written), { updatedAt: "2026-12-28", projects: { a: record, c: record } });
  assert.doesNotMatch(written, /owner|secret|https?:|@/);

  const later = { ...options, now: new Date("2027-01-05T00:00:00Z") };
  assert.equal(await run({ ...later, check: true }), 0, "日付だけの違いは差分にしない");

  const failing = async (endpoint, ...rest) => {
    if (endpoint.includes("secret-c")) throw new UserError("失敗");
    return fakeGet(endpoint, ...rest);
  };
  await assert.rejects(run({ ...later, get: failing }), /c: 失敗/);
  assert.equal(await readFile(file, "utf8"), written);
  assert.deepEqual(await readdir(path.join(root, "data")), ["github.json"], "一時ファイルを残さない");
});

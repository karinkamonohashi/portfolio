import assert from "node:assert/strict";
import { access, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  UserError, escapeHtml, fetchProject, formatPeriod, run,
  summarizeCommits, summarizeLanguages, toJstDate, updateHtml,
} from "./update-github.mjs";

const li = (name, share, value) =>
  `<li><span>${name}</span><span class="lang-value">${share}</span>` +
  `<span class="lang-bar" style="--value: ${value}" aria-hidden="true"></span></li>`;
const project = (over = {}) => ({
  commitsTotal: 12, commits: 10, firstCommit: "2026-11-28", lastCommit: "2026-12-28",
  languages: [{ name: "TypeScript", percent: 92.1 }, { name: "その他", percent: 7.9 }], ...over,
});
const data = (over) => ({
  updatedAt: "2026-12-28",
  projects: { furima: project(over), todooo: project() },
});

test("日付を日本時間に直す", () => {
  assert.equal(toJstDate("2026-12-27T14:59:59Z"), "2026-12-27");
  assert.equal(toJstDate("2026-12-27T15:00:00Z"), "2026-12-28");
  assert.equal(toJstDate("2026-12-31T15:00:00Z"), "2027-01-01");
  assert.throws(() => toJstDate("x"), UserError);
});

test("期間の表記", () => {
  assert.equal(formatPeriod("2026-11-28", "2026-12-28"), "2026年11月28日〜12月28日");
  assert.equal(formatPeriod("2026-12-31", "2027-01-01"), "2026年12月31日〜2027年1月1日");
  assert.equal(formatPeriod("2026-05-01", "2026-05-01"), "2026年5月1日");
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

test("言語の割合: 1%未満だけをその他にまとめる", () => {
  assert.deepEqual(summarizeLanguages({ CSS: 10, Shell: 9, TypeScript: 976, Ruby: 5 }), [
    { name: "TypeScript", percent: 97.6 },
    { name: "CSS", percent: 1 },
    { name: "その他", percent: 1.4 },
  ]);
  assert.deepEqual(summarizeLanguages({}), []);
});

test("目印の中だけを書き換え、ほかは変えない", () => {
  const html = [
    '<!doctype html>\r\n<!-- 例: <span data-gh="furima.commits">x</span> -->',
    `<script>const a = '<span data-gh="furima.commits">x</span>';</script>`,
    '<p title="a > b">前 <span class="n" data-gh="furima.commits">0</span> 後 $& </p>',
    "<span data-gh='furima.period'></span>",
    '  <ul data-gh="furima.languages" class="l"><li>古い <span>1%</span></li></ul>',
    '<time datetime="2000-01-01" data-gh="updatedAt">古い</time>  ',
  ].join("\r\n");
  const result = updateHtml(html, data());
  const expected = html
    .replace('data-gh="furima.commits">0<', 'data-gh="furima.commits">10<')
    .replace("'furima.period'><", "'furima.period'>2026年11月28日〜12月28日<")
    .replace(
      "<li>古い <span>1%</span></li></ul>",
      `\r\n    ${li("TypeScript", "92.1%", 92.1)}\r\n    ${li("その他", "7.9%", 7.9)}\r\n  </ul>`,
    )
    .replace("2000-01-01", "2026-12-28")
    .replace(">古い</time>", ">2026年12月28日</time>");
  assert.equal(result.html, expected);
  assert.equal(updateHtml(result.html, data()).html, result.html, "2回目は変わらない");
});

test("値をエスケープする", () => {
  assert.equal(escapeHtml(`<a b="c" d='e'>&`), "&lt;a b=&quot;c&quot; d=&#39;e&#39;&gt;&amp;");
  const { html } = updateHtml('<p><ul data-gh="furima.languages"></ul></p>',
    data({ languages: [{ name: "<img src=x>&", percent: 100 }] }));
  assert.equal(html, `<p><ul data-gh="furima.languages">${li("&lt;img src=x&gt;&amp;", "100.0%", 100)}</ul></p>`);
});

test("目印なし・未対応の目印は書き換えず知らせる", () => {
  const html = '<p>本文</p><b data-gh="furima.commits">1</b><span data-gh="x.commits">1</span>';
  const result = updateHtml(html, data());
  assert.equal(result.html, html);
  assert.equal(result.missing.length, 7);
  assert.equal(result.unknown.length, 2);
});

test("閉じタグなし・同じタグの入れ子は壊さず止める", () => {
  assert.throws(() => updateHtml('<span data-gh="furima.commits">1', data()), UserError);
  assert.throws(() => updateHtml('<span data-gh="furima.commits"><span>1</span></span>', data()), UserError);
});

// ghの代わり。2ページ分がつながった出力を返す
const fakeGet = async (endpoint, ...options) => {
  if (endpoint.endsWith("/languages")) return '{"HTML":100}';
  if (endpoint.includes("/commits?")) {
    assert.ok(options.includes("--paginate"));
    assert.match(endpoint, /sha=abc&per_page=100/);
    return '{"parents":2,"date":"2026-12-02T00:00:00Z"}\n{"parents":0,"date":"2026-12-01T00:00:00Z"}\n';
  }
  if (endpoint.includes("/commits/")) return "abc\n";
  return '"main"\n';
};

test("取得結果をまとめる", async () => {
  assert.deepEqual(await fetchProject("o/r", fakeGet), {
    commitsTotal: 2, commits: 1, firstCommit: "2026-12-01", lastCommit: "2026-12-02",
    languages: [{ name: "HTML", percent: 100 }],
  });
});

test("実行: 書き込み、--check、取得失敗", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "update-github-"));
  t.after(() => rm(root, { recursive: true }));
  const htmlFile = path.join(root, "index.html");
  const jsonFile = path.join(root, "data", "github.json");
  const original = '<span data-gh="furima.commits">0</span><time data-gh="updatedAt"></time>';
  await writeFile(htmlFile, original);
  const warnings = [];
  const log = { log() {}, warn: (m) => warnings.push(m) };
  const options = { root, get: fakeGet, log, now: new Date("2026-12-28T00:00:00Z") };

  assert.equal(await run({ ...options, check: true }), 1);
  assert.equal(await readFile(htmlFile, "utf8"), original);
  await assert.rejects(access(jsonFile));

  assert.equal(await run(options), 0);
  const written = [await readFile(htmlFile, "utf8"), await readFile(jsonFile, "utf8")];
  assert.equal(written[0],
    '<span data-gh="furima.commits">1</span><time data-gh="updatedAt" datetime="2026-12-28">2026年12月28日</time>');
  assert.match(warnings.at(-1), /目印がありません/);
  assert.doesNotMatch(written[1], /karinkamonohashi|https?:|@/);

  const later = { ...options, now: new Date("2027-01-05T00:00:00Z") };
  assert.equal(await run({ ...later, check: true }), 0, "日付だけの違いは差分にしない");

  const failing = async (endpoint, ...rest) => {
    if (endpoint.includes("todooo")) throw new UserError("失敗");
    return fakeGet(endpoint, ...rest);
  };
  await assert.rejects(run({ ...later, get: failing }), /todooo: 失敗/);
  assert.deepEqual([await readFile(htmlFile, "utf8"), await readFile(jsonFile, "utf8")], written);
  assert.deepEqual((await readdir(root)).sort(), ["data", "index.html"], "一時ファイルを残さない");
});

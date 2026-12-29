import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ROOT, UserError, build, format, formatPeriod, plain } from "./build.mjs";

const image = { src: "images/a.webp", width: 780, height: 1688, alt: "画面" };
const work = (over = {}) => ({
  order: 1, name: "作品", summary: "助けるアプリです。",
  screens: [image], detailScreens: [image],
  role: "企画", build: "AIと一緒", period: "2026年1月", tech: "HTML",
  sections: [{ title: "課題", items: [{ text: "本文" }] }], ...over,
});
const site = {
  name: "名前", affiliation: "所属", job: "職種", email: "【メール】", github: "https://example.com",
  headline: "見出し", intro: "はじめに", description: "説明", about: "自分",
  awards: { title: "実績", items: [] }, activities: [],
  skills: { title: "技術", groups: [], note: "注" },
};

/** 一時フォルダに content/ を作る。works は { slug: 上書き } */
async function setup(t, works, siteOver = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "build-"));
  t.after(() => rm(root, { recursive: true }));
  await Promise.all(["content/works", "images", "data"].map((dir) => mkdir(path.join(root, dir), { recursive: true })));
  await writeFile(path.join(root, "images/a.webp"), "");
  await writeFile(path.join(root, "content/site.json"), JSON.stringify({ ...site, ...siteOver }));
  let order = 0;
  for (const [slug, over] of Object.entries(works)) {
    order += 1;
    await writeFile(path.join(root, `content/works/${slug}.json`), JSON.stringify(work({ order, ...over })));
  }
  return {
    root,
    run: (check = false) => build({ root, check, log: { log() {} } }),
    read: (file) => readFile(path.join(root, file), "utf8"),
  };
}

test("記法: 折り返し、改行、強調だけをHTMLにし、ほかはエスケープする", () => {
  assert.equal(format("a|b\n**c**"), '<span class="n">a</span><span class="n">b</span><br><b>c</b>');
  assert.equal(format("a| b"), '<span class="n">a</span> <span class="n">b</span>');
  assert.equal(format('<img src=x>&"'), "&lt;img src=x&gt;&amp;&quot;");
  assert.equal(plain("a|**b**\n<c>"), "ab&lt;c&gt;");
});

test("技術: 値が空の行は出さない", async (t) => {
  const groups = [{ label: "書ける行", value: "" }, { label: "勉強中の行", value: "Python" }];
  const { run, read } = await setup(t, { a: {} }, { skills: { title: "技術", groups, note: "注" } });
  assert.equal(await run(), 0);
  const html = await read("index.html");
  assert.match(html, /<dt>勉強中の行<\/dt><dd>Python<\/dd>/);
  assert.doesNotMatch(html, /書ける行/);
});

test("期間の表記", () => {
  assert.equal(formatPeriod("2026-11-28", "2026-12-28"), "2026年11月28日〜12月28日");
  assert.equal(formatPeriod("2026-12-31", "2027-01-01"), "2026年12月31日〜2027年1月1日");
  assert.equal(formatPeriod("2026-05-01", "2026-05-01"), "2026年5月1日");
});

test("作る: 名前は全ページに入り、次の作品は一周し、2回目は変わらない", async (t) => {
  const { run, read } = await setup(t, { a: {}, b: {}, c: { name: "<c>" } }, { name: "山田" });
  assert.equal(await run(true), 1, "まだ作っていない");
  assert.equal(await run(), 0);
  assert.equal(await run(true), 0, "作ったあとは最新");
  for (const file of ["index.html", "works/a.html", "works/b.html", "works/c.html"]) {
    assert.match(await read(file), /<title>.*山田.*<\/title>/);
    assert.match(await read(file), /og:title" content=".*山田/);
  }
  assert.match(await read("works/a.html"), /href="b\.html">次の作品/);
  assert.match(await read("works/c.html"), /href="a\.html">次の作品/);
  assert.match(await read("works/c.html"), /<title>&lt;c&gt;｜/);
});

test("トップ: 全作品を選べて、選ぶ先が1つずつある。下書きは出ない", async (t) => {
  const { run, read } = await setup(t, { a: {}, b: {}, c: {}, d: { draft: true } });
  await run();
  const html = await read("index.html");
  assert.deepEqual([...html.matchAll(/<li><a href="#([abcd])"/g)].map((m) => m[1]), ["a", "b", "c"]);
  assert.deepEqual([...html.matchAll(/<section class="work" id="(\w)"/g)].map((m) => m[1]), ["a", "b", "c"]);
  assert.doesNotMatch(html, /pick many/);
  assert.match(await read("works/b.html"), /index\.html#b">作品一覧へ戻る/);

  const four = await setup(t, { a: {}, b: {}, c: {}, d: {} });
  await four.run();
  assert.match(await four.read("index.html"), /pick many/, "4件からは列を増やす");

  const one = await setup(t, { a: {} });
  await one.run();
  assert.doesNotMatch(await one.read("works/a.html"), /次の作品/, "1件だけなら次はない");
});

test("場面と絵: SVGは直接入れ、ほかの形式は画像で出し、なければ名前と画面を使う", async (t) => {
  const { root, run, read } = await setup(t, {
    a: { scene: { title: "疲れた日", art: "images/a.svg", night: true, provisional: true } },
    b: { scene: { title: "", art: "images/a.webp" } },
    c: { name: "名前だけ" },
  });
  await writeFile(path.join(root, "images/a.svg"), '<?xml version="1.0"?><!-- メモ --><svg viewBox="0 0 1 1"></svg>');
  await run();
  const html = await read("index.html");
  assert.match(html, /<span class="art"><svg aria-hidden="true" focusable="false" viewBox="0 0 1 1"><\/svg><\/span>疲れた日/);
  assert.match(html, /<span class="art"><img src="images\/a\.webp" alt=""><\/span>作品/);
  assert.match(html, /<span class="art"><img [^>]*width="780"[^>]*alt=""><\/span>名前だけ/);
  assert.match(html, /class="work night" id="a"/);
  assert.match(html, /絵は仮のもの/);
  assert.match(await read("works/a.html"), /class="top night"/);
});

test("なくてもよい項目: これから、補足、チーム、本文の切り抜き", async (t) => {
  const { run, read } = await setup(t, {
    a: { future: "通知を足します。", topText: "4人で作りました。", topNote: "絵は素材", team: "4人",
      sections: [{ title: "工夫", items: [{ text: "本文", image: { ...image, caption: "切り抜き" } }] }] },
    b: {},
  });
  await run();
  const html = await read("index.html");
  for (const text of ["これから", "4人で作りました。", "絵は素材"]) assert.equal(html.split(text).length, 2, text);
  assert.match(await read("works/a.html"), /チーム[\s\S]*これから[\s\S]*通知を足します。[\s\S]*class="cutout"[\s\S]*切り抜き/);
  assert.doesNotMatch(await read("works/b.html"), /cutout|これから|チーム/);
});

test("下書きと _ で始まるものは作らない", async (t) => {
  const { root, run } = await setup(t, { a: {}, b: { draft: true }, _template: {} });
  await run();
  assert.deepEqual(await readdir(path.join(root, "works")), ["a.html"]);
});

test("消えた作品のページは、自動生成の目印があるものだけ片づける", async (t) => {
  const { root, run } = await setup(t, { a: {}, b: {} });
  await run();
  await writeFile(path.join(root, "works/hand.html"), "手で書いたページ");
  await rm(path.join(root, "content/works/b.json"));
  assert.equal(await run(true), 1);
  await access(path.join(root, "works/b.html"));
  await run();
  assert.deepEqual((await readdir(path.join(root, "works"))).sort(), ["a.html", "hand.html"]);
});

test("GitHubの記録があれば時期とコミット数に使い、なくても作れる", async (t) => {
  const { root, run, read } = await setup(t, { a: { repo: "o/r" } });
  await run();
  assert.match(await read("works/a.html"), /2026年1月/);
  assert.doesNotMatch(await read("works/a.html"), /コミットの数/);
  await writeFile(path.join(root, "data/github.json"),
    JSON.stringify({ projects: { a: { commits: 42, firstCommit: "2026-11-01", lastCommit: "2026-12-01" } } }));
  await run();
  assert.match(await read("works/a.html"), /2026年11月1日〜12月1日[\s\S]*42回/);
});

test("間違いは、ファイル名と直し方を書いたエラーで止め、何も書かない", async (t) => {
  const cases = [
    [{ a: { summary: "" } }, /content\/works\/a\.json: 「summary」が/],
    [{ a: { build: "" } }, /「build」が/],
    [{ a: { screens: [] } }, /「screens」が 0 枚です/],
    [{ a: { scene: { title: "場面", art: "images/none.svg" } } }, /絵 images\/none\.svg が見つかりません/],
    [{ works: {} }, /「works」はトップのほかの場所/],
    [{ a: { screens: [{ ...image, src: "images/none.webp" }] } }, /画像 images\/none\.webp が見つかりません/],
    [{ a: { detailScreens: [{ ...image, alt: "" }] } }, /images\/a\.webp の「alt」がありません/],
    [{ a: { sections: [{ title: "工夫", items: [{ text: "本文", image: { ...image, src: "images/cut.webp" } }] }] } }, /画像 images\/cut\.webp が見つかりません/],
    [{ a: {}, b: { order: 1 } }, /「order」の 1 が content\/works\/a\.json と重なって/],
    [{ "A b": {} }, /ファイル名は、半角の小文字/],
    [{ a: { links: [{ label: "x", url: "javascript:alert(1)" }] } }, /https:\/\/ から/],
  ];
  for (const [works, message] of cases) {
    const { root, run } = await setup(t, works);
    await assert.rejects(run(), (error) => error instanceof UserError && message.test(error.message), String(message));
    await assert.rejects(access(path.join(root, "index.html")));
  }
});

test("slug の重複を見つける", async () => {
  const { validate } = await import("./build.mjs");
  const works = ["content/works/a.json", "content/works/A.json"].map((file, i) => ({ ...work({ order: i }), slug: file.slice(14, -5), file }));
  const errors = await validate({ site, works, root: ROOT });
  assert.ok(errors.some((e) => /重なっています.*ファイル名/.test(e)));
});

test("このリポジトリの内容に間違いがなく、HTMLが最新", async () => {
  assert.equal(await build({ check: true, log: { log() {} } }), 0);
});

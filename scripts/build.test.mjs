import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { INK, ROOT, UserError, build, contrast, format, formatPeriod, plain } from "./build.mjs";

const image = { src: "images/a.webp", width: 780, height: 1688, alt: "画面" };
const work = (over = {}) => ({
  order: 1, featured: true, name: "作品", summary: "助けるアプリ", reason: "困ったため作りました。", short: "短い説明",
  color: { light: "#f7d984", dark: "#45391a" },
  screens: { style: "phone", images: [image] }, detailScreens: [image],
  role: "全部", period: "2026年1月", tech: "HTML",
  sections: [{ title: "課題", items: [{ text: "本文" }] }], ...over,
});
const site = {
  name: "名前", affiliation: "所属", job: "職種", email: "【メール】", github: "https://example.com",
  headline: "見出し", proof: "実績", description: "説明", about: "自分",
  awards: { title: "実績", items: [] }, activities: [], making: { title: "作り方", steps: [], note: "注" },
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

test("コントラストの計算と、style.css の文字色との一致", async () => {
  assert.equal(contrast("#000000", "#ffffff"), 21);
  const css = await readFile(path.join(ROOT, "style.css"), "utf8");
  assert.deepEqual([...css.matchAll(/--ink: (#\w{6})/g)].map((m) => m[1]), [INK.light, INK.dark]);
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
  assert.match(await read("works/a.html"), /class="btn" href="b\.html"/);
  assert.match(await read("works/c.html"), /class="btn" href="a\.html"/);
  assert.match(await read("works/c.html"), /<title>&lt;c&gt;｜/);
});

test("冒頭の一覧には全作品が1回ずつ並び、大きな面は featured だけ", async (t) => {
  const { run, read } = await setup(t, { a: {}, b: { featured: false }, c: { featured: false }, d: { draft: true } });
  await run();
  const html = await read("index.html");
  assert.equal(html.match(/class="card"/g).length, 3);
  assert.equal(html.match(/<article /g).length, 1);
  assert.equal(html.match(/href="works\/b\.html"/g).length, 1);
  assert.match(html, /短い説明/);

  const one = await setup(t, { a: {} });
  await one.run();
  assert.doesNotMatch(await one.read("works/a.html"), /次の作品/, "1件だけなら次はない");
});

test("なくてもよい項目: 素材の出どころ、控えめなボタン、本文の切り抜き", async (t) => {
  const { run, read } = await setup(t, {
    a: { credit: "絵は素材", links: [{ label: "デモ", url: "https://example.com/", quiet: true }],
      sections: [{ title: "工夫", items: [{ text: "本文", image: { ...image, caption: "切り抜き" } }] }] },
    b: {},
  });
  await run();
  assert.equal((await read("index.html")).match(/絵は素材/g).length, 1);
  assert.match(await read("works/a.html"), /class="btn sub"[\s\S]*class="cutout"[\s\S]*切り抜き/);
  assert.doesNotMatch(await read("works/b.html"), /cutout/);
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
  assert.doesNotMatch(await read("works/a.html"), /コミット数/);
  await writeFile(path.join(root, "data/github.json"),
    JSON.stringify({ projects: { a: { commits: 42, firstCommit: "2026-11-01", lastCommit: "2026-12-01" } } }));
  await run();
  assert.match(await read("works/a.html"), /2026年11月1日〜12月1日[\s\S]*コミット数[\s\S]*<dd>42</);
});

test("間違いは、ファイル名と直し方を書いたエラーで止め、何も書かない", async (t) => {
  const cases = [
    [{ a: { summary: "" } }, /content\/works\/a\.json: 「summary」が/],
    [{ a: { screens: { style: "phone", images: [{ ...image, src: "images/none.webp" }] } } }, /画像 images\/none\.webp が見つかりません/],
    [{ a: { detailScreens: [{ ...image, alt: "" }] } }, /images\/a\.webp の「alt」がありません/],
    [{ a: { sections: [{ title: "工夫", items: [{ text: "本文", image: { ...image, src: "images/cut.webp" } }] }] } }, /画像 images\/cut\.webp が見つかりません/],
    [{ a: { color: { light: "#555555", dark: "#45391a" } } }, /「color\.light」.*4\.5:1 以上/],
    [{ a: { color: { light: "#f7d984", dark: "#999999" } } }, /「color\.dark」.*4\.5:1 以上/],
    [{ a: { color: { light: "yellow", dark: "#45391a" } } }, /6けたの色/],
    [{ a: { screens: { style: "big", images: [image] } } }, /「screens\.style」は次のどれか/],
    [{ a: { screens: { style: "phones", images: [image] } } }, /1 枚です/],
    [{ a: {}, b: { order: 1 } }, /「order」の 1 が content\/works\/a\.json と重なって/],
    [{ "A b": {} }, /ファイル名は、半角の小文字/],
    [{ a: {}, b: {}, c: {}, d: {} }, /3 件までです/],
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

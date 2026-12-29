#!/usr/bin/env node
// content/ の JSON から、index.html と works/<slug>.html を作る。
//
//   node scripts/build.mjs          作って書き込む
//   node scripts/build.mjs --check  書き込まず、今のHTMLが最新かだけ調べる(0: 最新 / 1: 古い / 2: エラー)
//
// 文章の中で使える記法は3つだけ:
//   |        折り返してよい場所(文節の区切り)
//   \n       必ず改行する場所
//   **文字** 強調

import { access, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// この目印があるHTMLだけを、作品が消えたときに片づける
const MARK = "<!-- 自動生成: scripts/build.mjs が content/ から作りました。直すときは content/ のほうを直してください。 -->";
const MAX_FEATURED = 3;

// 台の上に載る文字の色。style.css の --ink と同じ値にする(テストで確かめている)
export const INK = { light: "#1b2422", dark: "#f0f3f1" };
// blend の暗い台は、明るい台の65%の明るさ。style.css の .blend と同じ値にする
const BLEND_DIM = 0.65;

// 見せ方の種類と、必要な画像の枚数
const STYLES = {
  phone: { count: [1, 1], help: "縦長の画面を1枚" },
  phones: { count: [2, 2], help: "縦長の画面を2枚" },
  wide: { count: [1, 2], help: "横長の画面を1枚。2枚目を置くと、スマホではそちらを出す" },
  blend: { count: [3, 3], help: "台の色に溶け込む横長の画面を1枚と、スマホで出す縦長の画面を2枚" },
};

/** 利用者にそのまま見せてよいエラー */
export class UserError extends Error {}

// ---- 文字 ----

export function escapeHtml(value) {
  const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value).replace(/[&<>"']/g, (c) => map[c]);
}

// 文節の頭の空白は、まとまりの外に出さないと消えてしまう
const phrase = (part) => `${part.startsWith(" ") ? " " : ""}<span class="n">${part.trimStart()}</span>`;

/** 記法をHTMLにする */
export function format(text) {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .split("\n")
    .map((line) => (line.includes("|") ? line.split("|").map(phrase).join("") : line))
    .join("<br>");
}

/** 記法を取りのぞく(タイトルや alt に使う) */
export function plain(text) {
  return escapeHtml(text.replace(/\*\*(.+?)\*\*/g, "$1").replace(/[|\n]/g, ""));
}

// ---- 読み込みと確認 ----

async function readJson(root, file) {
  try {
    return JSON.parse(await readFile(path.join(root, file), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") throw new UserError(`${file} がありません。`);
    if (error instanceof SyntaxError) {
      throw new UserError(`${file}: JSONとして読めません。カンマや " の抜けを確かめてください(${error.message})。`);
    }
    throw error;
  }
}

/** content/works/ の作品を order 順に返す。_ で始まるファイルは読まない */
export async function loadWorks(root = ROOT) {
  const files = (await readdir(path.join(root, "content/works"))).filter((f) => f.endsWith(".json") && !f.startsWith("_"));
  const works = await Promise.all(files.map(async (f) => ({
    ...(await readJson(root, `content/works/${f}`)),
    slug: f.replace(/\.json$/, ""),
    file: `content/works/${f}`,
  })));
  return works.sort((a, b) => a.order - b.order);
}

/** 2色のコントラスト比(WCAG) */
export function contrast(a, b) {
  const luminance = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const darken = (hex) =>
  "#" + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * BLEND_DIM).toString(16).padStart(2, "0")).join("");

const isText = (value) => typeof value === "string" && value.trim() !== "";
const list = (value) => (Array.isArray(value) ? value : []);

/** 直すべき所を、日本語の文の配列で返す。空なら問題なし */
export async function validate({ site, works, root }) {
  const errors = [];
  const need = (file, object, keys) => {
    for (const key of keys) {
      if (!isText(object?.[key.split(/[. ]/).pop()])) errors.push(`${file}: 「${key}」がないか、空です。文字を入れてください。`);
    }
  };

  const siteFile = "content/site.json";
  need(siteFile, site, ["name", "affiliation", "job", "email", "github", "headline", "proof", "description", "about"]);
  need(siteFile, site.awards, ["awards.title"]);
  need(siteFile, site.making, ["making.title", "making.note"]);
  need(siteFile, site.skills, ["skills.title", "skills.note"]);
  for (const key of ["awards.items", "activities", "skills.groups", "making.steps"]) {
    const value = key.split(".").reduce((object, part) => object?.[part], site);
    if (!Array.isArray(value)) errors.push(`${siteFile}: 「${key}」がありません。[ ] で囲んだ一覧を入れてください。`);
  }
  for (const award of list(site.awards?.items)) {
    need(siteFile, award, ["result", "scale", "event", "role"]);
    if (award.work && !works.some((w) => w.slug === award.work)) {
      errors.push(`${siteFile}: 実績の work「${award.work}」に当たる content/works/${award.work}.json がありません。`);
    }
  }
  for (const row of [...list(site.activities), ...list(site.making?.steps)]) need(siteFile, row, ["label", "value"]);

  // 技術の value は空でもよい(その行は画面に出ない)
  for (const row of list(site.skills?.groups)) need(siteFile, row, ["label"]);

  const seenSlug = new Map();
  const seenOrder = new Map();
  for (const work of works) {
    const { file, slug } = work;
    need(file, work, ["name", "summary", "reason", "short", "role", "tech"]);

    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
      errors.push(`${file}: ファイル名は、半角の小文字・数字・ハイフンだけにしてください(ページのURLになります)。`);
    }
    const twin = seenSlug.get(slug.toLowerCase());
    if (twin) errors.push(`${file}: ${twin} と名前(slug)が重なっています。どちらかのファイル名を変えてください。`);
    seenSlug.set(slug.toLowerCase(), file);

    if (!Number.isFinite(work.order)) errors.push(`${file}: 「order」に、並び順の数字を入れてください。`);
    else if (seenOrder.has(work.order)) {
      errors.push(`${file}: 「order」の ${work.order} が ${seenOrder.get(work.order)} と重なっています。違う数字にしてください。`);
    } else seenOrder.set(work.order, file);

    if (!isText(work.period)) errors.push(`${file}: 「period」に時期を入れてください(例: 2026年11月)。`);

    // 台の色と文字
    const style = work.screens?.style;
    const colors = { light: work.color?.light, dark: work.color?.dark };
    for (const mode of style === "blend" ? ["light"] : ["light", "dark"]) {
      if (!/^#[0-9a-f]{6}$/i.test(colors[mode] ?? "")) {
        errors.push(`${file}: 「color.${mode}」を #f7d984 のような6けたの色で書いてください。`);
        colors[mode] = null;
      }
    }
    if (style === "blend") colors.dark = colors.light && darken(colors.light);
    for (const [mode, name, advice] of [["light", "ライト", "明るく"], ["dark", "ダーク", "暗く"]]) {
      const ratio = colors[mode] && contrast(colors[mode], INK[mode]);
      if (ratio && ratio < 4.5) {
        const key = style === "blend" ? "color.light" : `color.${mode}`;
        const hint = style === "blend" && mode === "dark" ? "暗く(blend のダークは color.light の65%の明るさ)" : advice;
        errors.push(`${file}: 「${key}」と文字のコントラストが、${name}で ${ratio.toFixed(1)}:1 です。4.5:1 以上になるよう、もっと${hint}してください。`);
      }
    }

    // 画像
    if (!Object.hasOwn(STYLES, style ?? "")) {
      const choices = Object.entries(STYLES).map(([key, { help }]) => `${key}(${help})`).join("、");
      errors.push(`${file}: 「screens.style」は次のどれかにしてください: ${choices}`);
    } else {
      const [min, max] = STYLES[style].count;
      const count = list(work.screens.images).length;
      if (count < min || count > max) {
        errors.push(`${file}: 「screens.images」が ${count} 枚です。${style} は ${STYLES[style].help}にしてください。`);
      }
    }
    const cutouts = list(work.sections).flatMap((s) => list(s.items)).map((item) => item.image).filter(Boolean);
    if (!list(work.detailScreens).length) errors.push(`${file}: 「detailScreens」に、画像を1枚以上入れてください。`);
    for (const image of [...list(work.screens?.images), ...list(work.detailScreens), ...cutouts]) {
      if (!isText(image.src)) {
        errors.push(`${file}: 画像の「src」がありません(例: images/sample.webp)。`);
        continue;
      }
      if (!isText(image.alt)) errors.push(`${file}: ${image.src} の「alt」がありません。何が写っているかを書いてください。`);
      if (!(image.width > 0 && image.height > 0)) errors.push(`${file}: ${image.src} の「width」と「height」に、画像の大きさを入れてください。`);
      const exists = await access(path.join(root, image.src)).then(() => true, () => false);
      if (!exists) errors.push(`${file}: 画像 ${image.src} が見つかりません。ファイルを置くか、「src」を直してください。`);
    }

    // 本文とリンク
    if (!list(work.sections).length) errors.push(`${file}: 「sections」に、課題などの本文を1つ以上入れてください。`);
    for (const section of list(work.sections)) {
      need(file, section, ["sections の title"]);
      if (!list(section.items).length) errors.push(`${file}: 「${section.title}」の「items」が空です。`);
      for (const item of list(section.items)) need(file, item, [`「${section.title}」の text`]);
    }
    if (work.more) need(file, work.more, ["more.title", "more.text"]);
    for (const link of list(work.links)) {
      need(file, link, ["links の label"]);
      if (!/^https?:\/\//.test(link.url ?? "")) errors.push(`${file}: リンク「${link.label}」の「url」を https:// から書いてください。`);
    }
  }

  const featured = works.filter((w) => w.featured && !w.draft);
  if (featured.length > MAX_FEATURED) {
    errors.push(`トップに大きく出せるのは ${MAX_FEATURED} 件までです。今は ${featured.map((w) => w.file).join("、")} です。どれかの「featured」を false にしてください。`);
  }
  return errors;
}

// ---- GitHubの記録 ----

const formatDate = (date) => {
  const [y, m, d] = date.split("-").map(Number);
  return `${y}年${m}月${d}日`;
};

/** 同じ年なら終わりの年を省く。同じ日なら1つだけ書く */
export function formatPeriod(first, last) {
  if (first === last) return formatDate(first);
  const end = formatDate(last);
  return `${formatDate(first)}〜${first.slice(0, 4) === last.slice(0, 4) ? end.slice(5) : end}`;
}

// ---- 部品 ----

const ARROW = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 8h11M8.5 3.5 13 8l-4.5 4.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>';

const stageStyle = ({ color }) => `style="--light: ${color.light}; --dark: ${color.dark ?? color.light}"`;
const stageClass = ({ screens }) => `stage${screens.style === "blend" ? " blend" : ""}`;

const img = ({ src, width, height, alt }, base = "", lazy = false) =>
  `<img src="${base}${escapeHtml(src)}" width="${Number(width)}" height="${Number(height)}"${lazy ? ' loading="lazy"' : ""} alt="${plain(alt)}">`;

const shot = (image, base, lazy) => `<div class="shot">${img(image, base, lazy)}</div>`;

function page({ site, title, description, base, body }) {
  const home = base ? "../index.html" : "";
  const meta = { title: escapeHtml(title), description: escapeHtml(description) };
  return `<!doctype html>
${MARK}
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${meta.title}</title>
  <meta name="description" content="${meta.description}">
  <meta property="og:title" content="${meta.title}">
  <meta property="og:description" content="${meta.description}">
  <link rel="icon" href="${base}favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="${base}style.css">
</head>
<body>
  <a class="skip" href="#main">本文へ移動</a>
  <header class="head">
    <div class="wrap">
      <a class="me" href="${base}index.html">${plain(site.name)}</a>
      <nav aria-label="メニュー">
        <ul>
          <li><a href="${home}#works">作品</a></li>
          <li><a href="${home}#awards">実績</a></li>
          <li><a href="${home}#about">自分について</a></li>
          <li><a href="${home}#contact">連絡先</a></li>
        </ul>
      </nav>
    </div>
  </header>

  <main id="main" tabindex="-1">
${body}
  </main>
</body>
</html>
`;
}

// ---- トップ ----

/** 台に置く画面。見せ方は style.css の .k-<種類> が決める */
function screens({ style, images }, lazy) {
  if (style === "phone") return `<div class="pic">${shot(images[0], "", lazy)}</div>`;
  if (style === "phones") return `<div class="pic pair">${images.map((i) => shot(i, "", lazy)).join("")}</div>`;
  const [wide, ...mobile] = images;
  if (style === "blend") {
    return `<div class="pic sea">${img(wide, "", lazy)}</div>
          <div class="pic pair">${mobile.map((i) => shot(i, "", lazy)).join("")}</div>`;
  }
  if (!mobile.length) return `<div class="pic">${shot(wide, "", lazy)}</div>`;
  return `<div class="pic pc">${shot(wide, "", lazy)}</div>
          <div class="pic sp">${shot(mobile[0], "", lazy)}</div>`;
}

function story(work) {
  return `
      <article class="${stageClass(work)} story k-${work.screens.style}" ${stageStyle(work)}>
        <div class="wrap">
          <div class="ask">
            <h3 class="title">${format(work.name)}</h3>
            <p class="voice">${format(work.summary)}</p>
          </div>
          ${screens(work.screens, true)}
          <div class="answer">
            <p>${format(work.reason)}</p>${work.tag ? `
            <p class="tag">${format(work.tag)}</p>` : ""}
            <a class="btn" href="works/${work.slug}.html"><span class="vh">${plain(work.name)}を</span>詳しく見る${ARROW}</a>${work.credit ? `
            <p class="small">${format(work.credit)}</p>` : ""}
          </div>
        </div>
      </article>`;
}

/** 冒頭の一覧の1件。画像は飾りなので alt は空 */
const card = (work) => `
          <li class="card">
            <div class="${stageClass(work)} thumb" ${stageStyle(work)}>${img({ ...work.screens.images[0], alt: "" })}</div>
            <div>
              <p class="name"><a href="works/${work.slug}.html">${format(work.name)}</a></p>
              <p class="small">${format(work.short)}</p>
            </div>
          </li>`;

function renderIndex(site, works) {
  const big = works.filter((w) => w.featured);
  const award = (item) => {
    const work = works.find((w) => w.slug === item.work);
    return `
          <div><dt>${format(item.result)}</dt><dd>${format(item.event)}<span class="n">（${format(item.scale)}）</span><br>${format(item.role)}${work ? `<br><a class="link" href="works/${work.slug}.html">${plain(work.name)} の詳細を見る</a>` : ""}</dd></div>`;
  };
  const row = ({ label, value }) => `
          <div><dt>${format(label)}</dt><dd>${format(value)}</dd></div>`;
  const email = site.email.includes("@")
    ? `<a href="mailto:${escapeHtml(site.email)}">${escapeHtml(site.email)}</a>`
    : escapeHtml(site.email);

  const body = `    <div class="wrap hero">
      <h1 class="display">${format(site.headline)}</h1>
      <p class="title">${format(site.name)}</p>
      <p>${format(site.affiliation)}<br>志望 ${format(site.job)}</p>
      <p><a class="link" href="#awards"><span>${format(site.proof)}</span></a></p>
    </div>

    <section id="works" aria-labelledby="works-h">
      <div class="wrap list">
        <h2 class="title" id="works-h">作品</h2>
        <ul class="cards${works.length > 3 ? " many" : ""}">${works.map(card).join("")}
        </ul>
      </div>
${big.map(story).join("\n")}
    </section>

    <section class="wrap sec rows" id="awards" aria-labelledby="awards-h">
      <h2 class="voice" id="awards-h">${format(site.awards.title)}</h2>
      <dl class="steps">${site.awards.items.map(award).join("")}${site.activities.map(row).join("")}
      </dl>
    </section>

    <section class="wrap sec rows" id="skills" aria-labelledby="skills-h">
      <h2 class="voice" id="skills-h">${format(site.skills.title)}</h2>
      <div>
        <dl class="steps">${site.skills.groups.filter(({ value }) => isText(value)).map(row).join("")}
        </dl>
        <p class="small">${format(site.skills.note)}</p>
      </div>
    </section>

    <section class="wrap sec about" id="about" aria-labelledby="about-h">
      <div>
        <h2 class="voice" id="about-h">自分について</h2>
        <p class="lead">${format(site.about)}</p>
      </div>
      <div>
        <h3 class="title">${format(site.making.title)}</h3>
        <dl class="steps">${site.making.steps.map(row).join("")}
        </dl>
        <p class="small">${format(site.making.note)}</p>
      </div>
    </section>

    <section class="contact" id="contact" aria-labelledby="contact-h">
      <div class="wrap">
        <h2 class="title" id="contact-h">連絡先</h2>
        <p class="voice">${email}</p>
        <a class="btn" href="${escapeHtml(site.github)}">GitHubを見る${ARROW}</a>
      </div>
    </section>`;
  return page({ site, title: `${site.name}｜ポートフォリオ`, description: `${site.affiliation}、${site.name}のポートフォリオ。${site.description}`, base: "", body });
}

// ---- 作品のページ ----

function renderWork(site, work, next, record) {
  const name = plain(work.name);
  const isWide = (image) => image.width > image.height;
  // 横長1枚と縦長1枚なら、同じ高さで横に並べる
  const duo = work.detailScreens.length === 2 && isWide(work.detailScreens[0]) && !isWide(work.detailScreens[1]);
  const figure = (image) => `
          <figure${isWide(image) ? ' class="wide"' : ""}>${shot(image, "../")}${image.caption ? `<figcaption>${format(image.caption)}</figcaption>` : ""}</figure>`;

  const facts = [
    ["担当", work.role],
    ["チーム", work.team],
    ["時期", record ? formatPeriod(record.firstCommit, record.lastCommit) : work.period],
    ["技術", work.tech],
  ].filter(([, value]) => value);
  const fact = ([label, value]) => `
        <div><dt>${label}</dt><dd>${format(value)}</dd></div>`;

  const section = ({ title, items }, i) => `
      <section>
        <h2 class="title">${format(title)}</h2>
        <div>${items.map(({ heading, text, image }) => `${heading ? `
          <h3>${format(heading)}</h3>` : ""}
          <p>${format(text)}</p>${image ? `
          <figure class="cutout">${shot(image, "../", true)}${image.caption ? `<figcaption>${format(image.caption)}</figcaption>` : ""}</figure>` : ""}`).join("")}${i === 0 && work.origin ? `
          <p>${format(work.origin)}</p>` : ""}
        </div>
      </section>`;

  const links = list(work.links);
  const body = `    <div class="${stageClass(work)}" ${stageStyle(work)}>
      <div class="wrap top">
        <a class="back" href="../index.html#works">作品一覧へ戻る</a>
        <h1 class="display">${format(work.name)}</h1>
        <p class="title">${format(work.summary)}</p>
        <div class="strip${duo ? " duo" : ""}">${work.detailScreens.map(figure).join("")}
        </div>
      </div>
    </div>

    <div class="wrap">
      <dl class="facts">${facts.map(fact).join("")}${record ? `
        <div class="few"><dt>コミット数（変更を記録した回数）</dt><dd>${Number(record.commits)}</dd></div>` : ""}
      </dl>${links.length || work.note ? `
      <div class="try">${links.map(({ label, url, quiet }, i) => `
        <a class="btn${i || quiet ? " sub" : ""}" href="${escapeHtml(url)}">${format(label)}${ARROW}</a>`).join("")}${work.note ? `
        <p class="small">${format(work.note)}</p>` : ""}
      </div>` : ""}
    </div>

    <div class="wrap read">${work.origin ? "" : `
      <!-- 記入欄【きっかけ】: 作ろうと思った自分の体験を、${work.file} の "origin" に1〜2文で書くと、最初の文のあとに出ます -->`}${work.sections.map(section).join("")}${work.more ? `
      <details>
        <summary>もっと詳しく：${format(work.more.title)}</summary>
        <p>${format(work.more.text)}</p>
      </details>` : ""}
    </div>
${next ? `
    <aside class="${stageClass(next)} next" ${stageStyle(next)} aria-label="次の作品">
      <div class="wrap">
        <p>次の作品</p>
        <p class="voice">${format(next.summary)}</p>
        <a class="btn" href="${next.slug}.html">${plain(next.name)} を見る${ARROW}</a>
      </div>
    </aside>` : ""}
    <div class="wrap home"><a class="back" href="../index.html">トップへ戻る</a></div>`;
  return page({ site, title: `${work.name.replaceAll("|", "")}｜${site.name}`, description: `${work.name}。${work.summary}`.replace(/[|\n]/g, ""), base: "../", body });
}

// ---- 実行 ----

const readOptional = (file) => readFile(file, "utf8").catch((error) => {
  if (error.code === "ENOENT") return null;
  throw error;
});

/** 戻り値は終了コード */
export async function build({ root = ROOT, check = false, log = console } = {}) {
  const site = await readJson(root, "content/site.json");
  const all = await loadWorks(root);
  const errors = await validate({ site, works: all, root });
  if (errors.length) throw new UserError(`直す所が ${errors.length} 件あります。\n- ${errors.join("\n- ")}`);

  // 記録がなくても作れる。そのときは、時期は JSON の period を使い、コミット数は出さない
  const saved = await readOptional(path.join(root, "data/github.json"));
  const records = saved ? (await readJson(root, "data/github.json")).projects ?? {} : {};

  const works = all.filter((w) => !w.draft);
  const pages = new Map([["index.html", renderIndex(site, works)]]);
  works.forEach((work, i) => {
    const next = works.length > 1 ? works[(i + 1) % works.length] : null;
    pages.set(`works/${work.slug}.html`, renderWork(site, work, next, work.repo ? records[work.slug] : null));
  });

  const changed = [];
  for (const [file, html] of pages) {
    if (await readOptional(path.join(root, file)) !== html) changed.push(file);
  }
  const removed = [];
  for (const name of await readdir(path.join(root, "works")).catch(() => [])) {
    const file = `works/${name}`;
    if (!name.endsWith(".html") || pages.has(file)) continue;
    if ((await readFile(path.join(root, file), "utf8")).includes(MARK)) removed.push(file);
  }

  const summary = [...changed, ...removed.map((file) => `${file}(消す)`)].join(", ");
  if (check) {
    log.log(summary ? `最新ではありません: ${summary}\nnode scripts/build.mjs を実行してください。` : "最新です");
    return summary ? 1 : 0;
  }
  await mkdir(path.join(root, "works"), { recursive: true });
  for (const file of changed) await writeFile(path.join(root, file), pages.get(file));
  for (const file of removed) await rm(path.join(root, file));
  log.log(summary ? `書き込みました: ${summary}` : "変更はありません");
  return 0;
}

/** コマンドとして動かす。使える指定は --check だけ */
export async function runCommand(command) {
  const args = process.argv.slice(2);
  try {
    const unknown = args.filter((arg) => arg !== "--check");
    if (unknown.length) throw new UserError(`使えない指定です: ${unknown.join(" ")}(使えるのは --check だけです)`);
    process.exitCode = await command({ check: args.includes("--check") });
  } catch (error) {
    console.error(`エラー: ${error instanceof UserError ? error.message : `処理できませんでした: ${error.message}`}`);
    process.exitCode = 2;
  }
}

export const isMain = async (url) => Boolean(process.argv[1]) && url === pathToFileURL(await realpath(process.argv[1])).href;

if (await isMain(import.meta.url)) await runCommand(build);

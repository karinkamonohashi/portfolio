#!/usr/bin/env node
// GitHubの実績(コミット数・期間・言語構成)を data/github.json と index.html に書き込む。
//
//   node scripts/update-github.mjs          取得して書き込む
//   node scripts/update-github.mjs --check  書き込まず差分だけ調べる(0: 差分なし / 1: 差分あり / 2: エラー)
//
// ブラウザから取得せず、公開前に手元で書き込む理由:
// 対象の2件は非公開で公開APIから読めず、読むためのトークンをサイトに置くと漏れるため。
// コミット文・作者・メール・リポジトリのURLは、出力はもちろん取得結果としても受け取らない(下の --jq)。

import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 軽音サークルサイトは記録を載せないので対象にしない
export const REPOS = {
  furima: "karinkamonohashi/wauwaukyoukasho",
  todooo: "karinkamonohashi/todooooooo",
};

// 目印の種類ごとに、使えるタグを1つに決めておく
const MARKERS = new Map([
  ...Object.keys(REPOS).flatMap((key) => [
    [`${key}.commits`, "span"],
    [`${key}.period`, "span"],
    [`${key}.languages`, "ul"],
  ]),
  ["updatedAt", "time"],
]);

/** 利用者にそのまま見せてよいエラー */
export class UserError extends Error {}

// ---- 集計と表示 ----

/** 日時を日本時間の YYYY-MM-DD にする */
export function toJstDate(value) {
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) throw new UserError("日付の形式が正しくありません。");
  return new Date(time + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function formatDate(date) {
  const [y, m, d] = date.split("-").map(Number);
  return `${y}年${m}月${d}日`;
}

/** 同じ年なら終わりの年を省く。同じ日なら1つだけ書く */
export function formatPeriod(first, last) {
  if (first === last) return formatDate(first);
  const end = formatDate(last);
  return `${formatDate(first)}〜${first.slice(0, 4) === last.slice(0, 4) ? end.slice(5) : end}`;
}

/** バイト数を割合(%)にする。1%未満は「その他」にまとめて最後に置く */
export function summarizeLanguages(bytes) {
  const entries = Object.entries(bytes).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  const isMinor = ([, n]) => n / total < 0.01;
  const other = entries.filter(isMinor).reduce((sum, [, n]) => sum + n, 0);
  const rows = entries.filter((entry) => !isMinor(entry));
  if (other > 0) rows.push(["その他", other]);
  return rows.map(([name, n]) => ({ name, percent: Math.round((n / total) * 1000) / 10 }));
}

/** commits: [{ parents: 親の数, date: ISO日時 }] */
export function summarizeCommits(commits) {
  if (commits.length === 0) throw new UserError("コミットが1件もありません。");
  const dates = commits.map((c) => toJstDate(c.date)).sort();
  return {
    commitsTotal: commits.length,
    commits: commits.filter((c) => c.parents < 2).length,
    firstCommit: dates[0],
    lastCommit: dates.at(-1),
  };
}

export function escapeHtml(value) {
  const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value).replace(/[&<>"']/g, (c) => map[c]);
}

// ---- HTMLの書き換え ----

function languageItems(languages) {
  return languages.map(({ name, percent }) => {
    const share = percent === 0 ? "0.1%未満" : `${percent.toFixed(1)}%`;
    // 棒は飾りなので読み上げから外す。長さは style.css の .lang-bar が --value から決める
    return `<li><span>${escapeHtml(name)}</span><span class="lang-value">${escapeHtml(share)}</span>` +
      `<span class="lang-bar" style="--value: ${Number(percent)}" aria-hidden="true"></span></li>`;
  });
}

/** 目印の中身だけを差し替える。戻り値の missing は見つからなかった目印 */
export function updateHtml(html, data) {
  // コメントとscript/styleは読み飛ばす(説明用に書かれた目印を書き換えないため)
  const token =
    /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>|<([a-z][a-z0-9]*)\b((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi;
  const eol = html.includes("\r\n") ? "\r\n" : "\n";
  const found = new Set();
  const unknown = new Set();
  let out = "";
  let copied = 0;
  let match;

  while ((match = token.exec(html))) {
    const [open, , tagName, attrs] = match;
    if (!tagName) continue;
    const attr = /(?:^|\s)data-gh\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    if (!attr) continue;

    const id = attr[1] ?? attr[2];
    const tag = tagName.toLowerCase();
    if (MARKERS.get(id) !== tag) {
      unknown.add(`<${tag} data-gh="${id}">`);
      continue;
    }

    const start = match.index + open.length;
    const close = new RegExp(`</${tag}\\s*>`, "gi");
    close.lastIndex = start;
    const end = close.exec(html)?.index;
    if (end === undefined) throw new UserError(`index.html の目印 ${id} に閉じタグがありません。`);
    if (new RegExp(`<${tag}\\b`, "i").test(html.slice(start, end))) {
      throw new UserError(`index.html の目印 ${id} の中に、同じ <${tag}> を入れないでください。`);
    }

    let newOpen = open;
    let inner;
    if (id === "updatedAt") {
      const datetime = `datetime="${escapeHtml(data.updatedAt)}"`;
      const existing = /(\s)datetime\s*=\s*(?:"[^"]*"|'[^']*')/i;
      newOpen = existing.test(open)
        ? open.replace(existing, (_, space) => space + datetime)
        : `${open.slice(0, -1)} ${datetime}>`;
      inner = escapeHtml(formatDate(data.updatedAt));
    } else {
      const [key, field] = id.split(".");
      const project = data.projects[key];
      if (field === "commits") {
        inner = escapeHtml(project.commits);
      } else if (field === "period") {
        inner = escapeHtml(formatPeriod(project.firstCommit, project.lastCommit));
      } else {
        // ulが行頭にあれば、その字下げに合わせて1項目1行にする
        const indent = html.slice(html.lastIndexOf("\n", match.index) + 1, match.index);
        const items = languageItems(project.languages);
        inner = /^[ \t]*$/.test(indent)
          ? items.map((li) => `${eol}${indent}  ${li}`).join("") + eol + indent
          : items.join("");
      }
    }

    out += html.slice(copied, match.index) + newOpen + inner;
    copied = end;
    token.lastIndex = end;
    found.add(id);
  }

  return {
    html: out + html.slice(copied),
    missing: [...MARKERS.keys()].filter((id) => !found.has(id)),
    unknown: [...unknown],
  };
}

// ---- GitHubからの取得(GETのみ) ----

async function ghGet(endpoint, ...options) {
  try {
    const { stdout } = await promisify(execFile)(
      "gh",
      ["api", "--hostname", "github.com", "--method", "GET", endpoint, ...options],
      { maxBuffer: 64 * 1024 * 1024, timeout: 120_000, env: { ...process.env, GH_DEBUG: "", NO_COLOR: "1" } },
    );
    return stdout;
  } catch (error) {
    // ghの生のエラーにはURLなどが含まれるため、そのまま出さない
    const detail = String(error.stderr ?? "");
    if (error.code === "ENOENT") throw new UserError("gh コマンドがありません。GitHub CLI を入れてください。");
    if (error.killed) throw new UserError("GitHub の応答が2分以内に終わりませんでした。");
    if (/HTTP 401|gh auth login/.test(detail)) {
      throw new UserError("GitHub にログインできていません。gh auth login を実行してください。");
    }
    if (/HTTP 404/.test(detail)) {
      throw new UserError("リポジトリが見つかりません。名前と、gh のアカウントに見る権限があるかを確認してください。");
    }
    if (/HTTP (403|429)/.test(detail)) {
      throw new UserError("GitHub に断られました(回数制限か権限不足)。時間をおいて試してください。");
    }
    const status = /HTTP \d{3}/.exec(detail)?.[0];
    throw new UserError(`GitHub から取得できませんでした(${status ?? "通信状態を確認してください"})。`);
  }
}

export async function fetchProject(repo, get = ghGet) {
  const branch = JSON.parse(await get(`repos/${repo}`, "--jq", ".default_branch | @json"));
  // 取得中にpushされてもページがずれないよう、先頭のコミットを固定する
  const head = (await get(`repos/${repo}/commits/${encodeURIComponent(branch)}`, "--jq", ".sha")).trim();
  const lines = await get(
    `repos/${repo}/commits?sha=${head}&per_page=100`,
    "--paginate",
    "--jq",
    ".[] | {parents: (.parents | length), date: .commit.author.date} | @json",
  );
  const commits = lines.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const languages = summarizeLanguages(JSON.parse(await get(`repos/${repo}/languages`)));
  return { ...summarizeCommits(commits), languages };
}

async function fetchProjects(get) {
  const entries = await Promise.all(
    Object.entries(REPOS).map(async ([key, repo]) => {
      try {
        return [key, await fetchProject(repo, get)];
      } catch (error) {
        const reason = error instanceof UserError ? error.message : "GitHub の応答を読み取れませんでした。";
        throw new UserError(`${key}: ${reason}`);
      }
    }),
  );
  return Object.fromEntries(entries);
}

// ---- ファイルの読み書き ----

async function readOptional(file) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function readHtml(file) {
  const buffer = await readFile(file);
  const text = buffer.toString("utf8");
  if (!Buffer.from(text).equals(buffer)) throw new UserError("index.html が UTF-8 ではないため、書き換えません。");
  return text;
}

/** すべて一時ファイルに書けてから置き換える。途中で失敗しても元のファイルは残る */
async function writeAll(files) {
  const staged = files.map(([file, text]) => ({ file, text, temp: `${file}.${process.pid}.tmp` }));
  try {
    for (const { file, text, temp } of staged) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(temp, text);
      const mode = await stat(file).then((s) => s.mode, () => null);
      if (mode !== null) await chmod(temp, mode);
    }
    for (const { file, temp } of staged) await rename(temp, file);
  } finally {
    await Promise.all(staged.map(({ temp }) => rm(temp, { force: true })));
  }
}

function savedDate(json) {
  try {
    const date = JSON.parse(json).updatedAt;
    return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
  } catch {
    return null;
  }
}

/** 戻り値は終了コード */
export async function run({ check = false, root = ROOT, get = ghGet, now = new Date(), log = console } = {}) {
  const jsonFile = path.join(root, "data", "github.json");
  const htmlFile = path.join(root, "index.html");

  const projects = await fetchProjects(get);
  // 取得には時間がかかるので、ファイルは取得が終わってから読む
  const oldJson = await readOptional(jsonFile);
  const oldHtml = await readHtml(htmlFile);

  // --check では、日付が変わっただけで差分ありにしない
  const updatedAt = (check && savedDate(oldJson)) || toJstDate(now);
  const data = { updatedAt, projects };
  const newJson = `${JSON.stringify(data, null, 2)}\n`;
  const { html: newHtml, missing, unknown } = updateHtml(oldHtml, data);

  if (missing.length) log.warn(`警告: index.html に目印がありません: ${missing.join(", ")}`);
  if (unknown.length) log.warn(`警告: 対応していない目印は書き換えません: ${unknown.join(", ")}`);

  const changed = [];
  if (newJson !== oldJson) changed.push([jsonFile, newJson]);
  if (newHtml !== oldHtml) changed.push([htmlFile, newHtml]);
  const names = changed.map(([file]) => path.relative(root, file)).join(", ");

  if (check) {
    log.log(changed.length ? `差分あり: ${names}` : "差分なし");
    return changed.length ? 1 : 0;
  }
  await writeAll(changed);
  log.log(changed.length ? `更新しました: ${names}` : "変更はありません");
  return 0;
}

async function main(args) {
  try {
    const unknown = args.filter((arg) => arg !== "--check");
    if (unknown.length) throw new UserError(`使えない指定です: ${unknown.join(" ")}(使えるのは --check だけです)`);
    return await run({ check: args.includes("--check") });
  } catch (error) {
    const reason = error instanceof UserError ? error.message : `ファイルを処理できませんでした: ${error.message}`;
    console.error(`エラー: ${reason}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}

#!/usr/bin/env node
// GitHubの記録(コミット数・期間)を調べて data/github.json に書き込む。HTMLは変えない。
// 対象は、content/works/*.json に "repo": "持ち主/リポジトリ名" がある作品。
//
//   node scripts/update-github.mjs          調べて書き込む(このあと node scripts/build.mjs でページに反映する)
//   node scripts/update-github.mjs --check  書き込まず差分だけ調べる(0: 差分なし / 1: 差分あり / 2: エラー)
//
// ブラウザから取得せず、公開前に手元で書き込む理由:
// 非公開のリポジトリは公開APIから読めず、読むためのトークンをサイトに置くと漏れるため。
// コミット文・作者・メール・リポジトリのURLは、出力はもちろん取得結果としても受け取らない(下の --jq)。

import { execFile } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { ROOT, UserError, isMain, loadWorks, runCommand } from "./build.mjs";

// ---- 集計 ----

/** 日時を日本時間の YYYY-MM-DD にする */
export function toJstDate(value) {
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) throw new UserError("日付の形式が正しくありません。");
  return new Date(time + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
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
  return summarizeCommits(commits);
}

async function fetchProjects(targets, get) {
  const entries = await Promise.all(
    targets.map(async ({ slug, repo }) => {
      try {
        return [slug, await fetchProject(repo, get)];
      } catch (error) {
        const reason = error instanceof UserError ? error.message : "GitHub の応答を読み取れませんでした。";
        throw new UserError(`${slug}: ${reason}`);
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
  const file = path.join(root, "data", "github.json");
  const targets = (await loadWorks(root)).filter((work) => work.repo);
  const projects = await fetchProjects(targets, get);
  const oldJson = await readOptional(file);

  // --check では、日付が変わっただけで差分ありにしない
  const updatedAt = (check && savedDate(oldJson)) || toJstDate(now);
  const newJson = `${JSON.stringify({ updatedAt, projects }, null, 2)}\n`;
  const changed = newJson !== oldJson;

  if (check) {
    log.log(changed ? "差分あり: data/github.json" : "差分なし");
    return changed ? 1 : 0;
  }
  if (changed) {
    // 途中で失敗しても元のファイルが残るよう、書き終えてから置き換える
    const temp = `${file}.${process.pid}.tmp`;
    await mkdir(path.dirname(file), { recursive: true });
    try {
      await writeFile(temp, newJson);
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
  }
  log.log(changed ? "更新しました: data/github.json\n次に node scripts/build.mjs を実行すると、ページに反映されます。" : "変更はありません");
  return 0;
}

if (await isMain(import.meta.url)) await runCommand(run);

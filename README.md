# portfolio

エンジニア職の就職活動で見せる、ポートフォリオサイトです。
冒頭の一覧で全作品を、その下で主な作品と実績を見せ、読みたい人だけが作品ごとのページへ進みます。

## 見る

`index.html` をブラウザで開くと、そのまま表示されます。

## 作品を足す

1. `content/works/_template.json` をコピーして、`content/works/作品名.json` という名前にする（半角の小文字。ページのURLになる）。
2. 画面の画像（WebP）を `images/` に入れる。
3. コピーしたファイルの文字を書きかえる。`draft` は `false` にする。`order` はほかの作品と違う数字にする。
4. `node scripts/build.mjs` を実行する。足りない所があると、直す場所が日本語で出る。
5. `index.html` を開いて確かめ、`content/`、`images/`、できたHTMLをまとめてコミットする。

消すときは、作品のJSONを消して 4 をもう一度実行します。ページも片づきます。
HTMLは自動で作られるので、直接は直しません。

### 作品のJSONの項目

| 項目 | 意味 |
|---|---|
| `order` | 並び順。「次の作品」もこの順に一周する |
| `featured` | `true` ならトップの大きな面にも出す（3件まで）。`false` でも、冒頭の一覧には並ぶ |
| `draft` | `true` なら下書き。サイトに出ない |
| `trouble` | 使う人の困りごとの一言。トップの大きな文になる |
| `short` | 冒頭の一覧に出す、15字前後の説明 |
| `summary`、`tag` | 1文の説明と、短い印（印はなくてもよい） |
| `credit` | 絵などの素材の出どころ。トップの大きな面に小さく出る（なくてもよい） |
| `color` | 台の色。`light` と `dark`（`blend` は `light` だけ） |
| `screens` | トップの画面。`style` は `phone`（縦長1枚）、`phones`（縦長2枚）、`wide`（横長1枚。2枚目はスマホ用）、`blend`（台の色に溶け込む横長1枚と、スマホ用の縦長2枚） |
| `detailScreens` | 作品のページに出す画面と説明 |
| `role`、`team`、`period`、`tech` | 担当、人数、時期、技術（`team` はなくてもよい） |
| `repo` | `持ち主/リポジトリ名`。書くと、時期とコミット数をGitHubの記録から入れる（なくてもよい） |
| `links`、`note` | デモやコードへのリンクと、その注意書き。リンクに `"quiet": true` を足すと、枠線だけの控えめなボタンになる |
| `origin` | 作ったきっかけ。空なら画面に出ない |
| `sections`、`more` | 本文と、折りたたみ（折りたたみはなくてもよい）。本文の `items` に `image` を足すと、文の下に画面の切り抜きが出る |

文章の中では、`|`（折り返してよい場所）、`\n`（改行）、`**文字**`（強調）が使えます。

## GitHubの記録を更新する

[GitHub CLI](https://cli.github.com/)（`gh auth login` でログイン済み）が必要です。しなくてもサイトは作れます。

```sh
node scripts/update-github.mjs   # data/github.json を新しくする
node scripts/build.mjs           # ページに反映する
```

## 確かめる

```sh
node scripts/build.mjs --check   # HTMLが最新か
node --test                      # スクリプトのテスト
```

## あとで書き換えるところ

`content/site.json` の3か所を直して `node scripts/build.mjs` を実行すると、全ページに入ります。

- `name`（【名前】）
- `job`（【志望職種】。例: Webエンジニア）
- `email`（【メールアドレス】。`@` があれば、押せるリンクになる）

本人の確認や追記を待っているところ:

- `content/works/` の各作品の `origin`（きっかけ。例: 学期の初めに教科書代が重なって困ったことが、きっかけです。）
- 各作品の `trouble`（課題の文から言い換えた一言）
- IntenTrip の検証で、ほかに見つけたことやプレゼンで工夫したこと

## 構成

- `content/` … 文章と設定（ここを直す）
- `scripts/` … HTMLを作るスクリプト、GitHubの記録を調べるスクリプト、そのテスト
- `style.css` … 見た目（全ページ共通）
- `images/` … 作品の画面（WebP）
- `data/github.json` … GitHubから調べた記録
- `index.html`、`works/` … 自動で作られるページ

## 公開するときにやること

1. 上の「あとで書き換えるところ」を終わらせる。
2. GitHubの記録を更新して、ページを作り直す。
3. 公開先のURLが決まったら、`scripts/build.mjs` の `<head>` に `canonical` と `og:image` を足す。どちらも `https://` から始まるURLで書く。`og:image` の画像（1200×630）はまだない。
4. 検索結果に出したくないときは、同じ場所に `<meta name="robots" content="noindex">` を足す。
5. iPhoneなどの実機で、表示とリンクを確かめる。

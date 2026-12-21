# codex-dsh-skill

[English](README.en.md)

CodexからDeepSeek Harness（DSH）へ作業を1件渡し、戻ってきた差分をレビューするスキルです。実行中にブランチが切り替わったり、変更がステージされたりすると、DSHが完了を報告しても実行結果は失敗になります。

個人が開発する非公式の実験的なツールです。OpenAI、DeepSeek、OpenCodeが提供・承認したものではありません。

## 含まれるもの

| 場所 | 内容 |
|---|---|
| [dsh-delegate/SKILL.md](dsh-delegate/SKILL.md) | 作業の委任とレビューの手順 |
| [run.mjs](dsh-delegate/scripts/run.mjs) | 経路の選択、DSHの起動、結果とGit状態の記録 |
| [設定資料](dsh-delegate/references/setup.md) | 認証とローカル設定 |
| [結果の仕様](dsh-delegate/references/result-contract.md) | 完了とエラーの判定方法 |
| [tests/runner.test.mjs](tests/runner.test.mjs) | 外部モデルへ接続しない実行プログラムのテスト |

## 導入

Node.js 22以上、Git、インストール済みのDSH、選ぶ経路の認証情報が必要です。DSH本体、契約、APIキーはこのリポジトリに含まれません。DSHの準備は [公式の起動手順](https://github.com/deepseek-ai/deepseek-harness#run) と [認証設定](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md) を参照してください。

Codexのスキルインストーラーに、次のように依頼します。

```text
$skill-installer nomuman/codex-dsh-skill の main ブランチから dsh-delegate ディレクトリをインストールして。
```

DSH実行ファイルと、既存のDSH状態ディレクトリの絶対パスをCodexへ伝えます。ローカルの設定を残す場合は、リポジトリ外の `~/.config/codex-dsh-skill/local-setup.md` を使えます。このファイルはCodex向けのメモで、実行プログラムが直接読む設定ファイルではありません。認証情報は書かないでください。

## 経路と料金条件

コードに定義されている経路は次の2つです。

| 経路 | 設定されているプロバイダーとモデル | 認証の参照名 |
|---|---|---|
| `opencode-free` | `opencode` / `deepseek-v4.1-flash-free` | `OPENCODE_API_KEY` |
| `opencode-go` | `opencode-go` / `deepseek-v4.1-flash` | `OPENCODE_GO_API_KEY` |

Go経路は契約が必要です。無料経路の提供期間、利用資格、モデルの提供状況は、このコードから保証できません。利用時点の提供元の条件を確認してください。

経路の指定を省くと `auto` になり、Go用の認証参照が設定されていればGo、それ以外は無料経路を選びます。認証参照の存在を調べる処理であり、残量や契約の有効性を確認するものではありません。認証エラーや利用上限エラーが起きても、別の経路へ自動で切り替えません。

## 送信前に確認する

`DSH_BIN` と `DSH_HOME` を[設定](dsh-delegate/references/setup.md)し、リポジトリの外に依頼文を用意します。`--check` は実行ファイル、Gitの状態、依頼文と出力先を手元で調べます。認証設定は読みません。DSHの起動や依頼の送信、ログの作成もしません。成功時の `"outcome":"checked"` は、作業の完了を意味しません。

```sh
node dsh-delegate/scripts/run.mjs --check \
  --repo /absolute/project --task-file /absolute/private/task.txt
```

## 使い方と結果の確認

日付の並べ替えを扱うリポジトリでの依頼例です。手元でランナーだけを試す場合は `npm test` を実行してください。次の依頼を実行すると外部サービスに接続します。

```text
$dsh-delegate opencode-free で、日付を並べ替える関数のテストを1件追加してください。
対象は tests/sort-dates.test.mjs だけです。空の配列を渡すと空の配列が返ることを確認します。
実装変更・ステージ・コミットは不要です。最後に Codex で差分を読み、node --test で検証してください。
```

実行プログラムはDSHを一度起動し、プロンプトを標準入力から渡します。応答・ログ・Gitの前後状態はリポジトリ外の専用ディレクトリへ保存します。自動再試行とセッション再開は行いません。

終了コード、セッション、最終ターンの終了理由を調べた後、Codexが差分と必要なテストを確認します。失敗時も変更は手元に残るので、[結果の見方](dsh-delegate/references/result-contract.md)と照らして、次の操作を決めます。

既定の制限は900秒、ログ合計8 MiB、1リクエストあたり出力8192トークンです。料金の上限ではなく、1ターンに複数のモデル呼び出しが発生する場合があります。上限到達やタイムアウトの後にも部分的な変更が残るため、差分を確認してください。

DSHはホストの権限で動作します。worktreeや指示文はセキュリティ上の隔離ではありません。送信してよいコードを選び、認証情報、DSHの状態、プロンプト、ログ、端末固有のパスはリポジトリの外で管理してください。

## 開発と検証範囲

```sh
npm test
```

このテストは外部通信、APIキー、DSH本体を使わず、経路選択、終了判定、出力制限、タイムアウト、Git状態の保護などを検査します。実プロバイダーへの接続確認とは別です。

従来の記録では、macOS、DSH `0.2.1-rc.2`、ネイティブの `opencode-go` 経路、`deepseek-v4.1-flash`、high reasoningで実行を確認しています。無料経路の実認証・実接続、Linuxからの実接続、ほかのDSHバージョンは未確認です。

[Discussion #5495](https://github.com/deepseek-ai/deepseek-harness/discussions/5495) に関連する互換性の追跡情報があります。

## 更新とロールバック

動作中の委任を終えてから変更差分を確認し、現在のスキル一式をCodexが探索しない場所へ退避します。新しい `dsh-delegate/` を丸ごと配置し、既存ディレクトリへ重ねてコピーしないでください。

実行プログラムの `--help` で起動を確認し、同名スキルの重複がないことを確認します。問題があれば退避した一式を元の場所へ戻します。詳細は [設定資料](dsh-delegate/references/setup.md) にあります。

## ライセンス

リポジトリと配布用スキルは [MIT](LICENSE) です。`dsh-delegate/` 内にも同じライセンスを含みます。

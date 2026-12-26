# codex-dsh-skill

[English](README.en.md)

Codex から DeepSeek Harness（DSH）に作業を1件渡し、差分を確認します。DSH がブランチを変えたり、コミットやステージをしたりすると、変更を残したまま失敗扱いにします。

## 手元で試す

macOS または Linux で Node.js 22 以上と Git を用意し、ここで `npm test` を実行します。DSH や API キーがなくてもオフラインで試せます。

[設定手順](dsh-delegate/references/setup.md)に沿って、`DSH_BIN` と `DSH_HOME` に対象リポジトリ外の絶対パスを指定します。依頼文もリポジトリの外に UTF-8 で保存し、下のパスを手元の絶対パスに置き換えてください。

```sh
node dsh-delegate/scripts/run.mjs --check \
  --repo /absolute/project --task-file /absolute/private/task.txt
```

`--check` は実行ファイル、Git の状態、依頼文と保存先を確認します。認証情報の参照、外部送信、ログの作成はありません。

## テストだけを頼んだのに、実装も書き換わっていたら？

プロバイダーや鍵なしで、模擬の委譲を試せます。テストは一時リポジトリだけを使います。

```sh
node --test --test-name-pattern=scope tests/runner.test.mjs
```

変更箇所が決まっているときは、次のような配列をリポジトリ外の別のファイルに保存します。以下は、既存のテスト1ファイルだけの変更を期待する例です。

```json
[["modify", "tests/sort-dates.test.mjs"]]
```

上のローカル確認コマンドに `--expect-changes /absolute/private/plan.json` を足すと、送信前に形式とGitの追跡状態を検査できます。たとえば上のテストファイルをまだ作っていない場合、1番の予定が未追跡だと表示し、送信せずに止まります。新規作成なら `add` に直し、既存ファイルならブランチやパスを確認します。実行が承認された場合だけ、同じオプションを付けたまま `--check` を外します。作業内容は依頼文で別に伝えてください。

各行は操作（未追跡の追加は `add`、変更は `modify`、削除は `delete`）とGitルートからの相対パスです。配列が空なら差分なしを期待します。Gitで見える最後の差分が予定と違えば、DSHが完了を伝えても `scope` で停止し、差分をそのまま残します。実行中の操作や無視対象ファイルは監視できません。一致しても中身の確認とテストが必要です。

<details>
<summary>結果の読み方と失敗時の確認</summary>

| `outcome` | どこまで進んだか | 確認すること |
|---|---|---|
| `checked` | 手元の準備が完了 | 送信先、契約、送信してよいコードの範囲 |
| `completed` | DSHの処理が終了 | 未追跡ファイルを含む差分を読み、自分でテストを実行 |
| `failed` | 入力や実行結果に問題あり | `category` と `advice` を読み、実行済みなら途中の変更を確認 |
| `incomplete` | 実行中、または記録の途中で中断 | プロセスが残っていないか、保存された結果がどこまであるか |

たとえば `integrity` なら、まず `git status` と実行前後の記録を比べてください。ログやプロンプトは公開しないでください。[結果の仕様](dsh-delegate/references/result-contract.md)に保存先と判定条件があります。

</details>

## Codex に導入する

```text
$skill-installer nomuman/codex-dsh-skill の main から dsh-delegate をインストールして。
```

日付の並べ替え関数があるプロジェクトでの例です。**この依頼は外部サービスに送信されます。**

```text
$dsh-delegate opencode-free で tests/sort-dates.test.mjs にテストを1件追加してください。
空の配列を渡すと空の配列が返ることを確認します。実装とGitの履歴には触れず、
ステージもしないでください。最後にCodexで差分を読み、node --test を実行してください。
```

DSHは実行元の権限で動きます。別の作業場所を用意してもファイルへのアクセスは制限されません。送信してよいコードだけを対象にし、秘密情報や個人情報は依頼文に含めないでください。

## 接続先と費用

| 経路 | 設定されているプロバイダーとモデル | 認証の参照名 |
|---|---|---|
| `opencode-free` | `opencode` / `deepseek-v4.1-flash-free` | `OPENCODE_API_KEY` |
| `opencode-go` | `opencode-go` / `deepseek-v4.1-flash` | `OPENCODE_GO_API_KEY` |

`auto` はGo用の認証参照があればGo、それ以外は `opencode-free` を選びます。契約や残量は確認しません。Goには契約が必要です。送信前にモデルの提供状況と料金を確認してください。

[実行プログラム](dsh-delegate/scripts/run.mjs)はDSHを一度だけ起動します。自動再試行、経路の切り替え、セッション再開はありません。既定値は900秒、合計ログ8 MiB、1リクエストあたり出力8192トークンです。1回の依頼で複数のリクエストが生じるため、費用の上限は別に確認が必要です。

<details>
<summary>動作確認した組み合わせと更新方法</summary>

過去にmacOSでDSH `0.2.1-rc.2`、`opencode-go`、`deepseek-v4.1-flash`、high reasoningの組み合わせを確認しました。無料経路とLinuxの実接続、別バージョンは未確認です。[互換性の議論](https://github.com/deepseek-ai/deepseek-harness/discussions/5495)も参照してください。

更新時は実行を終え、使用中のスキル一式を探索対象外の場所へ退避してから `dsh-delegate/` を丸ごと入れ替えます。`--help` で起動を確認し、同名のスキルが重複していたり、起動できなかったりする場合は退避した一式を戻してください。

</details>

個人開発の非公式ツールです。OpenAI、DeepSeek、OpenCodeの提供・承認は受けていません。[MIT License](LICENSE) は[配布用スキル](dsh-delegate/LICENSE)にも含めています。

# codex-dsh-skill

[English](README.en.md)

CodexからDeepSeek Harness（DSH）に開発作業を依頼するためのスキルと実行プログラムです。DSHが返した説明だけで完了とせず、Codexが実際の変更差分とテスト結果を確認する手順を含みます。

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

## 使い方と結果の確認

```text
$dsh-delegate このリポジトリの対象機能を修正して。
利用経路と、変更する範囲、完了条件は次のとおりです。…
```

実行プログラムはDSHを一度起動し、プロンプトを標準入力から渡します。応答・ログ・Gitの前後状態はリポジトリ外の専用ディレクトリへ保存します。自動再試行とセッション再開は行いません。

終了コード、セッション、最終ターンの終了理由を調べた後、Codexが差分と必要なテストを確認します。DSHの実行完了と、変更が正しく動くことの確認は別です。

既定の制限は900秒、ログ合計8 MiB、1リクエストあたり出力8192トークンです。料金の上限ではなく、1ターンに複数のモデル呼び出しが発生する場合があります。上限到達やタイムアウトの後にも部分的な変更が残るため、差分を確認してください。

DSHはホストの権限で動作します。worktreeや指示文はセキュリティ上の隔離ではありません。送信してよいコードを選び、認証情報、DSHの状態、プロンプト、ログ、端末固有のパスはリポジトリの外で管理してください。

## 開発と検証範囲

```sh
npm test
```

このテストは外部通信、APIキー、DSH本体を使わず、経路選択、終了判定、出力制限、タイムアウト、Git状態の保護などを検査します。実プロバイダーへの接続確認とは別です。

従来の記録では、macOS、DSH `0.2.1-rc.2`、ネイティブの `opencode-go` 経路、`deepseek-v4.1-flash`、high reasoningで実行を確認しています。無料経路の実認証・実接続、Linuxからの実接続、ほかのDSHバージョンは未確認です。

今回のREADME更新では実装と既存の検証記録を照合しました。外部モデルは呼び出していません。過去の実行記録は、現在の提供元の稼働・料金・互換性を保証しません。[Discussion #5495](https://github.com/deepseek-ai/deepseek-harness/discussions/5495) に関連する互換性の追跡情報があります。

## 更新とロールバック

動作中の委任を終えてから変更差分を確認し、現在のスキル一式をCodexが探索しない場所へ退避します。新しい `dsh-delegate/` を丸ごと配置し、既存ディレクトリへ重ねてコピーしないでください。

実行プログラムの `--help` で起動を確認し、同名スキルの重複がないことを確認します。問題があれば退避した一式を元の場所へ戻します。詳細は [設定資料](dsh-delegate/references/setup.md) にあります。

## ライセンス

リポジトリと配布用スキルは [MIT](LICENSE) です。`dsh-delegate/` 内にも同じライセンスを含みます。

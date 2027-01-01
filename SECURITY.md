# Security Policy / セキュリティポリシー

## サポート対象バージョン / Supported Versions

`main` ブランチおよび最新リリースを対象にセキュリティ修正を行います。

| Version | Supported |
| --- | --- |
| `main` / latest | :white_check_mark: |

## アーキテクチャ上のセキュリティ特性

Morasynth はブラウザ完結の静的ライブラリおよび Web アプリであり、以下の特性を持ちます：

- 外部 TTS API やバックエンドサーバーへのテキスト送信は行いません。
- 認証情報・ユーザーデータのサーバー保存は行いません。
- 静的配信ファイル（IPADIC 辞書 `.dat.gz` およびバンドル JS）のみを読み込みます。

## 脆弱性の報告方法 / Reporting a Vulnerability

セキュリティ上の問題を発見された場合は、公開 Issue ではなく GitHub の **Private Vulnerability Reporting**（本リポジトリの **Security → Advisories → Report a vulnerability**）からご報告ください。

内容を確認のうえ、速やかに対応方針をご連絡します。

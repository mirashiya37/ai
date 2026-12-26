# ドキュメント一覧

このフォーク(`syuilo/ai` の自サーバ向け改修)のドキュメント構成。
各トピックの**正(Single Source of Truth)**を以下のように分けている。

| ドキュメント | 役割(正として扱う内容) |
|---|---|
| [features.md](features.md) | 独自機能・upstream からの挙動変更の一覧 |
| [nickname.md](nickname.md) | あだ名機能(`talk` / `masterNickname`)の詳細仕様・コマンド・制限 |
| [config.md](config.md) | `.env` / `config.json` の全設定項目と既定値(設定を追加したら必ずここを更新) |
| [morph-analyzer.md](morph-analyzer.md) | 形態素解析(Sudachi)の動作確認・辞書更新手順 |
| [testing.md](testing.md) | 単体テスト・機能試験の方針、実行方法、`test/v2/` 一覧 |
| [versioning.md](versioning.md) | カレンダーバージョニング(`YYYY.M.PATCH`)の付け方、破壊的変更の基準 |
| [changelog.md](changelog.md) | バージョンごとの変更履歴 |
| [CLAUDE.md](../CLAUDE.md) | 開発ルール、公開範囲、ビルド・CI、3層境界・不変条件、エージェントの役割分担([AGENTS.md](../AGENTS.md) もここを参照) |
| [v2-architecture.md](v2-architecture.md) | AiOS v2 のアーキテクチャ設計(`core/` + `builtin/` と `extensions/` の境界、SQLite スキーマ、設定管理、不変条件) |

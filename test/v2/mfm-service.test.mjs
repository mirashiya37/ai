import test from 'node:test';
import assert from 'node:assert/strict';
import { createMfmService, mfmText, neutralizeMfm, stripMfm } from '../../built/core/index.js';

test('neutralizeMfm: v1 互換のゴールデンベクタと全ケース完全一致する', () => {
	const cases = [
		['@user@example.com こんにちは', '＠user＠example.com こんにちは'],
		[
			'$[tada すごい] **太字** `code` #tag https://example.com/a:b',
			'＄［tada すごい］ ＊＊太字＊＊ ｀code｀ ＃tag https：//example.com/a：b',
		],
		['改行\nタブ\t制御文字\u0000含む', '改行 タブ 制御文字 含む'],
		[
			':meow_sushi: [リンク](https://example.com) \\escape',
			'：meow_sushi： ［リンク］（https：//example.com） ＼escape',
		],
		['普通の日本語と12345とABC', '普通の日本語と12345とABC'],
	];
	for (const [input, expected] of cases) {
		assert.equal(neutralizeMfm(input), expected);
	}
});

test('stripMfm: v1 互換のゴールデンベクタと全ケース完全一致する', () => {
	const cases = [
		['$[tada ずんだもん] と $[spin.speed=1s ラーメン]', 'ずんだもん と ラーメン'],
		['$[ruby 東京 とうきょう] と $[unixtime 1700000000]', '東京 と  '],
		['https://example.com/test @user@host :meow_sushi: 時刻は12:30:45', '      時刻は12:30:45'],
		['<plain>**そのまま**</plain> [表示名](https://example.com) #Misskey', '**そのまま**  表示名   Misskey '],
		['```js\nconst x = 1;\n``` `inline` > 引用文\n本文', '```js\nconst x = 1;\n`` inline` > 引用文\n本文'],
		['$[tada 閉じてない <small>タグ', ' 閉じてない  タグ'],
		['検索ワード [検索]', ' 検索ワード '],
	];
	for (const [input, expected] of cases) {
		assert.equal(stripMfm(input), expected);
	}
});

test('mfmText: テンプレート本体はそのまま、補間されたユーザー入力のみ無害化する', () => {
	const userWord = '@everyone $[tada テスト]\n改行';
	const result = mfmText`覚えた言葉は **${userWord}** です！${null}${undefined}${42}`;
	assert.ok(result.startsWith('覚えた言葉は **'));
	assert.ok(result.includes('＠everyone ＄［tada テスト］ 改行'));
	assert.ok(result.endsWith('** です！42'));

	const svc = createMfmService();
	assert.equal(svc.neutralize(userWord), neutralizeMfm(userWord));
	assert.equal(svc.strip('$[tada テスト]'), stripMfm('$[tada テスト]'));
});

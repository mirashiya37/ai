import test from 'node:test';
import assert from 'node:assert/strict';
import { builtinSerifs } from '../../built-v2/builtin/serifs.js';
import { extSerifs } from '../../built-v2/extensions/serifs-ext.js';

function allSerifs(value, key = '') {
	if (value == null) return [];
	if (typeof value === 'string') return [[key, value]];
	if (Array.isArray(value)) return value.flatMap((v, i) => allSerifs(v, `${key}[${i}]`));
	if (typeof value === 'function') {
		const call = (args) => {
			try {
				return value(...args);
			} catch {
				// retry with array arg
			}
			try {
				return value(...args.map((a) => (a == null ? a : [a])));
			} catch {
				return null;
			}
		};
		const args = Array.from({ length: value.length }, () => 'X');
		return [
			...allSerifs(call(args), key),
			...allSerifs(
				call(args.map((a, i) => (i === value.length - 1 ? null : a))),
				`${key}(名前なし)`,
			),
		];
	}
	return Object.entries(value).flatMap(([k, v]) => allSerifs(v, key ? `${key}.${k}` : k));
}

test('extSerifs & builtinSerifs: 表記ルール(三点リーダー・波線・感嘆符混在・文末空白)', () => {
	const all = [...allSerifs(builtinSerifs), ...allSerifs(extSerifs)];

	// 三点リーダーに「・・・」(中黒3つ)を使わない
	assert.deepEqual(
		all.filter(([, text]) => text.includes('・・・')),
		[],
	);

	// 波線に「〜」(波ダッシュ)を使わない(upstream の独り言を除く)
	assert.deepEqual(
		all.filter(([key, text]) => !key.startsWith('noting.') && text.includes('〜')),
		[],
	);

	// 感嘆符の全角・半角混在禁止、文末空白禁止
	assert.deepEqual(
		all.filter(([, text]) => /！!|!！/.test(text) || /[ 　]$/.test(text)),
		[],
	);

	assert.equal(extSerifs.core.hightouch.normal('X'), 'X！ハイターッチ！！');
});

import type 藍 from '@/ai.js';

/**
 * マスターにチャットで知らせる。
 * masterUsername も userId も無ければ何もしない。送れなかったときは onError に渡してエラーにしない。
 */
export async function notifyMaster(
	ai: Pick<藍, 'api' | 'sendMessage'>,
	masterUsername: string | undefined,
	text: string,
	options: {
		/** すでに分かっているマスターのユーザーID(渡すと users/show を省ける) */
		userId?: string;
		/** 送れなかったときのコールバック */
		onError?: (err: unknown) => void;
	} = {},
): Promise<boolean> {
	if (options.userId == null && !masterUsername) return false;

	try {
		const userId = options.userId ?? ((await ai.api('users/show', { username: masterUsername })) as any).id;
		await ai.sendMessage(userId, { text });
		return true;
	} catch (err) {
		options.onError?.(err);
		return false;
	}
}

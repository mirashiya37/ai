import * as mfm from 'mfm-js';
import type {
	AiChatHistoryMessage,
	AiChatHistoryRecord,
	AiModule,
	GeminiContent,
	GeminiPart,
	InstalledHooks,
	Note,
} from '../../../core/index.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';

const KIGO = '&';
const TYPE_GEMINI = 'gemini';
const GEMINI_PRO = 'gemini-pro';
const GEMINI_FLASH = 'gemini-flash';
const GROUNDING_TARGET = 'ggg';

const DEFAULT_FLASH_MODEL = 'gemini-2.5-flash';
const DEFAULT_PRO_MODEL = 'gemini-helium';
const THREAD_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_URL_PREVIEWS = 3;
const MAX_NOTE_REPLY_LENGTH = 3000;
const MAX_CHAT_REPLY_LENGTH = 2000;
const MAX_TOTAL_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const AICHAT_CHAT_EXIT_WORDS = [
	'やめる',
	'やめ',
	'終了',
	'おわり',
	'終わり',
	'バイバイ',
	'ばいばい',
	'またね',
	'会話終了',
] as const;

interface Base64Attachment {
	readonly type: string;
	readonly base64: string;
}

interface AiChatTimeoutData {
	readonly id: string;
}

export interface AiChatModuleOptions {
	readonly rng?: (() => number) | undefined;
	readonly threadTimeoutMs?: number | undefined;
}

/**
 * 移行レコードの api フィールド(旧形式のフル URL)またはモデル名からモデル識別子を抽出する。
 */
export function normalizeGeminiModelName(api: string | null | undefined): string | undefined {
	if (!api) return undefined;
	const urlMatch = api.match(/\/models\/([^:/?]+):generateContent/i);
	if (urlMatch?.[1]) {
		return urlMatch[1];
	}
	if (/^https?:\/\//i.test(api)) {
		return undefined;
	}
	return api;
}

/**
 * Gemini 出力テキストのメンション(`@user`)と MFM 関数(`$[... ]`)のみ無害化し、
 * URL・出典リンク・コードブロック・インラインコード・カスタム絵文字は保護する。
 */
function hasMentionOrFnNode(list: readonly mfm.MfmNode[]): boolean {
	for (const node of list) {
		if (node.type === 'mention' || node.type === 'fn') return true;
		if ('children' in node && Array.isArray(node.children) && hasMentionOrFnNode(node.children)) {
			return true;
		}
	}
	return false;
}

function neutralizeMentionsAndFnFallback(text: string): string {
	return text.replace(/@/g, '@\u200B').replace(/\$\[/g, '$\u200B[');
}

export function sanitizeAiChatOutput(raw: string): string {
	let cur = raw;
	for (let pass = 0; pass < 3; pass++) {
		let nodes: mfm.MfmNode[];
		try {
			nodes = mfm.parse(cur);
		} catch {
			return neutralizeMentionsAndFnFallback(cur);
		}

		let changed = false;
		const transform = (list: mfm.MfmNode[]): mfm.MfmNode[] => {
			const out: mfm.MfmNode[] = [];
			for (const node of list) {
				if (node.type === 'mention') {
					changed = true;
					const acct = node.props.host
						? `@\u200B${node.props.username}@${node.props.host}`
						: `@\u200B${node.props.username}`;
					out.push({ type: 'text', props: { text: acct } });
				} else if (node.type === 'fn') {
					changed = true;
					out.push(...transform(node.children));
				} else if ('children' in node && Array.isArray(node.children)) {
					out.push({ ...node, children: transform(node.children) } as mfm.MfmNode);
				} else {
					out.push(node);
				}
			}
			return out;
		};

		cur = mfm.toString(transform(nodes));
		if (!changed) break;
	}

	try {
		if (hasMentionOrFnNode(mfm.parse(cur))) {
			return neutralizeMentionsAndFnFallback(cur);
		}
	} catch {
		return neutralizeMentionsAndFnFallback(cur);
	}
	return cur;
}

export function finalizeAiChatPost(
	body: string,
	suffix: string,
	wrap: (content: string) => string,
	maxTotalLength: number,
): { content: string; postText: string } {
	const wrapperOverhead = Array.from(wrap('')).length;
	const normalizedBody = ensureTrailingNewlineForCodeBlock(body);
	let budget = Math.max(0, maxTotalLength - wrapperOverhead);
	for (let attempt = 0; attempt < 4; attempt++) {
		const bodyReserve = Math.max(0, budget - Array.from(suffix).length);
		let truncatedBody = bodyReserve >= Array.from(normalizedBody).length
			? normalizedBody
			: truncateAiChatContent(normalizedBody, '', bodyReserve);
		const fenceCount = (truncatedBody.match(/```/g) ?? []).length;
		if (fenceCount % 2 === 1) {
			const closer = '\n```\n';
			const closerLen = Array.from(closer).length;
			const adjustedReserve = Math.max(0, bodyReserve - closerLen);
			truncatedBody = `${truncateAiChatContent(normalizedBody, '', adjustedReserve)}${closer}`;
		}
		const content = truncatedBody + suffix;
		const candidate = sanitizeAiChatOutput(wrap(content));
		const len = Array.from(candidate).length;
		if (len <= maxTotalLength) {
			return { content, postText: candidate };
		}
		budget = Math.max(0, budget - (len - maxTotalLength));
	}
	const fallbackContent = truncateAiChatContent(body, '', Math.max(0, budget));
	return {
		content: fallbackContent,
		postText: Array.from(sanitizeAiChatOutput(wrap(fallbackContent))).slice(0, maxTotalLength).join(''),
	};
}

function sniffImageMime(buf: Buffer, fallback: string): string {
	if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
		return 'image/png';
	}
	if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
		return 'image/jpeg';
	}
	if (buf.length >= 6 && buf.subarray(0, 6).toString('ascii').startsWith('GIF8')) {
		return 'image/gif';
	}
	if (
		buf.length >= 12 &&
		buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
		buf.subarray(8, 12).toString('ascii') === 'WEBP'
	) {
		return 'image/webp';
	}
	return fallback;
}

/**
 * 本文と Grounding サフィックスの合計が maxTotalLength を超える場合、本文側を「…」で切り詰める。
 */
export function truncateAiChatContent(body: string, suffix: string, maxTotalLength: number): string {
	const bodyChars = Array.from(body);
	const suffixChars = Array.from(suffix);
	if (bodyChars.length + suffixChars.length <= maxTotalLength) {
		return body + suffix;
	}
	if (suffixChars.length >= maxTotalLength) {
		return Array.from(body + suffix).slice(0, Math.max(0, maxTotalLength - 1)).join('') + '…';
	}
	const availForBody = maxTotalLength - suffixChars.length;
	if (availForBody <= 1) {
		return '…' + suffix;
	}
	return bodyChars.slice(0, availForBody - 1).join('') + '…' + suffix;
}

function formatGroundingSuffix(rawSuffix: string): string {
	const trimmed = rawSuffix.trimEnd();
	return trimmed ? `\n\n${trimmed}` : '';
}

function ensureTrailingNewlineForCodeBlock(body: string): string {
	return body.trimEnd().endsWith('```') ? `${body}\n` : body;
}

function extractGroundingSuffix(raw: unknown, neutralize: (text: string) => string): string {
	if (!raw || typeof raw !== 'object') return '';
	const candidates = (raw as { candidates?: unknown[] }).candidates;
	const first = candidates?.[0] as {
		groundingMetadata?: {
			groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
			webSearchQueries?: string[];
		};
	} | undefined;
	const meta = first?.groundingMetadata;
	if (!meta) return '';

	let out = '';
	if (Array.isArray(meta.groundingChunks)) {
		const max = Math.min(3, meta.groundingChunks.length);
		for (let i = 0; i < max; i++) {
			const web = meta.groundingChunks[i]?.web;
			if (web?.uri && web?.title) {
				out += `参考(${i + 1}): [${neutralize(web.title)}](${web.uri})\n`;
			}
		}
	}
	if (Array.isArray(meta.webSearchQueries) && meta.webSearchQueries.length > 0) {
		out += `検索ワード: ${meta.webSearchQueries.map((q) => neutralize(q)).join(',')}\n`;
	}
	return out;
}

export function createAiChatModule(options: AiChatModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const rng = options.rng ?? Math.random;
	const threadTimeoutMs = options.threadTimeoutMs ?? THREAD_TIMEOUT_MS;

	return {
		name: 'aichat',
		install(ctx): InstalledHooks {
			const policy = ctx.extensions.aichatPolicy;

			// 起動時に期限切れの古い履歴を掃除する
			ctx.repos.aichat.deleteOlderThan(ctx.clock.nowMs() - threadTimeoutMs * 2);

			const fetchNoteAttachments = async (noteId: string): Promise<Base64Attachment[]> => {
				let noteData: (Note & { files?: Array<{ type?: string; name?: string; thumbnailUrl?: string; url?: string }> }) | null = null;
				try {
					noteData = await ctx.client.api<
						Note & { files?: Array<{ type?: string; name?: string; thumbnailUrl?: string; url?: string }> }
					>('notes/show', { noteId });
				} catch (err) {
					ctx.log('aichat', `Failed to fetch note for attachments: ${String(err)}`);
					return [];
				}

				const out: Base64Attachment[] = [];
				if (!Array.isArray(noteData?.files)) return out;

				let totalBytes = 0;
				for (const f of noteData.files) {
					let fileType = f.type;
					if (fileType === 'application/octet-stream' || fileType === 'application/xml') {
						fileType = 'text/plain';
					}
					if (!fileType) continue;

					const isImage = fileType.startsWith('image/');
					const candidates = isImage
						? [
								{ url: f.url, isThumb: false },
								...(f.thumbnailUrl && f.thumbnailUrl !== f.url ? [{ url: f.thumbnailUrl, isThumb: true }] : []),
							]
						: [{ url: f.url, isThumb: false }];

					for (const cand of candidates) {
						if (!cand.url) continue;
						try {
							const buf = await ctx.downloadBuffer(cand.url);
							if (totalBytes + buf.length > MAX_TOTAL_ATTACHMENT_BYTES) {
								ctx.log('aichat', 'Skip attachment: total size limit exceeded');
								continue;
							}
							const mime = cand.isThumb ? sniffImageMime(buf, fileType) : fileType;
							out.push({ type: mime, base64: buf.toString('base64') });
							totalBytes += buf.length;
							break;
						} catch (err) {
							ctx.log('aichat', `Failed to download attachment: ${String(err)}`);
						}
					}
				}
				return out;
			};

			const fetchUrlPreviewContext = async (question: string): Promise<string> => {
				const urlexp = /(https?:\/\/[a-zA-Z0-9!?/+_~=:;.,*&@#$%'-]+)/g;
				const matches = [...question.matchAll(urlexp)];
				if (matches.length === 0) return '';

				const uniqueUrls: string[] = [];
				const seenUrls = new Set<string>();
				for (const match of matches) {
					const targetUrl = match[0]!;
					if (seenUrls.has(targetUrl)) continue;
					seenUrls.add(targetUrl);
					uniqueUrls.push(targetUrl);
					if (uniqueUrls.length >= MAX_URL_PREVIEWS) break;
				}

				const baseUrl = ctx.config.host.replace(/\/$/, '');
				let extra = '';
				for (const targetUrl of uniqueUrls) {
					ctx.log('aichat', `URL: ${targetUrl}`);
					let preview: {
						url?: string;
						sitename?: string;
						title?: string;
						description?: string;
						sensitive?: boolean;
					} | null = null;
					try {
						const previewApiUrl = `${baseUrl}/url?url=${encodeURIComponent(targetUrl)}&lang=ja-JP`;
						const buf = await ctx.downloadBuffer(previewApiUrl, {
							timeout: 10_000,
						});
						preview = JSON.parse(buf.toString('utf8')) as {
							url?: string;
							sitename?: string;
							title?: string;
							description?: string;
							sensitive?: boolean;
						} | null;
					} catch {
						extra += `補足として提供されたURLは無効でした:URL=>${targetUrl}`;
						ctx.log('aichat', 'Skip url because error in url preview');
						continue;
					}
					if (preview?.title) {
						extra +=
							`補足として提供されたURLの情報は次の通り:URL=>${preview.url ?? targetUrl}` +
							`サイト名(${preview.sitename ?? ''})、`;
						if (!preview.sensitive) {
							extra +=
								`タイトル(${preview.title})、` +
								`説明(${preview.description ?? ''})、` +
								'質問にあるURLとサイト名・タイトル・説明を組み合わせ、回答の参考にすること。';
						} else {
							extra +=
								'これはセンシティブなURLの可能性があるため、質問にあるURLとサイト名のみで、回答の参考にすること(使わなくても良い)。';
						}
					} else {
						ctx.log('aichat', 'urlpreview.title is nothing');
					}
				}
				return extra;
			};

			const generateByGemini = async (params: {
				question: string;
				model: string;
				apiKey: string;
				friendName: string;
				fromMention: boolean;
				grounding: boolean;
				history: readonly AiChatHistoryMessage[];
				files: readonly Base64Attachment[];
			}): Promise<{ text: string; suffix: string }> => {
				const p = ctx.clock.jstParts();
				const nowStr = `${p.year}/${String(p.month1).padStart(2, '0')}/${String(p.day).padStart(2, '0')} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;

				let systemText =
					(ctx.config.prompt ?? '') +
					`また、現在日時は${nowStr}であり、これは回答の参考にし、時刻を聞かれるまで時刻情報は提供しないこと(なお、他の日時は無効とすること)。` +
					`なお、会話相手の名前は${params.friendName}とする。`;

				if (!params.fromMention) {
					systemText +=
						'これらのメッセージは、あなたに対するメッセージではないことを留意し、返答すること(会話相手は突然話しかけられた認識している)。';
				}
				if (params.grounding) {
					systemText += '返答のルール2:Google search with grounding.';
				}
				if (params.question) {
					systemText += await fetchUrlPreviewContext(params.question);
				}
				if (policy?.preparePrompt) {
					systemText = await policy.preparePrompt(systemText, ctx, {
						question: params.question,
						history: params.history,
					});
				}

				const parts: GeminiPart[] = [{ text: params.question }];
				for (const file of params.files) {
					parts.push({
						inlineData: { mimeType: file.type, data: file.base64 },
					});
				}

				const contents: GeminiContent[] = params.history.map((h) => ({
					role: h.role === 'model' ? 'model' : 'user',
					parts: [{ text: h.content }],
				}));
				contents.push({ role: 'user', parts });

				try {
					const res = await ctx.llm.generateContent({
						apiKey: params.apiKey,
						model: params.model,
						contents,
						systemInstruction: { role: 'system', parts: [{ text: systemText }] },
						...(params.grounding ? { tools: [{ google_search: {} }] } : {}),
					});
					const suffix = extractGroundingSuffix(res.raw, (s) => ctx.mfm.neutralize(s));
					return { text: res.text, suffix };
				} catch (err) {
					ctx.log('aichat', `Gemini call failed: ${String(err)}`);
					return { text: '', suffix: '' };
				}
			};

			const handleAiChat = async (
				exist: AiChatHistoryRecord,
				msg: BuiltinMessage,
			): Promise<{ handled: boolean; reacted: boolean }> => {
				if (policy?.checkAccess) {
					const access = policy.checkAccess(msg, ctx);
					if (!access.allowed) {
						if (access.reply) {
							void msg.reply(access.reply);
						}
						return { handled: access.handled ?? Boolean(access.reply), reacted: false };
					}
				}

				const extractedText = msg.extractedText;
				if (!extractedText) return { handled: false, reacted: false };

				let requestedVariant: string | undefined;
				let reKigoType = new RegExp(`${KIGO}${exist.type}`, 'i');
				if (msg.includes([KIGO + GEMINI_FLASH])) {
					requestedVariant = GEMINI_FLASH;
					reKigoType = new RegExp(`${KIGO}${GEMINI_FLASH}`, 'i');
				} else if (msg.includes([KIGO + GEMINI_PRO])) {
					requestedVariant = GEMINI_PRO;
					reKigoType = new RegExp(`${KIGO}${GEMINI_PRO}`, 'i');
				}

				const grounding =
					Boolean(exist.grounding) ||
					msg.includes([GROUNDING_TARGET]) ||
					(exist.fromMention && ctx.config.aichatGroundingWithGoogleSearchAlwaysEnabled);

				const friend = ctx.lookupFriend(msg.userId);
				const friendName = friend?.name ?? msg.user.name ?? msg.user.username;

				const rawQuestion = extractedText
					.replace(/aichat/i, '')
					.replace(reKigoType, '')
					.replace(new RegExp(GROUNDING_TARGET, 'gi'), '')
					.trim();
				const question = policy?.prepareQuestion ? await policy.prepareQuestion(rawQuestion, ctx) : rawQuestion;

				if (exist.type !== TYPE_GEMINI) {
					void msg.reply(ctx.serifs.aichat.nothing(exist.type));
					return { handled: true, reacted: false };
				}

				const apiKey = ctx.config.geminiProApiKey;
				if (!apiKey) {
					void msg.reply(ctx.serifs.aichat.nothing(exist.type));
					return { handled: true, reacted: false };
				}

				const previousModel = normalizeGeminiModelName(exist.api);
				const model = policy?.resolveModel
					? policy.resolveModel(requestedVariant, previousModel, ctx)
					: requestedVariant === GEMINI_PRO
						? DEFAULT_PRO_MODEL
						: requestedVariant === GEMINI_FLASH
							? DEFAULT_FLASH_MODEL
							: (previousModel ?? DEFAULT_FLASH_MODEL);

				const files = msg.isChat ? [] : await fetchNoteAttachments(msg.id);
				const generated = await generateByGemini({
					question,
					model,
					apiKey,
					friendName,
					fromMention: exist.fromMention,
					grounding,
					history: exist.history,
					files,
				});

				if (!generated.text) {
					void msg.reply(ctx.serifs.aichat.error(exist.type));
					return { handled: true, reacted: false };
				}

				let bodyText = generated.text;
				if (policy?.postProcessReply) {
					bodyText = await policy.postProcessReply(bodyText, ctx);
				}
				bodyText = sanitizeAiChatOutput(bodyText);

				if (!bodyText.trim()) {
					void msg.reply(ctx.serifs.aichat.error(exist.type));
					return { handled: true, reacted: false };
				}

				const suffix = formatGroundingSuffix(generated.suffix);
				const maxTotalLen = msg.isChat ? MAX_CHAT_REPLY_LENGTH : MAX_NOTE_REPLY_LENGTH;
				const finalized = finalizeAiChatPost(
					bodyText,
					suffix,
					(content) => ctx.serifs.aichat.post(content, exist.type),
					maxTotalLen,
				);

				const reply = (await msg.reply(finalized.postText)) as Note | undefined;
				if (!reply?.id) return { handled: true, reacted: true };

				const nextHistory: AiChatHistoryMessage[] = [
					...exist.history,
					{ role: 'user', content: question },
					{ role: 'model', content: finalized.content },
				];
				while (nextHistory.length > 10) nextHistory.shift();

				ctx.repos.aichat.upsert({
					postId: reply.id,
					userId: msg.userId,
					type: exist.type,
					fromMention: exist.fromMention,
					api: model,
					grounding,
					history: nextHistory,
					createdAt: ctx.clock.nowMs(),
				});

				ctx.subscribeReply('aichat', reply.id, msg.isChat, msg.isChat ? msg.userId : reply.id);
				ctx.scheduleTimer('aichat', threadTimeoutMs, { id: reply.id } satisfies AiChatTimeoutData);
				return { handled: true, reacted: true };
			};

			if (ctx.config.aichatRandomTalkEnabled) {
				const intervalMs = ctx.config.aichatRandomTalkIntervalMinutes * 60 * 1000;
				ctx.scheduler.registerIntervalJob('aichat.random-talk', {
					minMs: intervalMs,
					maxMs: intervalMs,
					onRun: async () => {
						if (!ctx.config.geminiProApiKey) return;
						const tl = await ctx.client.api<Note[]>('notes/local-timeline', { limit: 30 });
						const candidates = tl.filter(
							(n) =>
								n.userId !== ctx.account.id &&
								n.text != null &&
								n.replyId == null &&
								n.renoteId == null &&
								n.cw == null &&
								(n.files?.length ?? 0) === 0 &&
								!n.user.isBot,
						);
						if (candidates.length === 0) return;

						const chosen = candidates[Math.floor(rng() * candidates.length)];
						if (!chosen) return;
						if (ctx.repos.aichat.getByPostId(chosen.id)) return;

						const children = await ctx.client
							.api<Array<{ id: string }>>('notes/children', { noteId: chosen.id })
							.catch(() => []);
						if (Array.isArray(children) && children.some((m) => ctx.repos.aichat.getByPostId(m.id))) {
							return;
						}

						const conv = await ctx.client
							.api<Array<{ id: string }>>('notes/conversation', { noteId: chosen.id })
							.catch(() => []);
						if (Array.isArray(conv) && conv.some((m) => ctx.repos.aichat.getByPostId(m.id))) {
							return;
						}

						if (rng() >= ctx.config.aichatRandomTalkProbability) return;

						const friend = ctx.lookupFriend(chosen.userId);
						if (!friend || friend.love < 7) return;

						const usedModel = policy?.resolveModel
							? policy.resolveModel(undefined, undefined, ctx)
							: DEFAULT_FLASH_MODEL;
						const generated = await generateByGemini({
							question: chosen.text ?? '',
							model: usedModel,
							apiKey: ctx.config.geminiProApiKey,
							friendName: friend.name ?? chosen.user.name ?? chosen.user.username,
							fromMention: false,
							grounding: false,
							history: [],
							files: [],
						});
						if (!generated.text) return;

						let processedBody = policy?.postProcessReply
							? await policy.postProcessReply(generated.text, ctx)
							: generated.text;
						processedBody = sanitizeAiChatOutput(processedBody);
						if (!processedBody.trim()) return;
						const suffix = formatGroundingSuffix(generated.suffix);
						const finalized = finalizeAiChatPost(
							processedBody,
							suffix,
							(content) => ctx.serifs.aichat.post(content, TYPE_GEMINI),
							MAX_NOTE_REPLY_LENGTH,
						);
						const posted = await ctx.post({
							replyId: chosen.id,
							text: finalized.postText,
						});
						ctx.repos.aichat.upsert({
							postId: posted.id,
							userId: chosen.userId,
							type: TYPE_GEMINI,
							fromMention: false,
							api: usedModel,
							grounding: false,
							history: [
								{ role: 'user', content: chosen.text ?? '' },
								{ role: 'model', content: finalized.content },
							],
							createdAt: ctx.clock.nowMs(),
						});
						ctx.subscribeReply('aichat', posted.id, false, posted.id);
						ctx.scheduleTimer('aichat', threadTimeoutMs, { id: posted.id } satisfies AiChatTimeoutData);
					},
				});
			}

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.includes(['aichat'])) return false;

					ctx.log('aichat', 'AiChat requested');
					if (policy?.checkAccess) {
						const access = policy.checkAccess(msg, ctx);
						if (!access.allowed) {
							if (access.reply) {
								void msg.reply(access.reply);
							}
							return access.handled ?? Boolean(access.reply);
						}
					}
					if (!msg.isChat) {
						const conv = await ctx.client
							.api<Array<{ id: string }>>('notes/conversation', { noteId: msg.id })
							.catch(() => []);
						if (Array.isArray(conv) && conv.some((m) => ctx.repos.aichat.getByPostId(m.id))) {
							return false;
						}
					}

					const history: AiChatHistoryMessage[] = [];
					if (msg.quoteId) {
						const quoted = await ctx.client
							.api<Note>('notes/show', { noteId: msg.quoteId })
							.catch(() => null);
						if (quoted?.text) {
							history.push({
								role: 'user',
								content: `ユーザーが与えた前情報である、引用された文章: ${quoted.text}`,
							});
						}
					}

					const current: AiChatHistoryRecord = {
						postId: msg.id,
						userId: msg.userId,
						type: TYPE_GEMINI,
						fromMention: true,
						api: null,
						grounding: null,
						history,
						createdAt: ctx.clock.nowMs(),
					};

					const res = await handleAiChat(current, msg);
					if (!res.handled) return false;
					return res.reacted ? { reaction: 'like' } : true;
				},

				contextHook: async (key, rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.text) return false;

					let exist: AiChatHistoryRecord | undefined;
					if (!msg.isChat) {
						const conv = await ctx.client
							.api<Array<{ id: string }>>('notes/conversation', { noteId: msg.id })
							.catch(() => []);
						if (Array.isArray(conv)) {
							for (const m of conv) {
								exist = ctx.repos.aichat.getByPostId(m.id);
								if (exist) break;
							}
						}
					} else if (typeof key === 'string') {
						exist = ctx.repos.aichat.getByPostId(key);
					}

					if (!exist) return false;

					if (policy?.checkAccess) {
						const access = policy.checkAccess(msg, ctx);
						if (!access.allowed) {
							if (access.reply) {
								void msg.reply(access.reply);
							}
							return access.handled ?? Boolean(access.reply);
						}
					}

					if (msg.isChat && msg.extractedText.startsWith('/')) {
						return false;
					}

					if (msg.isChat && msg.or(AICHAT_CHAT_EXIT_WORDS)) {
						ctx.unsubscribeReply('aichat', key);
						ctx.repos.aichat.deleteByPostId(exist.postId);
						void msg.reply(ctx.serifs.aichat.ended);
						return true;
					}

					ctx.unsubscribeReply('aichat', key);
					ctx.repos.aichat.deleteByPostId(exist.postId);

					const res = await handleAiChat(exist, msg);
					if (!res.handled) return false;
					return res.reacted ? { reaction: 'like' } : true;
				},

				timeoutCallback: async (rawData) => {
					const data = rawData as AiChatTimeoutData | undefined;
					if (!data?.id) return;
					ctx.unsubscribeReply('aichat', data.id);
					ctx.repos.aichat.deleteByPostId(data.id);
				},
			};
		},
	};
}

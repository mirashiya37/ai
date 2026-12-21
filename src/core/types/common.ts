export type Visibility = 'public' | 'home' | 'followers' | 'specified';

export type LogFn = (msg: string) => void;

export interface User {
	id: string;
	name: string | null;
	username: string;
	host: string | null;
	isBot?: boolean;
	isFollowing?: boolean;
	isFollowed?: boolean;
	birthday?: string | null;
}

export interface NoteFile {
	id: string;
	name: string;
	type: string;
	url: string;
	isSensitive?: boolean;
}

export interface Note {
	id: string;
	createdAt: string;
	userId: string;
	user: User;
	text: string | null;
	cw: string | null;
	visibility: Visibility;
	visibleUserIds?: string[];
	replyId: string | null;
	reply?: Note | null;
	renoteId: string | null;
	renote?: Note | null;
	files?: NoteFile[];
	mentions?: string[];
}

export interface ChatMessage {
	id: string;
	createdAt: string;
	fromUserId: string;
	fromUser?: User;
	toUserId?: string | null;
	toRoomId?: string | null;
	text: string | null;
	fileId?: string | null;
	file?: NoteFile | null;
}

import { YTNodes, type Helpers, type YT } from 'youtubei.js';
import { secondsSincePublished, VIEW_COUNT } from '$lib/age';
import { cleanNumber, extractNumber } from '$lib/numbers';
import type { VideoKind } from '$lib/videoKind';
import { getInnertube } from '.';
import { getChannelCached } from './channelCache';
import type { Video } from '../model';
import { invidiousItemSchema } from './schema';
import {
	asChannelContent,
	filterPager,
	mergePagers,
	popularKey,
	type Pager,
	type UploadsSort
} from '../uploads';

/**
 * Every channel has playlists of its uploads that YouTube keeps itself, named
 * by a prefix on the channel's id: everything, and each kind on its own, newest
 * first or most watched first.
 *
 * The channel's own tabs are one kind each and can no longer be sorted - the
 * sort they had is gone from the page - so these are what a listing of more
 * than one kind, in either order, is made from.
 */
const ALL_UPLOADS = 'UU';
const NEWEST: Record<VideoKind, string> = { videos: 'UULF', shorts: 'UUSH', live: 'UULV' };
const POPULAR: Record<VideoKind, string> = { videos: 'UULP', shorts: 'UUPS', live: 'UUPV' };

/** One entry of an uploads playlist, as a video of the kind it is. */
type Owner = { author: string; authorId: string };

function toUpload(node: Helpers.YTNode, owner: Owner, kind: VideoKind | null): Video | null {
	const video = invidiousItemSchema(node);
	if (video?.type !== 'video' && video?.type !== 'shortVideo') return null;

	// A playlist's entry puts the channel's name on its first line and the
	// views and age on the second, where a tab's puts the views and age first,
	// so each part is known by what it looks like rather than where it is.
	const parts = node.is(YTNodes.LockupView)
		? (node.metadata?.metadata?.metadata_rows ?? []).flatMap((row) =>
				(row.metadata_parts ?? []).map((part) => part.text?.toString() ?? '')
			)
		: [];

	const age = parts.find((part) => secondsSincePublished(part) !== null) ?? video.publishedText;
	const views = parts.find((part) => VIEW_COUNT.test(part.trim())) ?? video.viewCountText;
	const secondsAgo = secondsSincePublished(age);
	const viewCount = extractNumber(views);

	const type =
		kind === 'shorts' || video.type === 'shortVideo'
			? 'shortVideo'
			: kind === 'live' || /^streamed\b/i.test(age)
				? 'stream'
				: 'video';

	return {
		...video,
		type,
		author: video.author || owner.author,
		authorId: video.authorId || owner.authorId,
		authorUrl: `/channel/${video.authorId || owner.authorId}`,
		publishedText: age,
		published: secondsAgo === null ? 0 : Math.floor(Date.now() / 1000) - secondsAgo,
		viewCount: Number.isNaN(viewCount) ? 0 : viewCount,
		viewCountText: Number.isNaN(viewCount) ? views : cleanNumber(viewCount)
	};
}

function playlistPage(
	playlist: YT.Playlist,
	owner: Owner,
	kind: VideoKind | null
): { items: Video[]; next: Pager | null } {
	return {
		items: playlist.videos
			.map((node) => toUpload(node, owner, kind))
			.filter((video): video is Video => video !== null),
		next: playlist.has_continuation
			? async () => playlistPage(await playlist.getContinuation(), owner, kind)
			: null
	};
}

/**
 * A playlist of uploads a page at a time. A channel with nothing of a kind has
 * no playlist of it at all, which is an empty listing rather than an error.
 */
function playlistPager(playlistId: string, owner: Owner, kind: VideoKind | null): Pager {
	return async () => {
		let playlist: YT.Playlist;
		try {
			playlist = await (await getInnertube()).getPlaylist(playlistId);
		} catch {
			return { items: [], next: null };
		}

		return playlistPage(playlist, owner, kind);
	};
}

/**
 * Every upload, newest first, each marked with the kind it is.
 *
 * A past stream says so in its date. A short in this playlist looks like any
 * other video, so the channel's shorts playlist is read alongside it: both are
 * newest first, so once this one has passed the last short read so far, the
 * next page of shorts is read before anything else is called a video.
 */
function allUploads(channelId: string, owner: Owner): Pager {
	const shorts = new Set<string>();
	const passed = new Set<string>();
	let nextShorts: Pager | null = playlistPager(NEWEST.shorts + channelId, owner, 'shorts');
	let lastShort: string | null = null;
	let readShorts = false;

	async function isShort(videoId: string): Promise<boolean> {
		while (nextShorts && (!readShorts || (lastShort !== null && passed.has(lastShort)))) {
			const page = await nextShorts();
			readShorts = true;
			page.items.forEach((short) => shorts.add(short.videoId));
			if (page.items.length) lastShort = page.items[page.items.length - 1].videoId;
			nextShorts = page.next;
		}

		passed.add(videoId);
		return shorts.has(videoId);
	}

	const marked =
		(pager: Pager): Pager =>
		async () => {
			const { items, next } = await pager();

			const videos: Video[] = [];
			for (const video of items) {
				if (video.type === 'video' && (await isShort(video.videoId))) {
					videos.push({ ...video, type: 'shortVideo' });
				} else {
					passed.add(video.videoId);
					videos.push(video);
				}
			}

			return { items: videos, next: next ? marked(next) : null };
		};

	return marked(playlistPager(ALL_UPLOADS + channelId, owner, null));
}

/**
 * A channel's uploads of the kinds asked for - all of them when none are - in
 * the order asked for.
 */
export async function getChannelUploadsYTjs(
	channelId: string,
	kinds: VideoKind[],
	sort: UploadsSort
) {
	const channel = await getChannelCached(channelId);
	const authorId = channel.metadata.external_id ?? channelId;
	const owner: Owner = { author: channel.metadata.title ?? '', authorId };
	const id = authorId.replace(/^UC/, '');

	const wanted: VideoKind[] = kinds.length ? kinds : ['videos', 'shorts', 'live'];

	let pager: Pager;
	if (wanted.length === 1) {
		const kind = wanted[0];
		pager = playlistPager((sort === 'popular' ? POPULAR : NEWEST)[kind] + id, owner, kind);
	} else if (sort === 'popular') {
		// Every entry of these says how often it was watched, shorts included,
		// so they merge on that.
		pager = mergePagers(
			wanted.map((kind) => playlistPager(POPULAR[kind] + id, owner, kind)),
			popularKey
		);
	} else {
		// A short in its own playlist carries no date to merge on, so newest
		// first is the playlist of everything, less what was not asked for.
		const everything = allUploads(id, owner);
		pager =
			wanted.length === 3
				? everything
				: filterPager(everything, (video) =>
						wanted.includes(
							video.type === 'shortVideo' ? 'shorts' : video.type === 'stream' ? 'live' : 'videos'
						)
					);
	}

	return asChannelContent(pager);
}

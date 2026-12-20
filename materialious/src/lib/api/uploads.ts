import type { ChannelContentVideos, Video } from './model';

/**
 * One page of a listing and the way to the next, or null at the end.
 *
 * Channel listings come from more than one place - a tab, a playlist, several
 * of them merged - and this is the one shape they are all turned into.
 */
export type Pager = () => Promise<{ items: Video[]; next: Pager | null }>;

export type UploadsSort = 'newest' | 'popular';

/** How many items one page of a merged listing hands out. */
const PAGE_SIZE = 60;

/** When it went up, for putting newest first. Anything undated sorts last. */
export function newestKey(video: Video): number {
	return video.published > 0 ? video.published : Number.NEGATIVE_INFINITY;
}

/** How often it was watched, for putting the most watched first. */
export function popularKey(video: Video): number {
	return video.viewCount ?? 0;
}

/**
 * Several listings that are each in order already, as one listing in the same
 * order.
 *
 * Each is read a page at a time and only when it runs dry, so the first page
 * of the merge costs one request per listing and the rest cost what they use.
 */
export function mergePagers(pagers: Pager[], key: (video: Video) => number): Pager {
	if (pagers.length === 1) return pagers[0];

	const sources = pagers.map((pager) => ({ buffer: [] as Video[], next: pager as Pager | null }));
	const seen = new Set<string>();

	const page: Pager = async () => {
		const items: Video[] = [];

		while (items.length < PAGE_SIZE) {
			// A listing is asked for more only when it has nothing left in hand,
			// and all of those at once rather than one after another.
			await Promise.all(
				sources.map(async (source) => {
					while (source.buffer.length === 0 && source.next) {
						const answer = await source.next();
						source.buffer.push(...answer.items);
						source.next = answer.next;
					}
				})
			);

			let best: (typeof sources)[number] | undefined;
			for (const source of sources) {
				if (source.buffer.length === 0) continue;
				if (!best || key(source.buffer[0]) > key(best.buffer[0])) best = source;
			}

			if (!best) break;

			const video = best.buffer.shift() as Video;
			if (seen.has(video.videoId)) continue;
			seen.add(video.videoId);
			items.push(video);
		}

		const more = sources.some((source) => source.buffer.length > 0 || source.next);

		return { items, next: more ? page : null };
	};

	return page;
}

/**
 * A listing with only some of what it holds let through.
 *
 * A page that lets nothing through would end the scrolling early, so up to a
 * few pages are read until something does.
 */
export function filterPager(pager: Pager, keep: (video: Video) => boolean, minimum = 12): Pager {
	return async () => {
		const items: Video[] = [];
		let next: Pager | null = pager;

		for (let read = 0; next && read < 5 && items.length < minimum; read += 1) {
			const answer = await next();
			items.push(...answer.items.filter(keep));
			next = answer.next;
		}

		return { items, next: next ? filterPager(next, keep, minimum) : null };
	};
}

/** A listing, as the channel page reads one. */
export async function asChannelContent(pager: Pager): Promise<ChannelContentVideos> {
	const { items, next } = await pager();

	return {
		videos: items,
		continuation: next ? 'more' : undefined,
		getContinuation: next ? () => asChannelContent(next) : undefined
	};
}

/** What a channel's cached listing of uploads is kept under. */
export function uploadsKey(kinds: string[], sort: UploadsSort): string {
	return `uploads:${sort}:${kinds.join(',')}`;
}

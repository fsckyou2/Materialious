import { writable } from 'svelte/store';
import type { FeedItem } from './feed';

/** What a listing can be narrowed down to. */
export type VideoKind = 'videos' | 'shorts' | 'live';

export const VIDEO_KINDS: VideoKind[] = ['videos', 'shorts', 'live'];

/**
 * Which of a video's kinds an item is. A short is one YouTube serves as a
 * short; live is a stream, on now or ended; everything else is a video.
 */
export function videoKind(item: FeedItem): VideoKind | null {
	if (!('type' in item)) return null;

	if (item.type === 'shortVideo') return 'shorts';
	if (item.type === 'stream' || ('liveNow' in item && item.liveNow === true)) return 'live';
	if (item.type === 'video') return 'videos';

	return null;
}

/**
 * Whether an item is one of the kinds asked for. Asking for none is asking for
 * all of them, and anything that is not a video at all is left alone.
 */
export function isOfKinds(item: FeedItem, kinds: VideoKind[]): boolean {
	if (kinds.length === 0) return true;

	const kind = videoKind(item);
	return kind === null || kinds.includes(kind);
}

/**
 * The kinds picked on the subscriptions page and on channel pages.
 *
 * Held for as long as the tab is open, so going to a video and back keeps
 * them, and empty - everything - each time the app is opened.
 */
export const subscriptionKindsStore = writable<VideoKind[]>([]);
export const channelKindsStore = writable<VideoKind[]>([]);

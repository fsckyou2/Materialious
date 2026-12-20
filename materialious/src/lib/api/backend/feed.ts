import { rawMasterKeyStore } from '$lib/store';
import { isOwnBackend } from '$lib/shared';
import { get } from 'svelte/store';
import type { Feed, Video } from '../model';
import { thumbnailsForVideoId } from '../thumbnails';
import { getSubscriptionsBackend } from './subscriptions';

export type InstanceFeedOptions = {
	/**
	 * Has the instance fetch again any channel older than this, for somebody
	 * who asked for a refresh. It answers partial until it has.
	 */
	freshWithinSeconds?: number;
	/**
	 * Asks about the same channels as last time rather than reading the
	 * subscriptions again: for going back for the rest of an answer, a few
	 * seconds after the first, where the list has not changed.
	 */
	sameChannels?: boolean;
};

/** The channels the last feed was asked for. */
let lastChannelIds: string[] | undefined;

/**
 * The subscription feed, built by the instance rather than by this browser.
 *
 * The older way is a YouTube RSS feed per channel, fetched here, kept in
 * IndexedDB and refreshed on a cooldown measured in hours - so a feed is as
 * fresh as whenever each channel last came up in the rotation, and says nothing
 * about a video's length or whether it is live, because RSS does not carry
 * either. A television has none of that machinery and asks the instance for a
 * merged feed instead, which is faster and more current, so the browser may as
 * well ask the same question.
 *
 * Which channels to gather still comes from here: the instance holds
 * subscriptions encrypted and cannot read them.
 *
 * @returns the feed, or null when this browser should fall back to the old way
 * - no instance of our own, no account key to decrypt subscriptions with, or an
 * instance that could not answer.
 */
export async function getFeedFromInstance(
	maxResults: number,
	page: number,
	options: InstanceFeedOptions = {}
): Promise<Feed | null> {
	if (!isOwnBackend()?.internalAuth) return null;
	if (!get(rawMasterKeyStore)) return null;

	const channelIds =
		(options.sameChannels ? lastChannelIds : undefined) ??
		(await getSubscriptionsBackend()).map((subscription) => subscription.channelId).filter(Boolean);

	lastChannelIds = channelIds;

	if (channelIds.length === 0) return null;

	const ask = () =>
		fetch('/api/browse/feed', {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				channelIds,
				// Shorts and past streams too: the page filters them itself.
				kind: 'all',
				offset: Math.max(0, (page - 1) * maxResults),
				limit: maxResults,
				freshWithinSeconds: options.freshWithinSeconds
			})
		});

	let response: Response;
	try {
		response = await ask();
	} catch {
		return null;
	}

	if (!response.ok) return null;

	const answered = (await response.json()) as {
		videos?: InstanceVideo[];
		partial?: boolean;
	};

	return {
		notifications: [],
		videos: (answered.videos ?? []).map(toVideo),
		partial: answered.partial === true
	};
}

/** One video, as the instance's browse endpoints describe it. */
type InstanceVideo = {
	videoId: string;
	title: string;
	author: string;
	authorId: string;
	lengthSeconds: number;
	viewCountText: string;
	type: Video['type'];
	publishedText: string;
	publishedSecondsAgo: number | null;
	thumbnail: string | null;
	liveNow: boolean;
	collaboration?: boolean;
};

function toVideo(video: InstanceVideo): Video {
	const now = Math.floor(Date.now() / 1000);

	return {
		type: video.type,
		videoId: video.videoId,
		title: video.title,
		// One picture, already chosen, at the size YouTube serves it. A feed item
		// in a shape the instance could not read the image out of still has one
		// under its own id.
		videoThumbnails: video.thumbnail
			? [{ url: video.thumbnail, width: 720, height: 404 }]
			: thumbnailsForVideoId(video.videoId),
		author: video.author,
		authorId: video.authorId,
		authorUrl: video.authorId ? `/channel/${video.authorId}` : '',
		authorVerified: false,
		lengthSeconds: video.lengthSeconds,
		viewCountText: video.viewCountText,
		description: '',
		descriptionHtml: '',
		// Feeds carry an age in words, so this is that read back out. A video
		// whose age could not be read leaves this at zero rather than taking the
		// current time: the thumbnail prefers this over the wording when it is
		// set, so standing in the present moment for "unknown" puts every such
		// video a few seconds old, and ages it as the page sits open.
		published: video.publishedSecondsAgo === null ? 0 : now - video.publishedSecondsAgo,
		publishedText: video.publishedText,
		liveNow: video.liveNow,
		collaboration: video.collaboration === true,
		premium: false,
		isUpcoming: false
	};
}

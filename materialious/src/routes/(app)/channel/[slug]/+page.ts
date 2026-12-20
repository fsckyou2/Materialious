import { getChannel, getChannelUploads } from '$lib/api/index';
import type { ChannelContentVideos } from '$lib/api/model';
import { uploadsKey } from '$lib/api/uploads';
import { watchForStall } from '$lib/diagnostics/stallWatch';
import { channelCacheStore } from '$lib/store';
import { channelKindsStore } from '$lib/videoKind';
import { error } from '@sveltejs/kit';
import { get } from 'svelte/store';

export function load({ params }) {
	// Coming back to a channel shows what was there, scrolled where it was.
	if (params.slug in get(channelCacheStore)) return;

	const detailsSettled = watchForStall({ phase: 'channel', id: params.slug });

	return {
		streamed: {
			details: (async () => {
				let channel;

				try {
					channel = await getChannel(params.slug);
				} catch (errorMessage: any) {
					detailsSettled();
					error(500, errorMessage);
				}

				const kinds = get(channelKindsStore);
				let uploads: ChannelContentVideos;
				try {
					uploads = await getChannelUploads(params.slug, kinds, 'newest');
				} catch {
					// The channel is still worth showing; the page asks again for
					// its uploads when the filters change.
					uploads = { videos: [] };
				}

				detailsSettled();

				channelCacheStore.set({
					...get(channelCacheStore),
					[params.slug]: {
						channel: channel,
						displayContent: { [uploadsKey(kinds, 'newest')]: uploads }
					}
				});
			})()
		}
	};
}

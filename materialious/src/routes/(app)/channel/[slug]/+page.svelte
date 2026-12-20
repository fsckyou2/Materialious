<script lang="ts">
	import { getChannelContent, getChannelUploads, searchChannelContent } from '$lib/api';
	import type { ChannelContent, ChannelContentVideos } from '$lib/api/model';
	import { uploadsKey, type UploadsSort } from '$lib/api/uploads';
	import PageLoading from '$lib/components/PageLoading.svelte';
	import { proxyGoogleImage } from '$lib/images';
	import { cleanNumber } from '$lib/numbers';
	import { channelCacheStore, isAndroidTvStore } from '$lib/store';
	import { _ } from '$lib/i18n';
	import InfiniteLoading, { type InfiniteEvent } from 'svelte-infinite-loading';
	import ItemsList from '$lib/components/layout/ItemsList.svelte';
	import Author from '$lib/components/Author.svelte';
	import { page } from '$app/state';
	import { isYTBackend } from '$lib/misc';
	import Share from '$lib/components/Share.svelte';
	import { resolve } from '$app/paths';
	import VideoKindFilter from '$lib/components/VideoKindFilter.svelte';
	import { channelKindsStore, type VideoKind } from '$lib/videoKind';
	import { get } from 'svelte/store';
	import { untrack } from 'svelte';

	// Videos, shorts and streams are one tab, narrowed by the filters above it;
	// playlists are the other.
	let tab: 'uploads' | 'playlists' = $state('uploads');

	// Oldest first went when YouTube took the sort off channels' tabs: what is
	// left is what the channel's own lists of uploads come in.
	let sortBy: UploadsSort = $state('newest');
	const sortByOptions: UploadsSort[] = ['newest', 'popular'];

	let showSearch: boolean = $state(false);
	let channelSearch: string = $state('');

	// Not deeply reactive: it carries the function that reads the next page,
	// and is replaced whole rather than changed in place.
	let displayContent: ChannelContent | undefined = $state.raw(undefined);

	let channelSearchDebounce: ReturnType<typeof setTimeout>;

	/** Which load is the latest, so an older one that answers late is ignored. */
	let request = 0;

	/** Changes with each new listing, so the scroller starts over for it. */
	let listing = $state(0);

	function remember(slug: string, key: string, content: ChannelContent) {
		channelCacheStore.update((cache) =>
			cache[slug]
				? {
						...cache,
						[slug]: {
							...cache[slug],
							displayContent: { ...cache[slug].displayContent, [key]: content }
						}
					}
				: cache
		);
	}

	async function showUploads() {
		const slug = page.params.slug;
		const cached = get(channelCacheStore)[slug];
		if (!cached) return;

		tab = 'uploads';
		const kinds = get(channelKindsStore);
		const key = uploadsKey(kinds, sortBy);

		const mine = ++request;
		listing++;

		if (cached.displayContent[key]) {
			displayContent = cached.displayContent[key];
			return;
		}

		displayContent = undefined;

		let content: ChannelContentVideos;
		try {
			content = await getChannelUploads(slug, kinds, sortBy);
		} catch {
			content = { videos: [] };
		}

		remember(slug, key, content);
		if (mine === request && slug === page.params.slug) displayContent = content;
	}

	async function showPlaylists() {
		const slug = page.params.slug;
		tab = 'playlists';

		const mine = ++request;
		listing++;
		displayContent = undefined;

		const content = await getChannelContent(slug, { type: 'playlists' });
		if (mine === request && slug === page.params.slug) displayContent = content;
	}

	function changeKinds(kinds: VideoKind[]) {
		channelKindsStore.set(kinds);
		showUploads();
	}

	function changeSort(sort: UploadsSort) {
		sortBy = sort;
		showUploads();
	}

	// Each channel opens on its uploads, once its details have arrived.
	let shownFor: string | undefined;
	$effect(() => {
		const slug = page.params.slug;
		if (!$channelCacheStore[slug] || shownFor === slug) return;

		shownFor = slug;
		untrack(() => showUploads());
	});

	async function searchChannel() {
		if (channelSearchDebounce) clearTimeout(channelSearchDebounce);

		if (channelSearch.trim() === '') {
			showUploads();
			return;
		}

		channelSearchDebounce = setTimeout(async () => {
			const mine = ++request;
			const videos = await searchChannelContent(page.params.slug, channelSearch);
			if (mine !== request) return;
			listing++;
			displayContent = { videos };
		}, 200);
	}

	async function loadMore(event: InfiniteEvent) {
		const shown = displayContent;
		if (typeof shown === 'undefined') return;

		const slug = page.params.slug;
		const mine = request;

		let more: ChannelContent;
		if (shown.getContinuation) {
			more = await shown.getContinuation();
		} else if (tab === 'playlists' && shown.continuation) {
			more = await getChannelContent(slug, { type: 'playlists', continuation: shown.continuation });
			// Invidious hands the same token back at the end.
			if (more.continuation === shown.continuation) more.continuation = undefined;
		} else {
			event.detail.complete();
			return;
		}

		// Something else was asked for while this page was on its way.
		if (mine !== request || displayContent !== shown) return;

		let next: ChannelContent;
		if ('videos' in shown && 'videos' in more) {
			next = {
				videos: [...shown.videos, ...more.videos],
				continuation: more.continuation,
				getContinuation: more.getContinuation
			};
		} else if ('playlists' in shown && 'playlists' in more) {
			next = {
				playlists: [...shown.playlists, ...more.playlists],
				continuation: more.continuation,
				getContinuation: more.getContinuation
			};
		} else {
			event.detail.complete();
			return;
		}

		displayContent = next;

		// Kept with the channel, so coming back to it picks up where it was
		// rather than from a first page whose next page has already been read.
		if (tab === 'uploads' && channelSearch.trim() === '') {
			remember(slug, uploadsKey(get(channelKindsStore), sortBy), next);
		}

		if (next.getContinuation || (tab === 'playlists' && next.continuation)) {
			event.detail.loaded();
		} else {
			event.detail.complete();
		}
	}

	let bannerSrc = $derived(
		proxyGoogleImage($channelCacheStore[page.params.slug]?.channel?.authorBanners?.[0]?.url ?? '')
	);

	let channelTabs = $derived($channelCacheStore[page.params.slug]?.channel.tabs ?? []);
	let hasUploads = $derived(
		channelTabs.length === 0 ||
			channelTabs.some((name) => name === 'videos' || name === 'shorts' || name === 'streams')
	);
</script>

{#if $channelCacheStore[page.params.slug]}
	<div class="padding">
		<img src={bannerSrc} width="100%" alt="Channel banner" />
		<div class="description">
			<div>
				<Author
					channel={{
						...$channelCacheStore[page.params.slug].channel,
						subCountText: cleanNumber($channelCacheStore[page.params.slug].channel.subCount)
					}}
				/>
				<p style="width: 60vw;max-height: 150px;overflow: scroll;">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -->
					{@html $channelCacheStore[page.params.slug].channel.description}
				</p>
			</div>
			{#if !$isAndroidTvStore}
				<Share
					iconOnly={false}
					shares={[
						{
							type: 'materialious',
							path: resolve('/channel/[channelId]', {
								channelId: page.params.slug
							})
						},
						{
							type: 'youtube',
							path: `/channel/${page.params.slug}`
						},
						{
							type: 'invidious',
							path: `/channel/${page.params.slug}`
						},
						{
							type: 'invidious redirect',
							path: `/channel/${page.params.slug}`
						}
					]}
				/>
			{/if}
		</div>

		<div class="tabs left-align scroll">
			{#if hasUploads}
				<a class:active={tab === 'uploads'} onclick={() => showUploads()} href="#video">
					<i>movie</i>
					<span>{$_('videoTabs.videos')}</span>
				</a>
			{/if}
			{#if channelTabs.includes('playlists')}
				<a class:active={tab === 'playlists'} onclick={() => showPlaylists()} href="#playlist">
					<i>playlist_add_check</i>
					<span>{$_('videoTabs.playlists')}</span>
				</a>
			{/if}
		</div>

		{#if tab === 'uploads'}
			<div class="space"></div>
			<nav class="wrap">
				<VideoKindFilter kinds={$channelKindsStore} onchange={changeKinds} />
				<div class="max"></div>
				<nav class="group">
					{#each sortByOptions as sortingOption (sortingOption)}
						<button
							class="no-round"
							onclick={() => changeSort(sortingOption)}
							class:active={sortBy === sortingOption}>{$_(sortingOption)}</button
						>
					{/each}
				</nav>
				{#if !isYTBackend()}
					{#if showSearch}
						<div class="field suffix prefix small no-margin surface-variant">
							<i class="front">search</i><input
								bind:value={channelSearch}
								oninput={searchChannel}
								type="text"
								placeholder={$_('searchPlaceholder')}
							/>
						</div>
					{:else}
						<button onclick={() => (showSearch = true)}><i>search</i></button>
					{/if}
				{/if}
			</nav>
		{/if}
	</div>
{/if}

{#if displayContent}
	{#if 'videos' in displayContent}
		<ItemsList items={displayContent.videos} />
	{:else}
		<ItemsList items={displayContent.playlists} />
	{/if}
	<InfiniteLoading identifier={listing} on:infinite={loadMore} />
{:else}
	<PageLoading />
{/if}

<style>
	.description {
		display: flex;
		padding: 1em 0;
		justify-content: center;
	}

	@media screen and (max-width: 1350px) {
		.description {
			flex-direction: column;
			align-items: flex-start;
		}
	}

	.tabs {
		text-transform: capitalize;
	}
</style>

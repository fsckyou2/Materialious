<script lang="ts">
	import { getFeed } from '$lib/api/index';
	import type { PlaylistPageVideo, Video, VideoBase } from '$lib/api/model';
	import { feedCacheStore, feedLoadingStore } from '$lib/store';
	import {
		addToSubscriptionFeed,
		feedRefreshingStore,
		refreshSubscriptionFeed,
		refreshWhenSeenAgain
	} from '$lib/subscriptionFeed';
	import { onMount } from 'svelte';
	import InfiniteLoading, { type InfiniteEvent } from 'svelte-infinite-loading';
	import ItemsList from '$lib/components/layout/ItemsList.svelte';
	import { resolve } from '$app/paths';
	import { _ } from '$lib/i18n';
	import PageLoading from '$lib/components/PageLoading.svelte';
	import VideoKindFilter from '$lib/components/VideoKindFilter.svelte';
	import { isOfKinds, subscriptionKindsStore } from '$lib/videoKind';

	let currentPage = 1;

	// A feed left open in a background tab catches up when it is looked at.
	onMount(refreshWhenSeenAgain);
	let videos: (VideoBase | Video | PlaylistPageVideo)[] = $derived(
		($feedCacheStore.subscription ?? []).filter((video) =>
			isOfKinds(video, $subscriptionKindsStore)
		)
	);

	async function loadMore(event: InfiniteEvent) {
		currentPage++;

		const feed = await getFeed(100, currentPage);
		if (feed.videos.length === 0) {
			event.detail.complete();
			return;
		}

		// Folded in and put back in order, rather than stacked on the end: a
		// further page is mostly older than what is showing but not entirely,
		// and the two orders have to be one order.
		await addToSubscriptionFeed([...feed.videos, ...feed.notifications]);
		event.detail.loaded();
	}
</script>

<nav class="wrap">
	<VideoKindFilter
		kinds={$subscriptionKindsStore}
		onchange={(kinds) => subscriptionKindsStore.set(kinds)}
	/>
	<div class="max"></div>
	<!-- Fetches every channel again rather than serving what the instance holds,
	     for somebody who knows a video has just gone up. -->
	<button
		class="surface-container-highest"
		disabled={$feedRefreshingStore}
		onclick={() => refreshSubscriptionFeed({ fresh: true }).catch(() => {})}
	>
		{#if $feedRefreshingStore}
			<progress class="circle small"></progress>
		{:else}
			<i>refresh</i>
		{/if}
		<span>{$_('subscriptions.refresh')}</span>
	</button>
	<a class="button surface-container-highest" href={resolve('/subscriptions/manage', {})}>
		{$_('subscriptions.manageSubscriptions')}
	</a>
</nav>
<div class="space"></div>

{#if !$feedLoadingStore}
	<ItemsList items={videos ?? []} />
	<InfiniteLoading on:infinite={loadMore} />
{:else}
	<PageLoading />
{/if}

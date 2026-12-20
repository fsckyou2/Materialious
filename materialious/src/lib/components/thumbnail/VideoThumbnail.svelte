<script lang="ts">
	import { resolve } from '$app/paths';
	import { getBestThumbnail } from '$lib/images';
	import { letterCase } from '$lib/letterCasing';
	import { cleanNumber, videoLength } from '$lib/numbers';
	import { onDestroy, onMount } from 'svelte';
	import { _ } from '$lib/i18n';
	import { get } from 'svelte/store';

	import {
		deArrowEnabledStore,
		filterContentListStore,
		filterContentUrlAutoUpdateStore,
		isAndroidTvStore,
		playerState
	} from '$lib/store';
	import { relativeTimestamp } from '$lib/time';
	import { queueGetWatchHistory } from '$lib/api/historyPool';
	import { getDeArrow, getThumbnailDeArrow } from '$lib/api/dearrow';
	import AuthorAvatar from '../AuthorAvatar.svelte';
	import Share from '../Share.svelte';
	import PlaylistManager from '../PlaylistManager.svelte';
	import { deleteWatchHistoryItem, saveWatchHistory } from '$lib/api';
	import type { ThumbnailVideo } from '$lib/thumbnail';
	import { truncate } from '$lib/misc';
	import { thumbnailCandidates } from '$lib/api/thumbnails';
	import { ThumbnailLoader } from './thumbnailLoader.svelte';

	interface Props {
		video: ThumbnailVideo;
		playlistId?: string;
		sideways?: boolean;
	}

	let { video = $bindable(), playlistId = '', sideways = $bindable(false) }: Props = $props();

	/**
	 * Being streamed right now. Invidious says so as `liveVideo`, which it also
	 * sets on a stream that has ended and has a length; this instance's own
	 * feed says `liveNow`, and only of one that is on.
	 */
	let streamingNow = $derived(
		('liveNow' in video && video.liveNow === true) ||
			('liveVideo' in video && video.liveVideo === true && video.lengthSeconds === 0)
	);

	function getRelativePublished() {
		if (!('published' in video)) return '';
		return video.published && video.published !== 0
			? relativeTimestamp(
					typeof video.published === 'string'
						? new Date(video.published).getTime()
						: video.published * 1000,
					false
				)
			: video.publishedText;
	}

	const watchPath = resolve(`/${get(isAndroidTvStore) ? 'tv' : 'watch'}/[videoId]`, {
		videoId: video.videoId
	});
	const watchUrl = new URL(`${location.origin}${watchPath}`);

	if (playlistId !== '') {
		watchUrl.searchParams.set('playlist', playlistId);
	}

	let progress: string | undefined = $state();

	const originalThumbnailSrc =
		'thumbnail' in video ? video.thumbnail : getBestThumbnail(video.videoThumbnails, 9999, 9999);

	// DeArrow's picture goes in front of the one the video came with, which stays
	// behind it in case the replacement does not load.
	let deArrowThumbnailSrc = $state('');

	if (get(deArrowEnabledStore)) {
		try {
			getDeArrow(video.videoId, { priority: 'low' }).then(async (deArrow) => {
				for (const title of deArrow.titles) {
					if (title.locked || title.votes > 0 || !title.original) {
						video = {
							...video,
							title: title.title.replace('>', '')
						};
						break;
					}
				}

				for (const thumbnail of deArrow.thumbnails) {
					if (
						thumbnail.timestamp !== null &&
						(thumbnail.locked || thumbnail.votes > 0 || !thumbnail.original)
					) {
						const replacement = await getThumbnailDeArrow(video.videoId, thumbnail.timestamp, {
							priority: 'low'
						});

						// Nothing to show means the video keeps the thumbnail it came with.
						if (replacement) {
							deArrowThumbnailSrc = replacement;
							thumbnailImage.reset();
						}

						break;
					}
				}
			});
		} catch {
			// Continue regardless of error
		}
	}

	let thumbnailHeight = $state(0);
	let thumbnailWidth = $state(0);
	let thumbnailImageElement: HTMLImageElement | undefined = $state();
	let thumbnailElement: HTMLElement | undefined = $state();

	const thumbnailImage = new ThumbnailLoader(() =>
		[deArrowThumbnailSrc, ...thumbnailCandidates(originalThumbnailSrc, video.videoId)].filter(
			Boolean
		)
	);

	function onThumbnailLoad(event: Event) {
		thumbnailImage.onload(event);

		if (thumbnailImageElement) {
			thumbnailHeight = thumbnailImageElement.naturalHeight;
			thumbnailWidth = thumbnailImageElement.naturalWidth;
		}
	}

	let startedSideways = sideways === true;
	function disableSideways() {
		if (!startedSideways) return;

		if (window.innerWidth <= 1800) {
			sideways = false;
		} else sideways = true;
	}

	let thumbnailActionsVisible = $state(false);

	const observer = new IntersectionObserver(([entry]) => {
		if (!entry.isIntersecting) thumbnailActionsVisible = false;
	});

	onMount(async () => {
		// Check if sideways should be enabled or disabled.
		disableSideways();

		addEventListener('resize', disableSideways);

		queueGetWatchHistory(video.videoId).then(async (watchHistory) => {
			if (watchHistory) {
				progress = watchHistory.progress.toString();
			}
		});

		if (thumbnailElement) observer.observe(thumbnailElement);
	});

	onDestroy(() => {
		removeEventListener('resize', disableSideways);
		observer.disconnect();
		thumbnailImage.destroy();
	});

	function onVideoSelected() {
		playerState.set(undefined);
	}
</script>

<div
	class:sideways-root={sideways}
	class:use-flex-column={!sideways}
	bind:this={thumbnailElement}
	tabindex="0"
	role="button"
	onmouseleave={() => (thumbnailActionsVisible = false)}
>
	{#if thumbnailActionsVisible}
		<menu class="active root-menu" onmouseleave={() => (thumbnailActionsVisible = false)}>
			<li>
				<Share
					shares={[
						{
							type: 'materialious',
							path: resolve('/watch/[videoId]', { videoId: video.videoId })
						},
						{
							type: 'invidious',
							path: `/watch?v=${video.videoId}`
						},
						{
							type: 'invidious redirect',
							path: `/watch?v=${video.videoId}`
						},
						{
							type: 'youtube',
							path: `/watch?v=${video.videoId}`
						}
					]}
					classes="transparent max"
					menuClasses="max no-wrap"
					iconOnly={false}
					onShare={() => (thumbnailActionsVisible = false)}
				/>
			</li>
			<li>
				<button
					onclick={async () => {
						if (progress) {
							await deleteWatchHistoryItem(video.videoId);
							progress = undefined;
						} else {
							await saveWatchHistory(video, 1);
							progress = '0';
						}

						thumbnailActionsVisible = false;
					}}
					class="transparent max"
				>
					{#if progress}
						<i>visibility_off</i>
						<span>{$_('markAs.unwatched')}</span>
					{:else}
						<i>visibility</i>
						<span>{$_('markAs.watched')}</span>
					{/if}
				</button>
			</li>
			<li>
				<button class="transparent max">
					<i>disabled_visible</i>
					<span>
						{$_('layout.filter.addFilter')}
					</span>
					<menu class="max" data-ui="#hide-menu" id="hide-menu">
						{#if 'authorId' in video && video.authorId}
							{@const authorId = video.authorId}
							<li
								onclick={() => {
									$filterContentListStore?.push({
										type: 'video',
										conditions: [
											{
												field: 'authorId',
												operator: 'equals',
												values: [authorId],
												note: $_('layout.filter.channelFiltered', { authorName: video.author })
											}
										]
									});
									filterContentListStore.set($filterContentListStore);
									filterContentUrlAutoUpdateStore.set(false);
									thumbnailActionsVisible = false;
								}}
								role="presentation"
								data-ui="#hide-menu"
								class="row"
							>
								{$_('hideAuthor')}
							</li>
						{/if}
						<li
							onclick={() => {
								$filterContentListStore?.push({
									type: 'video',
									conditions: [
										{
											field: 'videoId',
											operator: 'equals',
											values: [video.videoId],
											note: $_('layout.filter.videoFiltered', {
												videoTitle: video.title,
												authorName: video.author
											})
										}
									]
								});
								filterContentListStore.set($filterContentListStore);
								filterContentUrlAutoUpdateStore.set(false);
								thumbnailActionsVisible = false;
							}}
							role="presentation"
							data-ui="#hide-menu"
							class="row"
						>
							{$_('hideVideo')}
						</li>
					</menu>
				</button>
			</li>
			<li>
				<PlaylistManager
					mode="toggle"
					videoId={video.videoId}
					inline={true}
					buttonIcon="playlist_add"
					buttonText={$_('player.addToPlaylist')}
					buttonClasses="transparent max"
					menuClasses="max no-wrap"
					onComplete={() => (thumbnailActionsVisible = false)}
				/>
			</li>
		</menu>
	{/if}
	<div id="thumbnail-container">
		<!-- eslint-disable svelte/no-navigation-without-resolve -->
		<a
			tabindex="-1"
			class="wave thumbnail"
			href={watchUrl.toString()}
			data-sveltekit-preload-data="off"
			onclick={onVideoSelected}
		>
			<div class="thumbnail-image">
				<!-- A short's picture stands upright; it is shown whole inside a box
				     the shape of everything else's, over a blurred copy of itself,
				     so a short's card is no taller than a video's. -->
				<div class:crop={thumbnailHeight > thumbnailWidth}>
					{#if thumbnailHeight > thumbnailWidth && thumbnailImage.loaded}
						<img class="backdrop" src={thumbnailImage.src} alt="" aria-hidden="true" />
					{/if}
					{#key thumbnailImage.attempt}
						<img
							class="responsive"
							class:watched={progress}
							src={thumbnailImage.src}
							style:display={thumbnailImage.loaded ? 'block' : 'none'}
							onload={onThumbnailLoad}
							onerror={thumbnailImage.onerror}
							bind:this={thumbnailImageElement}
							alt="Thumbnail for video"
						/>
					{/key}
				</div>
				{#if !thumbnailImage.loaded}
					<div class="secondary-container responsive" style="height: 200px;"></div>
				{/if}

				{#if !$isAndroidTvStore}
					{#if progress}
						<button
							class="chip surface-container-highest"
							onclick={(e) => {
								e.stopPropagation();
								e.preventDefault();
								(async () => {
									await deleteWatchHistoryItem(video.videoId);
									progress = undefined;
									thumbnailActionsVisible = false;
								})();
							}}
						>
							<i>check</i>
						</button>
					{:else}
						<button
							class="chip surface-container-highest"
							onclick={(e) => {
								e.stopPropagation();
								e.preventDefault();
								(async () => {
									await saveWatchHistory(video, 1);
									progress = '0';
								})();
							}}
						>
							<i>visibility</i>
						</button>
					{/if}
					{#if 'promotedBy' in video && video.promotedBy === 'favourited'}
						<div
							class="chip primary"
							style="position: absolute; top: 8px; left: 8px; right: auto; z-index: 2;"
						>
							<i>star</i>
						</div>
					{/if}
				{/if}
			</div>
			{#if progress}
				<progress
					class="absolute right bottom"
					style="z-index: 1;"
					value={progress}
					max={video.lengthSeconds}
				></progress>
			{/if}
			<!-- How long it runs, in the corner; a stream that is on now has no
			     length yet and says it is live there instead. -->
			{#if streamingNow}
				<div class="absolute right bottom small-margin red white-text small-text thumbnail-corner">
					&nbsp;{$_('thumbnail.live')}&nbsp;
				</div>
			{:else if video.lengthSeconds > 0}
				<div
					class="absolute right bottom small-margin black white-text small-text thumbnail-corner"
				>
					&nbsp;{videoLength(video.lengthSeconds)}&nbsp;
				</div>
			{/if}
		</a>
	</div>

	<div class="thumbnail-details video-title" style="flex: 1;">
		<div class="video-title use-flex-column">
			<a
				tabindex="-1"
				style="padding-left: 1px;"
				class="video-title"
				data-sveltekit-preload-data="off"
				href={watchUrl.toString()}
				onclick={onVideoSelected}
			>
				<span class="bold" style="width: 100%;">{letterCase(video.title.trimEnd())}</span>
			</a>

			{#if !sideways}
				<div class="small-space"></div>
			{/if}

			<nav class="align-end no-margin">
				{#if !sideways}
					<AuthorAvatar
						author={video.author}
						authorId={'authorId' in video ? video.authorId : ''}
						videoId={video.videoId}
						collaboration={'collaboration' in video && video.collaboration === true}
					/>
				{/if}
				<div class="author-details" class:not-sideways={!sideways}>
					<nav style="justify-content: space-between;width: 100%;">
						<div>
							{#if 'authorId' in video && video.authorId}
								<a
									tabindex="-1"
									class:author={!sideways}
									href={resolve(`/channel/[authorId]`, { authorId: video.authorId })}
									data-sveltekit-preload-data="off"
									>{truncate(video.author, 20)}
								</a>
							{:else}
								<p>{truncate(video.author, 20)}</p>
							{/if}

							{#if !('publishedText' in video) && 'viewCountText' in video}
								<span>
									{video.viewCountText ?? cleanNumber(video.viewCount ?? 0)}
									{$_('views')}
								</span>
							{/if}

							{#if 'published' in video}
								{#if $isAndroidTvStore}
									<span>{video.viewCountText ?? cleanNumber(video.viewCount ?? 0)}</span>
									<span>{getRelativePublished()}</span>
								{:else}
									<span>
										{video.viewCountText ?? cleanNumber(video.viewCount ?? 0)}
										•
										{getRelativePublished()}
									</span>
								{/if}
							{/if}
						</div>
						{#if !sideways && !$isAndroidTvStore}
							<button
								onclick={() => (thumbnailActionsVisible = !thumbnailActionsVisible)}
								class="transparent circle"
							>
								<i>more_vert</i>
							</button>
						{/if}
					</nav>
				</div>
			</nav>
		</div>
	</div>
</div>

<style>
	.crop {
		position: relative;
		width: 100%;
		overflow: hidden;
	}

	.crop img {
		position: relative;
		width: 100%;
		height: 100%;
		object-fit: contain;
	}

	.crop {
		aspect-ratio: 16 / 9;
		background: black;
	}

	.crop img.backdrop {
		position: absolute;
		inset: 0;
		object-fit: cover;
		filter: blur(16px) brightness(60%);
		transform: scale(1.2);
	}

	.use-flex-column {
		height: 100%;
		display: flex;
		flex-direction: column;
	}

	.thumbnail {
		width: 100%;
		overflow: hidden;
		display: inline-block;
	}

	.thumbnail img {
		object-fit: contain;
	}

	.sideways-root {
		height: 112px;
		display: flex;
		align-items: flex-start;
	}

	.sideways-root .thumbnail {
		width: 200px;
		flex-shrink: 0;
	}

	.sideways-root .thumbnail-details {
		flex: 1;
		min-width: 0;
		padding-right: 0.5em;
	}

	.sideways-root .video-title {
		overflow: hidden;
	}

	.author-details span,
	.author-details p,
	.author-details a {
		display: block;
		white-space: normal;
		word-wrap: break-word;
		line-height: 1.2;
		font-size: clamp(0.65rem, 2.5cqw + 0.33rem, 1.15rem);
		margin: 0;
	}

	.author-details {
		flex: 1;
		min-width: 0;
	}

	.video-title {
		word-wrap: break-word;
		overflow: hidden;
		border-radius: 0px;
		width: 100%;
	}

	.thumbnail-details {
		display: flex;
		align-items: start;
		justify-content: start;
		padding: 0 1em 1em 1em;
		line-height: 1.5;
	}

	.thumbnail-image {
		position: relative;
	}

	.thumbnail-image .chip {
		position: absolute;
		top: 8px;
		right: 8px;
	}

	.watched {
		filter: brightness(40%);
	}

	.align-end {
		flex: 1;
		align-items: end;
	}

	.root-menu > li:hover {
		background-color: transparent;
	}

	.root-menu > li > button {
		padding: 0 1rem;
	}

	.sideways-root,
	.thumbnail-details {
		container-type: inline-size;
	}

	@media screen and (max-width: 1800px) {
		.sideways-root .thumbnail {
			width: 100%;
			max-height: 100%;
		}

		.align-end {
			align-items: center;
		}

		.sideways-root .thumbnail-details {
			display: none;
		}
	}
</style>

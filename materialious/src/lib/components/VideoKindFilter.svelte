<script lang="ts">
	import { _ } from '$lib/i18n';
	import { VIDEO_KINDS, type VideoKind } from '$lib/videoKind';

	interface Props {
		kinds: VideoKind[];
		onchange: (kinds: VideoKind[]) => void;
	}

	let { kinds, onchange }: Props = $props();

	const icons: Record<VideoKind, string> = {
		videos: 'movie',
		shorts: 'smartphone',
		live: 'stream'
	};

	const labels: Record<VideoKind, string> = {
		videos: 'videoTabs.videos',
		shorts: 'videoTabs.shorts',
		live: 'videoTabs.live'
	};

	function toggle(kind: VideoKind) {
		// Kept in the one order whatever order they were picked in, so the same
		// choice is always the same key.
		onchange(
			kinds.includes(kind)
				? kinds.filter((picked) => picked !== kind)
				: VIDEO_KINDS.filter((candidate) => candidate === kind || kinds.includes(candidate))
		);
	}
</script>

<nav class="wrap kind-filter">
	{#each VIDEO_KINDS as kind (kind)}
		<button
			class="chip"
			class:fill={kinds.includes(kind)}
			aria-pressed={kinds.includes(kind)}
			onclick={() => toggle(kind)}
		>
			<i>{kinds.includes(kind) ? 'check' : icons[kind]}</i>
			<span>{$_(labels[kind])}</span>
		</button>
	{/each}
</nav>

<style>
	.kind-filter {
		gap: 0.5rem;
	}
</style>

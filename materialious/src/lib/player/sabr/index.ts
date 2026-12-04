import type { VideoPlay } from '$lib/api/model';
import { SabrStreamingAdapter } from 'googlevideo/sabr-streaming-adapter';
import type shaka from 'shaka-player/dist/shaka-player.ui';
import { ShakaPlayerAdapter } from './ShakaPlayerAdapter';
import { Constants, YT } from 'youtubei.js';
import { buildSabrFormat } from 'googlevideo/utils';
import { isUnrestrictedPlatform } from '$lib/misc';
import { mintStreamingPoToken } from '$lib/api/youtubejs/video';

/**
 * How soon after one new token another may be asked for. YouTube says status 2
 * on every answer while a token is pending, several a second.
 */
const REMINT_EVERY_MS = 15_000;

/** New tokens asked for in one stream, at most. */
const REMINTS = 6;

/**
 * What the streaming side did lately - how it was set up, what a reload came
 * back with - for a report of a failure to say. Nothing in it identifies the
 * account or carries a token.
 */
const trace: { at: number; what: string; [detail: string]: unknown }[] = [];

function note(what: string, detail: Record<string, unknown> = {}): void {
	trace.push({ at: Math.round(performance.now()), what, ...detail });
	if (trace.length > 30) trace.shift();
}

export function sabrTrace(): typeof trace {
	return trace.slice();
}

export async function injectSabr(
	video: VideoPlay,
	player: shaka.Player
): Promise<SabrStreamingAdapter | null> {
	if (!video.ytjs || !isUnrestrictedPlatform()) return null;

	const playerAdapter = new ShakaPlayerAdapter();
	const sabrAdapter = new SabrStreamingAdapter({
		playerAdapter,
		clientInfo: {
			osName: video.ytjs.innertube.session.context.client.osName,
			osVersion: video.ytjs.innertube.session.context.client.osVersion,
			clientName: parseInt(
				Constants.CLIENT_NAME_IDS[
					video.ytjs.innertube.session.context.client
						.clientName as keyof typeof Constants.CLIENT_NAME_IDS
				]
			),
			clientVersion: video.ytjs.innertube.session.context.client.clientVersion
		}
	});

	trace.length = 0;
	note('start', {
		signedIn: video.ytjs.innertube.session.logged_in === true,
		playerToken: !!video.ytjs.playerPoToken
	});

	// This video's own token, not whichever video was loaded last.
	let streamingPoToken = video.ytjs.streamingPoToken ?? '';
	sabrAdapter.onMintPoToken(async () => streamingPoToken);

	// A token YouTube has not accepted ("attestation pending", status 2) gets
	// the stream a minute of video and then nothing; one it has refused
	// (status 3) gets nothing more. A new one, from a new challenge, is asked
	// for at once and sent with every request after it, as upstream and
	// googlevideo's own SabrStream do: kept to the one token instead, every
	// stream stopped at 1:00 from every address (2026-12-04).
	let remints = 0;
	let remintedAt = 0;
	let reminting = false;
	playerAdapter.onProtectionStatus = (status) => {
		if (status < 2 || reminting || remints >= REMINTS) return;
		if (Date.now() - remintedAt < REMINT_EVERY_MS) return;

		reminting = true;
		remints++;
		remintedAt = Date.now();
		note('remint', { status, remints });

		mintStreamingPoToken(video.videoId)
			.then((token) => {
				if (token) streamingPoToken = token;
			})
			.catch((error) => console.warn('Could not mint a new playback token:', error))
			.finally(() => {
				reminting = false;
			});
	};

	sabrAdapter.onReloadPlayerResponse(async (reloadContext) => {
		if (!video.ytjs) return;

		const ytjs = video.ytjs;

		const reload = async (poToken: string | undefined) => {
			const reloadedInfo = await ytjs.innertube.actions.execute('/player', {
				videoId: video.videoId,
				contentCheckOk: true,
				racyCheckOk: true,
				playbackContext: {
					contentPlaybackContext: {
						signatureTimestamp: ytjs.innertube.session.player?.signature_timestamp
					},
					reloadPlaybackContext: reloadContext
				},
				...(poToken ? { serviceIntegrityDimensions: { poToken } } : {})
			});

			const info = new YT.VideoInfo([reloadedInfo], ytjs.innertube.actions, ytjs.video.cpn);

			// A reload YouTube refused leaves nothing to stream with, and every
			// request after it fails the same way a refused token does.
			note('reload', {
				status: info.playability_status?.status ?? null,
				reason: info.playability_status?.reason ?? null,
				streamingUrl: !!info.streaming_data?.server_abr_streaming_url,
				config:
					!!info.player_config?.media_common_config.media_ustreamer_request_config
						?.video_playback_ustreamer_config,
				playerToken: !!poToken
			});

			return info;
		};

		// Asked again the way it was asked the first time; and if that comes
		// back with nothing to stream, once more the other way - with a token
		// bound to the video if it went without one, without if it went with.
		const streamingUrl = (info: YT.VideoInfo) => info.streaming_data?.server_abr_streaming_url;

		let parsedInfo = await reload(ytjs.playerPoToken);
		const otherWay = ytjs.playerPoToken ? undefined : ytjs.streamingPoToken;
		if (!streamingUrl(parsedInfo) && (ytjs.playerPoToken || otherWay)) {
			parsedInfo = await reload(otherWay);
		}

		// Nothing to stream with either way: the old address and configuration
		// are kept, which at least fails as it did, rather than throwing here.
		if (!streamingUrl(parsedInfo)) {
			note('reloadRefused');
			return;
		}

		sabrAdapter.setStreamingURL(
			await video.ytjs.innertube.session.player!.decipher(
				parsedInfo.streaming_data?.server_abr_streaming_url
			)
		);
		// The reloaded response's own configuration, not the one playback
		// started with: the server asked for a reload because that one no
		// longer applies, and every request sent with it afterwards is refused
		// as "sabr.malformed_config".
		sabrAdapter.setUstreamerConfig(
			parsedInfo.player_config?.media_common_config.media_ustreamer_request_config
				?.video_playback_ustreamer_config ??
				video.ytjs.video.player_config?.media_common_config.media_ustreamer_request_config
					?.video_playback_ustreamer_config
		);
	});

	// Matches the manifest selection in $lib/api/youtubejs/video.ts: live content
	// without a manifest of its own is played from the adaptive formats like any
	// other video, so it needs the SABR configuration below rather than skipping it.
	const liveManifestUrl =
		video.ytjs.video.streaming_data?.dash_manifest_url ||
		video.ytjs.video.streaming_data?.hls_manifest_url;

	const isLive = video.ytjs.video.basic_info.is_live && !!liveManifestUrl;
	const isPostLiveDVR =
		!!liveManifestUrl &&
		(!!video.ytjs.video.basic_info.is_post_live_dvr ||
			!!video.ytjs.video.basic_info.is_live_content);

	if (video.ytjs.video.streaming_data && !isPostLiveDVR && !isLive) {
		sabrAdapter.setStreamingURL(
			await video.ytjs.innertube.session.player!.decipher(
				video.ytjs.video.streaming_data?.server_abr_streaming_url
			)
		);
		sabrAdapter.setUstreamerConfig(
			video.ytjs.video.player_config?.media_common_config.media_ustreamer_request_config
				?.video_playback_ustreamer_config
		);
		sabrAdapter.setServerAbrFormats(
			video.ytjs.video.streaming_data.adaptive_formats.map(buildSabrFormat)
		);
	}

	sabrAdapter.attach(player);

	return sabrAdapter;
}

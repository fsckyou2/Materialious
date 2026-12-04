import {
	BROWSER_USER_AGENT,
	browserLikeFetch,
	egressNow,
	noteEgress,
	sameNetwork,
	serverSessionCache
} from '@materialious/shared/identity';
import { Innertube, Platform } from 'youtubei.js';
import type { Types } from 'youtubei.js';

Platform.shim.eval = async (data: Types.BuildScriptResult) => new Function(data.output)();

/**
 * A shared InnerTube session for browsing.
 *
 * Unlike playback this needs no PO token, so it costs nothing to keep one
 * around; minting a session per request would add seconds to every screen the
 * television draws.
 */
const SESSION_TTL_MS = 60 * 60 * 1000;

let cached: { innertube: Innertube; createdAt: number; egress?: string } | undefined;
let pending: Promise<Innertube> | undefined;

export async function getBrowseSession(): Promise<Innertube> {
	// Not one made at an address the server has since left.
	const egress = await egressNow();
	const moved = !!cached?.egress && !!egress && !sameNetwork(cached.egress, egress);

	if (cached && !moved && Date.now() - cached.createdAt < SESSION_TTL_MS) {
		return cached.innertube;
	}

	if (pending) return pending;

	pending = (async () => {
		const innertube = await Innertube.create({
			fetch: browserLikeFetch,
			cache: serverSessionCache(),
			user_agent: BROWSER_USER_AGENT
		});
		noteEgress(innertube);

		cached = { innertube, createdAt: Date.now(), egress };
		pending = undefined;

		return innertube;
	})();

	try {
		return await pending;
	} catch (error) {
		pending = undefined;
		throw error;
	}
}

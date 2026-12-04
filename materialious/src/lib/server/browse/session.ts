import {
	BROWSER_USER_AGENT,
	browserLikeFetch,
	noteEgress,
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

let cached: { innertube: Innertube; createdAt: number } | undefined;
let pending: Promise<Innertube> | undefined;

export async function getBrowseSession(): Promise<Innertube> {
	// Kept when the server moves address, as its visitor is: see
	// SERVER_SESSION_MAX_AGE_MS.
	if (cached && Date.now() - cached.createdAt < SESSION_TTL_MS) {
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

		cached = { innertube, createdAt: Date.now() };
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

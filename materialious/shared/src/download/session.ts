import { Innertube, Platform } from 'youtubei.js';
import type { Types } from 'youtubei.js';
import {
	BROWSER_USER_AGENT,
	browserLikeFetch,
	noteEgress,
	serverSessionCache
} from '../identity.js';
import { mintPoTokenInJSDOM } from '../jsdom.js';

const REQUEST_KEY = 'O43z0dpjhgX20SCx4KAo';

Platform.shim.eval = async (data: Types.BuildScriptResult) => new Function(data.output)();

/**
 * A session for streaming `videoId` from the server, with a token bound to it.
 * `fresh` mints that token from a new minter rather than the one kept: for
 * when YouTube has refused a stream played with the kept one's tokens.
 */
export async function getDownloadSession(videoId: string, fresh = false): Promise<Innertube> {
	let poToken: string | undefined;

	try {
		poToken = await mintPoTokenInJSDOM(REQUEST_KEY, videoId, fresh);
	} catch (err) {
		console.warn('Failed to mint PO token for download session:', err);
	}

	const innertube = await Innertube.create({
		fetch: browserLikeFetch,
		cache: serverSessionCache(),
		user_agent: BROWSER_USER_AGENT,
		...(poToken ? { po_token: poToken } : {})
	});
	noteEgress(innertube);

	return innertube;
}

import { BotGuardClient } from 'bgutils-js/botguard';
import { WebPoMinter } from 'bgutils-js/webpo';
import { buildURL, getHeaders, parseLooseJSON } from 'bgutils-js/utils';
import type { WebPoSignalOutput } from 'bgutils-js/shared-types';
import type { IRawResponse } from 'youtubei.js';
import { browserLikeFetch } from './identity.js';

export interface InnerTubeChallenge {
	ytConfig: string;
	challengeResponse: IRawResponse;
	interpreterJavascript: string;
}

/**
 * The BotGuard interpreter, by its URL. The URL changes with the script, so
 * one fetched is good for as long as YouTube names it.
 *
 * Only that is kept. The challenge itself - the program the interpreter runs -
 * is meant to be run once: upstream Materialious found tokens minted from a
 * kept one left "attestation pending" (stream protection status 2) and their
 * streams refused a minute in (Materialious/Materialious@9c66f5c5), which is
 * how every stream here went on 2026-12-04, when one was kept ten minutes.
 */
const interpreters = new Map<string, string>();
const INTERPRETERS_KEPT = 4;

async function fetchInterpreter(url: string): Promise<string> {
	const kept = interpreters.get(url);
	if (kept) return kept;

	const response = await browserLikeFetch(url);
	if (!response.ok) {
		throw new Error('Unable to fetch interpreter');
	}

	const interpreterJavascript = await response.text();
	if (!interpreterJavascript) {
		throw new Error('Could not load VM');
	}

	interpreters.set(url, interpreterJavascript);
	while (interpreters.size > INTERPRETERS_KEPT) {
		interpreters.delete(interpreters.keys().next().value!);
	}

	return interpreterJavascript;
}

/** A new BotGuard challenge from YouTube's page, for one token. */
export async function fetchInnerTubeChallenge(): Promise<InnerTubeChallenge> {
	const pageResponse = await browserLikeFetch('https://www.youtube.com/', {
		headers: {
			accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
		}
	});

	if (!pageResponse.ok) {
		throw new Error('Unable to fetch YouTube page');
	}

	const pageHtml = await pageResponse.text();

	const ytConfig = pageHtml.match(/ytcfg\.set\(({.+?})\);/s)?.[1];
	if (!ytConfig) {
		throw new Error('Could not find ytcfg in page HTML');
	}

	const initialAttestationData = pageHtml.match(/window\.ytAtN\(\s*({[\s\S]*?})\s*\)/);
	if (!initialAttestationData) {
		throw new Error('Could not find challenge in page HTML');
	}

	const initialAttestationDataJson = parseLooseJSON(initialAttestationData[1]);
	const challengeResponse = initialAttestationDataJson.R as IRawResponse;

	if (!challengeResponse.bgChallenge) {
		throw new Error('Could not get BotGuard challenge');
	}

	const interpreterUrl =
		challengeResponse.bgChallenge.interpreterUrl
			.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue;

	const interpreterJavascript = await fetchInterpreter(`https:${interpreterUrl}`);

	return { ytConfig, challengeResponse, interpreterJavascript };
}

export async function mintPoToken(
	requestKey: string,
	visitorData: string,
	challengeResponse: IRawResponse
): Promise<string> {
	const { minter } = await createPoMinter(requestKey, challengeResponse);
	return await minter.mintAsWebsafeString(decodeURIComponent(visitorData));
}

/** A minter for PO tokens, and what YouTube said of the integrity token behind it. */
export interface PoMinter {
	minter: WebPoMinter;
	integrityTokenLength: number;
	/** How long YouTube says the integrity token is good for, in seconds. */
	ttlSecs: number;
	/** How long before then to get a new one, in seconds. */
	refreshSecs: number;
}

/**
 * Runs a challenge, has YouTube judge it, and makes a minter from the
 * integrity token it gives - which mints a PO token for any binding, for as
 * long as that integrity token is good. Must be run with the interpreter's
 * browser globals in place.
 */
export async function createPoMinter(
	requestKey: string,
	challengeResponse: IRawResponse
): Promise<PoMinter> {
	if (!challengeResponse.bgChallenge) {
		throw new Error('Could not get BotGuard challenge');
	}

	const botGuardClient = await BotGuardClient.create({
		program: challengeResponse.bgChallenge.program,
		globalName: challengeResponse.bgChallenge.globalName,
		globalObject: globalThis
	});

	const webPoSignalOutput: WebPoSignalOutput = [];
	const botguardResponse = await botGuardClient.snapshot({ webPoSignalOutput });

	// Plain, with bgutils-js's own headers, unlike everything else sent to
	// YouTube. Sent as Chrome on the youtube.com page, the snapshot JSDOM took
	// is judged as Chrome's, fails, and every stream played with the token is
	// refused (STREAM_PROTECTION_STATUS 2) after its first minute (2026-11-01).
	const integrityTokenResponse = await fetch(buildURL('GenerateIT', true), {
		method: 'POST',
		headers: getHeaders(),
		body: JSON.stringify([requestKey, botguardResponse])
	});

	const integrityTokenJson = (await integrityTokenResponse.json()) as [
		string,
		number,
		number,
		string
	];

	const [integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken] =
		integrityTokenJson;

	if (!integrityToken) {
		throw new Error('Could not get integrity token');
	}

	// What kind of integrity token YouTube gave, never the token: some come
	// back that every stream played with is refused a minute in, reportedly
	// told apart by their length (Brainicism/bgutil-ytdlp-pot-provider#285).
	console.info(
		`[poToken] integrity token of ${integrityToken.length} characters,` +
			` good for ${estimatedTtlSecs} s, refresh at ${mintRefreshThreshold} s,` +
			` ${websafeFallbackToken ? 'with' : 'no'} fallback`
	);

	const minter = await WebPoMinter.create(
		{ integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken },
		webPoSignalOutput
	);

	return {
		minter,
		integrityTokenLength: integrityToken.length,
		ttlSecs: estimatedTtlSecs,
		refreshSecs: mintRefreshThreshold
	};
}

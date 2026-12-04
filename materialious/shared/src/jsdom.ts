import { JSDOM } from 'jsdom';

import { BROWSER_USER_AGENT } from './identity.js';
import { fetchInnerTubeChallenge, mintPoTokenAndSay, type MintedPoToken } from './poToken.js';

/**
 * Minting a PO token means running YouTube's BotGuard interpreter, and that
 * script expects a browser: it reads `window`, `document` and `location` off
 * the global object. There is one global object per process, so borrowing it
 * has to be done one caller at a time and handed back afterwards - a server
 * left with a `window` defined answers every later `typeof window` check as if
 * it were a browser, and a JSDOM window left open keeps its timers running.
 */
const BORROWED = ['window', 'document', 'location', 'origin', 'yt'] as const;

type Borrowed = { key: string; had: boolean; value: unknown };

function borrow(keys: readonly string[]): Borrowed[] {
	return keys.map((key) => ({
		key,
		had: Object.prototype.hasOwnProperty.call(globalThis, key),
		value: (globalThis as Record<string, unknown>)[key]
	}));
}

function giveBack(saved: Borrowed[]): void {
	for (const { key, had, value } of saved) {
		try {
			if (had) {
				(globalThis as Record<string, unknown>)[key] = value;
			} else {
				delete (globalThis as Record<string, unknown>)[key];
			}
		} catch {
			// A global someone else pinned down. Nothing useful to do about it.
		}
	}
}

/** One mint at a time, so two callers cannot fight over the globals. */
let queue: Promise<unknown> = Promise.resolve();

export function mintPoTokenInJSDOM(requestKey: string, visitorData: string): Promise<string> {
	const run = queue.then(
		() => mintGood(requestKey, visitorData),
		() => mintGood(requestKey, visitorData)
	);
	queue = run.catch(() => undefined);
	return run;
}

/**
 * Integrity tokens come in two lengths, and only the shorter is any good:
 * every stream played with a PO token minted from the longer is refused a
 * minute in. Here, 96 characters were refused and 92 played on, and eight in
 * ten mints gave 96 (2026-12-04); others have seen 92 refused and 88 play on
 * (Brainicism/bgutil-ytdlp-pot-provider#285). So which is which is not fixed
 * here, only that it is the shorter: a token is kept once it is the shortest
 * length this process has seen and a longer one has been seen too.
 */
const lengthsSeen = new Set<number>();

function isShortKind(length: number): boolean {
	const lengths = [...lengthsSeen];
	return length === Math.min(...lengths) && length < Math.max(...lengths);
}

/**
 * Mints tried for one token before settling for the shortest of them. Each
 * takes under half a second, and with eight in ten long, six had a quarter
 * of tokens settle for one (2026-12-04).
 */
const MINT_ATTEMPTS = 12;

async function mintGood(requestKey: string, visitorData: string): Promise<string> {
	let shortest: MintedPoToken | undefined;
	let lastError: unknown;

	for (let attempt = 1; attempt <= MINT_ATTEMPTS; attempt++) {
		let minted: MintedPoToken;
		try {
			minted = await mint(requestKey, visitorData);
		} catch (error) {
			lastError = error;
			continue;
		}

		lengthsSeen.add(minted.integrityTokenLength);
		if (isShortKind(minted.integrityTokenLength)) return minted.poToken;

		if (!shortest || minted.integrityTokenLength < shortest.integrityTokenLength) {
			shortest = minted;
		}
	}

	if (!shortest) throw lastError;

	console.warn(
		`[poToken] no short integrity token in ${MINT_ATTEMPTS} tries;` +
			` using one of ${shortest.integrityTokenLength} characters`
	);
	return shortest.poToken;
}

async function mint(requestKey: string, visitorData: string): Promise<MintedPoToken> {
	const youtubeUrl = 'https://www.youtube.com/';

	const dom = new JSDOM(
		'<!DOCTYPE html><html lang="en"><head><title>YouTube</title></head><body></body></html>',
		{
			url: youtubeUrl,
			referrer: youtubeUrl,
			// The browser every request to YouTube says it comes from.
			resources: { userAgent: BROWSER_USER_AGENT }
		}
	);

	const { ytConfig, challengeResponse, interpreterJavascript } = await fetchInnerTubeChallenge();

	// The interpreter hangs its entry point off the global object under a name
	// the challenge picks, so that one has to be given back as well.
	const globalName = challengeResponse.bgChallenge?.globalName;
	const saved = borrow(globalName ? [...BORROWED, globalName] : BORROWED);
	// Node has a navigator of its own since v21, a getter on the global object
	// that says "Node.js/24". BotGuard was being told that, while every request
	// beside it claimed a browser; it is swapped for the window's, and back.
	const nodeNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

	try {
		Object.assign(globalThis, {
			window: dom.window,
			document: dom.window.document,
			location: dom.window.location,
			origin: dom.window.origin
		});

		Object.defineProperty(globalThis, 'navigator', {
			value: dom.window.navigator,
			configurable: true,
			writable: true
		});

		dom.window.yt = { config_: JSON.parse(ytConfig) };
		Object.assign(globalThis, { yt: dom.window.yt });

		new Function(interpreterJavascript)();

		return await mintPoTokenAndSay(requestKey, visitorData, challengeResponse);
	} finally {
		giveBack(saved);
		try {
			if (nodeNavigator) {
				Object.defineProperty(globalThis, 'navigator', nodeNavigator);
			} else {
				delete (globalThis as Record<string, unknown>).navigator;
			}
		} catch {
			// A navigator someone else pinned down. Nothing useful to do about it.
		}
		dom.window.close();
	}
}

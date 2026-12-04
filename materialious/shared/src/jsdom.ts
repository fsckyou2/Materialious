import { JSDOM } from 'jsdom';

import { BROWSER_USER_AGENT } from './identity.js';
import { createPoMinter, fetchInnerTubeChallenge, type PoMinter } from './poToken.js';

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

/**
 * A minter YouTube gave a good integrity token, with the window its
 * challenge ran in: the minter calls back into that challenge's code, which
 * looks for the window on the global object.
 */
interface KeptMinter extends PoMinter {
	requestKey: string;
	dom: JSDOM;
	/** What the interpreter hung off the global object, and under what name. */
	entryPoint?: { name: string; value: unknown };
	keptUntil: number;
}

let kept: KeptMinter | undefined;

/** One mint at a time, so two callers cannot fight over the globals. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * A PO token bound to `visitorData` - a visitor, or a video.
 *
 * Minted from the minter kept from the last good integrity token, as the
 * YouTube page itself mints every token it needs from one: a new integrity
 * token for every PO token came back the bad kind eight times in ten, and a
 * video played with one stopped at 1:00 until the page was loaded again
 * (2026-12-04). `fresh` gets a new minter first, for when YouTube has said it
 * does not accept tokens from the one kept.
 */
export function mintPoTokenInJSDOM(
	requestKey: string,
	visitorData: string,
	fresh = false
): Promise<string> {
	const run = queue.then(
		() => mintFromKept(requestKey, visitorData, fresh),
		() => mintFromKept(requestKey, visitorData, fresh)
	);
	queue = run.catch(() => undefined);
	return run;
}

async function mintFromKept(
	requestKey: string,
	visitorData: string,
	fresh: boolean
): Promise<string> {
	if (fresh || !kept || kept.requestKey !== requestKey || Date.now() > kept.keptUntil) {
		replaceKept(await goodMinter(requestKey));
	}

	try {
		return await mintWith(kept!, visitorData);
	} catch (error) {
		// A minter that has stopped working is no use kept.
		console.warn(
			'[poToken] the kept minter failed; getting another:',
			error instanceof Error ? error.message : error
		);
		replaceKept(await goodMinter(requestKey));
		return await mintWith(kept!, visitorData);
	}
}

function replaceKept(next: KeptMinter): void {
	kept?.dom.window.close();
	kept = next;
}

async function mintWith(minter: KeptMinter, visitorData: string): Promise<string> {
	return await inWindow(minter.dom, minter.entryPoint, () =>
		minter.minter.mintAsWebsafeString(decodeURIComponent(visitorData))
	);
}

/**
 * Integrity tokens come in two lengths, and only the shorter is any good:
 * every stream played with a PO token minted from the longer is refused a
 * minute in. Here, 96 characters were refused and 92 played on, and eight in
 * ten mints gave 96 (2026-12-04); others have seen 92 refused and 88 play on
 * (Brainicism/bgutil-ytdlp-pot-provider#285). So which is which is not fixed
 * here, only that it is the shorter: a minter is kept once its token is the
 * shortest length this process has seen and a longer one has been seen too.
 */
const lengthsSeen = new Set<number>();

function isShortKind(length: number): boolean {
	const lengths = [...lengthsSeen];
	return length === Math.min(...lengths) && length < Math.max(...lengths);
}

/** Integrity tokens asked for before settling for the shortest of them. */
const MINT_ATTEMPTS = 20;

/**
 * How long a good minter is kept at most, whatever YouTube says of its
 * integrity token (twelve hours, as of 2026-12-04).
 */
const KEEP_GOOD_MS = 6 * 60 * 60 * 1000;

/** How long one settled for is kept: long enough not to ask again at once. */
const KEEP_SETTLED_MS = 5 * 60 * 1000;

async function goodMinter(requestKey: string): Promise<KeptMinter> {
	let shortest: KeptMinter | undefined;
	let lastError: unknown;

	for (let attempt = 1; attempt <= MINT_ATTEMPTS; attempt++) {
		let made: KeptMinter;
		try {
			made = await makeMinter(requestKey);
		} catch (error) {
			lastError = error;
			continue;
		}

		lengthsSeen.add(made.integrityTokenLength);
		if (isShortKind(made.integrityTokenLength)) {
			shortest?.dom.window.close();
			made.keptUntil =
				Date.now() + Math.min(KEEP_GOOD_MS, (made.ttlSecs - made.refreshSecs) * 1000);
			console.info(
				`[poToken] keeping a minter with an integrity token of` +
					` ${made.integrityTokenLength} characters (try ${attempt})`
			);
			return made;
		}

		if (!shortest || made.integrityTokenLength < shortest.integrityTokenLength) {
			shortest?.dom.window.close();
			shortest = made;
		} else {
			made.dom.window.close();
		}
	}

	if (!shortest) throw lastError;

	console.warn(
		`[poToken] no short integrity token in ${MINT_ATTEMPTS} tries;` +
			` using one of ${shortest.integrityTokenLength} characters for now`
	);
	shortest.keptUntil = Date.now() + KEEP_SETTLED_MS;
	return shortest;
}

async function makeMinter(requestKey: string): Promise<KeptMinter> {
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

	try {
		const { ytConfig, challengeResponse, interpreterJavascript } = await fetchInnerTubeChallenge();
		dom.window.yt = { config_: JSON.parse(ytConfig) };

		// The interpreter hangs its entry point off the global object under a
		// name the challenge picks; it is kept to be put back for each mint.
		const name = challengeResponse.bgChallenge?.globalName;
		const entryPoint = name ? { name, value: undefined as unknown } : undefined;

		const made = await inWindow(dom, entryPoint, async () => {
			new Function(interpreterJavascript)();
			if (entryPoint) entryPoint.value = (globalThis as Record<string, unknown>)[entryPoint.name];

			return await createPoMinter(requestKey, challengeResponse);
		});

		return { ...made, requestKey, dom, entryPoint, keptUntil: 0 };
	} catch (error) {
		dom.window.close();
		throw error;
	}
}

/**
 * Runs `work` with `dom`'s window on the global object, as the interpreter
 * expects, and puts back what was there before.
 */
async function inWindow<T>(
	dom: JSDOM,
	entryPoint: { name: string; value: unknown } | undefined,
	work: () => Promise<T>
): Promise<T> {
	const saved = borrow(entryPoint ? [...BORROWED, entryPoint.name] : BORROWED);
	// Node has a navigator of its own since v21, a getter on the global object
	// that says "Node.js/24". BotGuard was being told that, while every request
	// beside it claimed a browser; it is swapped for the window's, and back.
	const nodeNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

	try {
		Object.assign(globalThis, {
			window: dom.window,
			document: dom.window.document,
			location: dom.window.location,
			origin: dom.window.origin,
			yt: dom.window.yt
		});
		if (entryPoint?.value !== undefined) {
			(globalThis as Record<string, unknown>)[entryPoint.name] = entryPoint.value;
		}

		Object.defineProperty(globalThis, 'navigator', {
			value: dom.window.navigator,
			configurable: true,
			writable: true
		});

		return await work();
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
	}
}

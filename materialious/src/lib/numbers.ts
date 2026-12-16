import humanNumber from 'human-number';

const COUNT_SCALES: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9 };

/**
 * The count in YouTube's text: "1,234 views", or the "1.35M subscribers" it
 * mostly writes now - which, read as its digits run together, came out as 135
 * (2026-12-15).
 */
export function extractNumber(input: string): number {
	const match = input.match(/(\d[\d,]*(?:\.\d+)?)\s*([KMB])?\b/i);
	if (!match) return NaN;

	const scale = COUNT_SCALES[match[2]?.toUpperCase() ?? ''] ?? 1;
	return Math.round(Number(match[1].replace(/,/g, '')) * scale);
}

export function numberWithCommas(number: number) {
	if (typeof number === 'undefined') return;
	return number.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function cleanNumber(number: number): string {
	return humanNumber(number, (number: number) =>
		Number.parseFloat(number.toString()).toFixed(1)
	).replace('.0', '');
}

export function videoLength(lengthSeconds: number): string {
	const hours = Math.floor(lengthSeconds / 3600);
	let minutes: number | string = Math.floor((lengthSeconds % 3600) / 60);
	let seconds: number | string = Math.round(lengthSeconds % 60);

	if (seconds === 60) {
		seconds = 0;
		minutes = Number(minutes) + 1;
	}

	if (minutes < 10) {
		minutes = `0${minutes}`;
	}

	if (seconds < 10) {
		seconds = `0${seconds}`;
	}

	if (hours !== 0) {
		return `${hours}:${minutes}:${seconds}`;
	} else {
		return `${minutes}:${seconds}`;
	}
}

/**
 * Reading YouTube's "3 days ago" into an age, for the server's feed and for
 * listings this browser fetches itself.
 */

const AGE_UNITS: Record<string, number> = {
	second: 1,
	minute: 60,
	hour: 3600,
	day: 86_400,
	week: 604_800,
	month: 2_629_800,
	year: 31_557_600
};

/**
 * Every way YouTube has been seen to spell a unit, longest first.
 *
 * Months come before minutes, so that the "mo" in "7mo ago" is not read as an
 * "m" with something left over.
 */
const AGE_UNIT_SPELLINGS: [RegExp, keyof typeof AGE_UNITS][] = [
	[/^(seconds?|secs?|s)$/i, 'second'],
	[/^(months?|mos?)$/i, 'month'],
	[/^(minutes?|mins?|m)$/i, 'minute'],
	[/^(hours?|hrs?|h)$/i, 'hour'],
	[/^(days?|d)$/i, 'day'],
	[/^(weeks?|wks?|w)$/i, 'week'],
	[/^(years?|yrs?|y)$/i, 'year']
];

const AGE = /(\d+)\s*([a-z]+)\s+ago/i;

/**
 * Turns YouTube's "3 days ago", or the "3d ago" it has since moved to, into an
 * age in seconds.
 *
 * The short form arrived without notice and none of it was read, so every
 * video lost its age at once and a feed of a hundred and sixty channels came
 * out in whatever order the channels answered in. Both spellings are read now.
 *
 * Anything it cannot read - a scheduled premiere, a live badge, a language this
 * instance does not run in - comes back null, and sorts to the end rather than
 * pretending to be new.
 */
export function secondsSincePublished(text: string | undefined): number | null {
	if (!text) return null;

	const match = text.match(AGE);
	if (!match) return null;

	const unit = AGE_UNIT_SPELLINGS.find(([spelling]) => spelling.test(match[2]))?.[1];
	if (!unit) return null;

	return Number(match[1]) * AGE_UNITS[unit];
}

/** A view count, "9.9K views" or just "812". */
export const VIEW_COUNT = /^\d[\d.,]*\s*[KMB]?(\s+views?)?$/i;

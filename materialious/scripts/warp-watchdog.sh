#!/bin/sh
# Gives Materialious a new WARP exit when YouTube bot-flags the one it has.
#
# The app writes egress-flag.json beside its database whenever YouTube
# answers "Sign in to confirm you're not a bot", or refuses a run of streams
# (src/lib/server/botCheck.ts).
# This runs beside it, with the Docker socket, the app's data directory at
# /data and WARP's at /warp, and re-registers WARP when that file changes -
# until it has an address in another /64 that YouTube answers.

FLAG=/data/egress-flag.json
STATE=/warp/last-rotation
WARP=${WARP_CONTAINER:-ix-materialious-warp-1}
APP=${APP_CONTAINER:-ix-materialious-materialious-1}

# A new exit is kept at least this long against flags from the app, so that
# a WARP pool flagged throughout is not churned. Short, since a rotation ends
# only on an exit YouTube answers. Blocks this finds itself ignore it.
COOLDOWN=${COOLDOWN_SECONDS:-60}

# How often the flag file and WARP's health are looked at. Every 30s left a
# blocked exit in place half a minute after the app said so (2026-12-07).
POLL=${POLL_SECONDS:-5}

# How often YouTube is asked, from here, whether it is blocking this server,
# so a block is found before a video someone is watching runs into it.
PROBE_EVERY=${PROBE_SECONDS:-60}

# Flags written about the old exit by requests still in flight.
GRACE=120

# Old registrations kept, for going back to one by hand.
KEEP_OLD=10

# New registrations tried in one go before settling for the last.
TRIES=5

# How long WARP may stay unhealthy before it is restarted. It once lost its
# connection ("Failed to perform happy eyeballs") and stayed down two hours,
# every request to YouTube failing, with no flag for this to act on
# (2026-12-06).
UNHEALTHY_LIMIT=${UNHEALTHY_SECONDS:-180}

log() { echo "$(date -u +%FT%TZ) $*"; }

modified() { stat -c %Y "$1" 2>/dev/null || echo 0; }

exit_address() {
	docker exec "$APP" node -e \
		'fetch("https://cloudflare.com/cdn-cgi/trace").then(r=>r.text()).then(t=>console.log(t.match(/ip=(.*)/)[1]))' \
		2>/dev/null || echo unknown
}

health() { docker inspect -f '{{.State.Health.Status}}' "$WARP" 2>/dev/null; }

# Whether WARP says it is connected: known at once, where Docker's health
# check runs only every 20s.
connected() { docker exec "$WARP" warp-cli --accept-tos status 2>/dev/null | grep -q Connected; }

# Waits for WARP to connect and for the app to get out through it.
wait_for_warp() {
	for _ in $(seq 1 90); do
		connected && break
		sleep 1
	done
	for _ in $(seq 1 15); do
		[ "$(exit_address)" != unknown ] && break
		sleep 1
	done
}

# The /64 an IPv6 address is in: what YouTube flags and blocks, so a new
# address inside it is no new address at all.
network() { echo "$1" | cut -d: -f1-4; }

# What YouTube makes of this server now: "200 ok" when it answers as it
# should, its status and "blocked" when it serves Google's block page.
youtube_answer() {
	docker exec "$APP" node -e '
const body = JSON.stringify({ context: { client: { clientName: "WEB", clientVersion: "2.20261123.08.00", hl: "en", gl: "US" } }, videoId: "dQw4w9WgXcQ" });
fetch("https://www.youtube.com/youtubei/v1/next?prettyPrint=false", {
	method: "POST", body, signal: AbortSignal.timeout(10000),
	headers: { "content-type": "application/json", "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36" }
}).then(async (r) => console.log(r.status, /unusual traffic|<title>Sorry/.test(await r.text()) ? "blocked" : "ok"))
	.catch((e) => console.log("failed", e.cause?.code || e.name))' 2>/dev/null || echo "failed"
}

reregister() {
	docker stop -t 2 "$WARP" >/dev/null
	old="/warp/old-reg-$(date +%s)"
	mkdir -p "$old"
	mv /warp/reg.json /warp/conf.json "$old"/ 2>/dev/null
	docker start "$WARP" >/dev/null
	wait_for_warp
}

# Whether an answer from youtube_answer is a block, not a failure to reach it.
is_blocked() { case "$1" in *blocked | 429*) return 0 ;; esac; return 1; }

# A new registration often lands in the /64 of the one it replaces, which
# YouTube went on blocking: twice in a row on 2026-12-04, with nothing
# playing until a third. So keep going until the new address is somewhere
# else and YouTube answers from it.
rotate() {
	flagged=$(exit_address)
	log "YouTube flagged $flagged: $1; re-registering WARP"

	for try in $(seq 1 "$TRIES"); do
		reregister
		now_at=$(exit_address)

		if [ "$(network "$now_at")" = "$(network "$flagged")" ]; then
			log "WARP is $(connected && echo connected || echo down), going out at $now_at, the same network as before ($try of $TRIES)"
			continue
		fi

		answer=$(youtube_answer)
		log "WARP is $(connected && echo connected || echo down), going out at $now_at, where YouTube answers $answer ($try of $TRIES)"
		[ "$answer" = "200 ok" ] && break
	done

	date +%s >"$STATE"
	ls -1dt /warp/old-reg-* 2>/dev/null | tail -n +$((KEEP_OLD + 1)) | xargs -r rm -rf
}

# WARP down: restart it, and if that does not bring it back, register anew.
revive() {
	log "WARP has been $(health) for ${UNHEALTHY_LIMIT}s or more; restarting it"
	docker restart -t 2 "$WARP" >/dev/null
	wait_for_warp

	if ! connected; then
		log "WARP is still down after a restart; re-registering it"
		reregister
	fi

	log "WARP is $(connected && echo connected || echo down), going out at $(exit_address), where YouTube answers $(youtube_answer)"
}

# A flag from before the watchdog first ran is history, not news.
[ -s "$STATE" ] || date +%s >"$STATE"

log "watching $FLAG for $WARP"

# The address a flag names, if it names one.
flagged_at() { sed -n 's/.*"egress":"\([^"]*\)".*/\1/p' "$FLAG" 2>/dev/null; }

# Whether the flag is news: written after the last rotation, and either well
# after it or about the exit WARP has now. One about the new exit written
# within the grace was taken for the old one's and left: refusals a minute
# after a rotation kept the new exit, refused, for good (2026-12-04).
flag_is_news() {
	written=$(modified "$FLAG")
	[ "$written" -gt "$last" ] || return 1
	[ "$written" -gt $((last + GRACE)) ] && return 0

	named=$(flagged_at)
	[ -n "$named" ] && [ "$(network "$named")" = "$(network "$(exit_address)")" ]
}

healthy_at=$(date +%s)
probed_at=0

while true; do
	last=$(cat "$STATE")
	now=$(date +%s)

	if [ "$(health)" = healthy ]; then
		healthy_at=$now
	elif [ $((now - healthy_at)) -ge "$UNHEALTHY_LIMIT" ]; then
		revive
		healthy_at=$(date +%s)
	fi

	if [ $((now - last)) -ge "$COOLDOWN" ] && flag_is_news; then
		rotate "$(cat "$FLAG" 2>/dev/null)"
		healthy_at=$(date +%s)
	elif [ $((now - probed_at)) -ge "$PROBE_EVERY" ]; then
		probed_at=$now
		answer=$(youtube_answer)
		if is_blocked "$answer"; then
			rotate "YouTube answers $answer to this watchdog"
			healthy_at=$(date +%s)
		fi
	fi

	sleep "$POLL"
done

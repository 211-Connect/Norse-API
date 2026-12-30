#!/usr/bin/env bash
# Lets this machine reach a DigitalOcean managed database for a short time (ISS-3463).
#
#   db-trusted-source.sh add <ip>      adds the IP to the cluster's Trusted sources
#   db-trusted-source.sh remove <ip>   removes it again, if `add` was what added it
#
# Env: DB_CLUSTER_ID, DO_DATABASE_TOKEN, STATE_FILE (written by `add` when it changed something).
#
# The API has no call to add or remove one rule: it replaces the whole list. A list without rules
# means that every address may connect, so this script never writes an empty list, and never adds
# the first rule (that would lock out everyone else).
set -euo pipefail

action=${1:?add or remove} ip=${2:?an IP address}
if [[ $action == remove ]]; then
  trap '[[ $? == 0 ]] || echo "::error::The runner IP may still be a trusted source. Remove it by hand: DigitalOcean, the cluster, Network Access."' EXIT
fi
: "${DB_CLUSTER_ID:?}" "${DO_DATABASE_TOKEN:?}" "${STATE_FILE:?}"
url="${DO_API_URL:-https://api.digitalocean.com}/v2/databases/${DB_CLUSTER_ID}/firewall"

[[ $ip =~ ^[0-9]+(\.[0-9]+){3}$ ]] || { echo "::error::Not an IPv4 address: '$ip'"; exit 1; }

# The token goes through stdin, so it is not in the process list.
api() {
  curl --silent --show-error --fail --max-time 30 --retry 3 --config - "$@" "$url" \
    <<<"header = \"Authorization: Bearer ${DO_DATABASE_TOKEN}\""
}
put() { api --request PUT --header 'Content-Type: application/json' --data "$1" >/dev/null; }

# Every field but the server's own is sent back, so nothing else about a rule is lost.
# Fails on an unexpected answer instead of reading it as "no rules".
rules=$(api | jq -ce '.rules | if type == "array" then map(del(.uuid, .cluster_uuid, .created_at)) else error("no rules in the answer") end')
has_ip=$(jq --arg ip "$ip" 'any(.[]; .type == "ip_addr" and .value == $ip)' <<<"$rules")

case $action in
  add)
    if [[ $rules == '[]' ]]; then
      echo "::warning::The cluster has no Trusted sources, so every address may connect. Nothing added."
    elif [[ $has_ip == true ]]; then
      echo "The IP is a trusted source already."
    else
      # Before the call: an answer lost on the way must not leave the IP behind.
      echo "$ip" >"$STATE_FILE"
      put "$(jq -c --arg ip "$ip" '{rules: (. + [{type: "ip_addr", value: $ip}])}' <<<"$rules")"
      echo "Added the IP to the Trusted sources."
    fi
    ;;
  remove)
    if [[ ! -f $STATE_FILE || $has_ip == false ]]; then
      echo "Nothing to remove."
      exit 0
    fi
    rest=$(jq -c --arg ip "$ip" 'map(select((.type == "ip_addr" and .value == $ip) | not))' <<<"$rules")
    if [[ $rest == '[]' ]]; then
      echo "::error::$ip is the only trusted source left; removing it would open the database to every address. Remove it by hand after adding the right ones."
      exit 1
    fi
    put "$(jq -c '{rules: .}' <<<"$rest")"
    echo "Removed the IP from the Trusted sources."
    ;;
  *) echo "Unknown action: $action"; exit 1 ;;
esac

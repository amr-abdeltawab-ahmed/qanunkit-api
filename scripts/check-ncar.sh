#!/bin/sh
# NCAR connectivity check: repeatable, read-only, needs only POSIX sh + curl.
# Run it on each candidate host (Saudi and non-Saudi VPS, office network…) and compare the reports.
#
#   sh scripts/check-ncar.sh                 # human-readable report, exit 0 only if NCAR is fully usable
#   sh scripts/check-ncar.sh > ncar-$(hostname).txt
#
# It makes at most 5 small requests to ncar.gov.sa (homepage + 4 public API calls the website itself
# makes) and 1 request to ipinfo.io to record this host's public IP/country (set NO_EGRESS_LOOKUP=1
# to skip). Nothing is downloaded beyond the first bytes of each JSON reply.
set -u

HOST="${NCAR_HOST:-ncar.gov.sa}"
BASE="https://$HOST"
API="$BASE/api/index.php/api"
T="${TIMEOUT:-15}"
UA="${NCAR_USER_AGENT:-QanunKitAPI/1.0 connectivity-check}"
FAIL=0

say() { printf '%-22s %s\n' "$1" "$2"; }

say "time_utc" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
say "host" "$(hostname 2>/dev/null || echo unknown)"
if [ "${NO_EGRESS_LOOKUP:-}" != "1" ]; then
  say "egress" "$(curl -s -m 10 https://ipinfo.io/json | tr -d '\n ' | sed -n 's/.*"ip":"\([^"]*\)".*"country":"\([^"]*\)".*"org":"\([^"]*\)".*/ip=\1 country=\2 org=\3/p')"
fi

# 1. DNS
ADDR=$(getent ahostsv4 "$HOST" 2>/dev/null | awk 'NR==1{print $1}')
[ -z "$ADDR" ] && ADDR=$(nslookup "$HOST" 2>/dev/null | awk '/^Address: /{print $2; exit}')
if [ -z "$ADDR" ]; then say "dns" "FAIL (no A record resolved)"; echo "diagnosis: DNS resolution failed on this host"; exit 2; fi
say "dns" "$HOST -> $ADDR"

# 2. TCP + TLS + HTTP, classified by curl's exit code
probe() { # name method url [json-body]
  name=$1 method=$2 url=$3 body=${4:-}
  accept='application/json'
  [ "$name" = "homepage" ] && accept='text/html'
  if [ -n "$body" ]; then
    out=$(curl -sS -m "$T" --connect-timeout "$T" -A "$UA" -H "Accept: $accept" -H 'Accept-Language: ar' -H 'Content-Type: application/json' \
      -X "$method" --data "$body" -o /tmp/ncar-check.$$ -w '%{http_code} %{time_connect} %{time_total} %{content_type}' "$url" 2>/dev/null)
  else
    out=$(curl -sS -m "$T" --connect-timeout "$T" -A "$UA" -H "Accept: $accept" -H 'Accept-Language: ar' \
      -X "$method" -o /tmp/ncar-check.$$ -w '%{http_code} %{time_connect} %{time_total} %{content_type}' "$url" 2>/dev/null)
  fi
  rc=$?
  case $rc in
    0)  code=${out%% *}
        # NCAR's envelope is {"data":…,"status":1,"messages":…}; status comes after the data.
        envelope=$(tr -d '\n' < /tmp/ncar-check.$$ 2>/dev/null | grep -o '"status":[ ]*1[,}]' | head -1)
        if [ "$code" = "200" ] && { [ "$name" = "homepage" ] || [ -n "$envelope" ]; }; then say "$name" "OK ($out)"
        else say "$name" "HTTP-ERROR ($out) first bytes: $(head -c 120 /tmp/ncar-check.$$ | tr -d '\n')"; FAIL=1; fi ;;
    7)  say "$name" "TCP-REFUSED (host answered with RST: port closed or actively rejected)"; FAIL=1 ;;
    28) say "$name" "TIMEOUT after ${T}s (no answer: packets silently dropped — filtering, or host down)"; FAIL=1 ;;
    35|60) say "$name" "TLS-FAILURE (curl exit $rc)"; FAIL=1 ;;
    *)  say "$name" "FAIL (curl exit $rc)"; FAIL=1 ;;
  esac
  rm -f /tmp/ncar-check.$$
}

probe homepage     GET  "$BASE/"
probe filters      GET  "$API/documents/search-list-data"
probe list         GET  "$API/documents/list/1/1/approveDate/DESC"
probe categories   POST "$API/documents/all_general_category/1/1" '{}'
probe search       POST "$API/documents/document-search/1/1/approveDate/DESC" \
  '{"approveTool_id":null,"documentCategory_id":null,"name":"نظام","ApproveDate":null,"approveDate_from":null,"approveDate_to":null,"omAlQourah_version":null,"omAlQourah_date":null,"identical":1,"number":null,"is_valid":null,"is_printed":null,"is_translated":null,"generalCategory_id":null,"particularCategory_id":null,"governmentalAgency_id":null,"governmentalAgency_childId":null,"alphabeticalTopic_id":null,"alphabeticalCategory_id":null,"alphabeticalSubCategory_id":null,"releaseOrgId":null}'

if [ $FAIL -eq 0 ]; then
  echo "diagnosis: NCAR reachable and its public API answers with the expected envelope from this host"
else
  echo "diagnosis: NCAR NOT usable from this host (see lines above; compare with a run from another network)"
fi
exit $FAIL

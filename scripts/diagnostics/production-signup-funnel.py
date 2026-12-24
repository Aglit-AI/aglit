#!/usr/bin/env python3
"""Production sign-up funnel from the account records (read-only).

Run on Agle, which holds the Cloudflare login:
    python3 scripts/diagnostics/production-signup-funnel.py [--days 7]

Prints counts only, never an email address or account id: accounts created, how they
signed in, and how many have a computer on record. A phone computer never enrolls on the
server, so phone-only use is not in these numbers; read the Mobile App analytics events
(mini_computer_setup_shown, mini_computer_setup_done, mini_computer_opened) for that.

Accounts that look automated are counted on their own and left out of the outside numbers.
"""
import argparse, collections, datetime, json, os, re, subprocess, sys, tempfile

USER_REGISTRY = '5d7cc882e6d54b7ba1e6a108e79055e7'
USER_TUNNELS = 'cc6ac128d8d14ba59cf4f9b21e724248'
PUBLIC_API = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'packages', 'public-api')
ENV = dict(os.environ, PATH='/opt/homebrew/bin:/usr/local/bin:' + os.environ.get('PATH', ''))

# From 2026-12-21, when Google sign-in began working in Play installs, accounts named
# <letters>.<five digits> at Gmail arrive around the clock. No earlier account has that shape.
# Probably automated review of app builds, not proven, so they are reported, never dropped.
AUTOMATED_SINCE = datetime.datetime(2026, 12, 21, tzinfo=datetime.timezone.utc)
AUTOMATED_NAME = re.compile(r'[a-z]+\.\d{5}')


def looks_automated(email, provider, created, has_computer):
    name, _, domain = email.partition('@')
    return (provider == 'google' and domain == 'gmail.com' and not has_computer
            and created is not None and created >= AUTOMATED_SINCE
            and AUTOMATED_NAME.fullmatch(name) is not None)


def wrangler(*args):
    result = subprocess.run(['npx', 'wrangler', *args, '--remote'], cwd=PUBLIC_API, env=ENV, capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit(f'wrangler {args[0]} {args[1]} failed: {result.stderr.strip()[-400:]}')
    return result.stdout


def bulk_get(namespace, keys):
    values = {}
    for start in range(0, len(keys), 90):  # `kv bulk get` accepts at most 100 keys.
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as handle:
            json.dump(keys[start:start + 90], handle)
        try:
            out = wrangler('kv', 'bulk', 'get', handle.name, '--namespace-id', namespace)
            values.update(json.loads(out[out.index('{'):]))
        finally:
            os.unlink(handle.name)
    return values


def parsed(value):
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return None
    return value


def when(value):
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return datetime.datetime.fromtimestamp(value / 1000 if value > 1e11 else value, datetime.timezone.utc)
    try:
        moment = datetime.datetime.fromisoformat(str(value).replace('Z', '+00:00'))
        return moment if moment.tzinfo else moment.replace(tzinfo=datetime.timezone.utc)
    except ValueError:
        return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--days', type=int, default=7, help='size of the recent window')
    options = parser.parse_args()
    out = wrangler('kv', 'key', 'list', '--namespace-id', USER_REGISTRY)
    names = [entry['name'] for entry in json.loads(out[out.index('['):])]
    user_keys = [name for name in names if name.startswith('user:')]
    users = bulk_get(USER_REGISTRY, user_keys)
    tunnels = bulk_get(USER_TUNNELS, [name.split(':', 1)[1] for name in user_keys])

    now = datetime.datetime.now(datetime.timezone.utc)
    recent_start = now - datetime.timedelta(days=options.days)
    rows = []
    for key, raw in users.items():
        user = parsed(raw)
        if not user:
            continue
        email = (user.get('email') or '').lower()
        # Team and test accounts: any aglit domain, plus reserved test domains.
        internal = 'aglit' in email.split('@')[-1] or email.endswith(('.invalid', '.test', '.local'))
        record = parsed(tunnels.get(key.split(':', 1)[1])) or {}
        devices = record.get('devices') or []
        seen = [when(device.get('lastSeen')) for device in devices]
        created = when(user.get('createdAt'))
        provider = user.get('provider') or 'unknown'
        # Older records hold one computer as tunnelUrl with no devices list.
        has_computer = bool(devices) or bool(record.get('tunnelUrl'))
        rows.append({
            'internal': internal,
            'automated': not internal and looks_automated(email, provider, created, has_computer),
            'created': created,
            'provider': provider,
            'has_computer': has_computer,
            'last_seen': max([moment for moment in seen if moment], default=None),
        })

    automated = [row for row in rows if row['automated']]
    outside = [row for row in rows if not row['internal'] and not row['automated']]
    recent = [row for row in outside if row['created'] and row['created'] >= recent_start]
    weeks = collections.Counter(row['created'].strftime('%G-W%V') for row in outside if row['created'] and row['created'] >= now - datetime.timedelta(days=56))
    report = {
        'generated': now.strftime('%Y-%m-%d %H:%M UTC'),
        'accounts_total': len(rows),
        'accounts_internal_or_test': sum(row['internal'] for row in rows),
        'accounts_likely_automated': len(automated),
        f'new_likely_automated_last_{options.days}_days': sum(row['created'] >= recent_start for row in automated),
        'accounts_outside': len(outside),
        'outside_with_computer': sum(row['has_computer'] for row in outside),
        'outside_computer_seen_last_7_days': sum(1 for row in outside if row['last_seen'] and (now - row['last_seen']).days < 7),
        f'new_outside_last_{options.days}_days': len(recent),
        f'new_outside_last_{options.days}_days_with_computer': sum(row['has_computer'] for row in recent),
        f'new_outside_last_{options.days}_days_by_sign_in': dict(collections.Counter(row['provider'] for row in recent)),
        'outside_sign_ups_by_week': dict(sorted(weeks.items())),
    }
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()

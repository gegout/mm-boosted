#!/usr/bin/env python3
"""Fixture helper that runs INSIDE a mock-server container and talks to localhost:8065.

Running it in the container keeps harness traffic off the host<->container link, so the bytes
measured on that link are the desktop app's alone. Passwords come from the environment.

Subcommands:
  counts                         print fixture counts straight from the database
  finalize-busy                  onboarding prefs, mark everything read, create the unread set
  light-prefs                    hide onboarding UI for the light fixture user (data untouched)
  seed-second                    create the distinct second-server fixture (idempotent)
  traffic --duration S ...       scripted incoming messages from other users
"""
import argparse
import json
import os
import random
import subprocess
import sys
import time
import urllib.request

API = "http://localhost:8065/api/v4"
MMCTL = ["/opt/mattermost/bin/mmctl", "--local"]


def call(method, path, token=None, body=None, raw=False):
    req = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode())
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    with urllib.request.urlopen(req, timeout=30) as resp:
        if raw:
            return resp
        data = resp.read()
        return json.loads(data) if data else None


def login(user, pw):
    req = urllib.request.Request(API + "/users/login", method="POST", data=json.dumps({"login_id": user, "password": pw}).encode())
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.headers["Token"], json.loads(resp.read())


def sql(q):
    return subprocess.run(["sudo", "-u", "postgres", "psql", "mattermost", "-tAc", q], capture_output=True, text=True).stdout.strip()


def set_prefs(token, uid):
    prefs = [
        ("tutorial_step", uid, "999"),
        ("onboarding_task_list", "onboarding_task_list_show", "false"),
        ("onboarding_task_list", "onboarding_task_list_open", "false"),
        ("recommended_next_steps", "hide", "true"),
        ("crt_thread_pane_step", uid, "999"),
        ("crt_tutorial_triggered", uid, "1"),
        ("insights", "insights_tutorial_state", json.dumps({"insights_modal_viewed": True})),
        ("drafts", "drafts_tour_tip_showed", json.dumps({"drafts_tour_tip_showed": True})),
        ("actions_menu", "actions_menu_tutorial_state", json.dumps({"actions_menu_modal_viewed": True})),
        ("app_bar", "channel_with_board_tip_showed", json.dumps({"channel_with_board_tip_showed": True})),
        ("system_notice", "GMasDM", "true"),
    ]
    call("PUT", "/users/%s/preferences" % uid, token, [{"user_id": uid, "category": c, "name": n, "value": v} for c, n, v in prefs])


def my_channels(token, team_id):
    return call("GET", "/users/me/teams/%s/channels?include_deleted=false" % team_id, token)


def cmd_counts(_):
    out = {
        "users": int(sql("select count(*) from users where deleteat=0")),
        "teams": int(sql("select count(*) from teams where deleteat=0")),
        "channels_open_private": int(sql("select count(*) from channels where deleteat=0 and type in ('O','P')")),
        "direct_channels": int(sql("select count(*) from channels where deleteat=0 and type='D'")),
        "posts": int(sql("select count(*) from posts where deleteat=0 and type=''")),
        "thread_replies": int(sql("select count(*) from posts where deleteat=0 and rootid<>''")),
        "files": int(sql("select count(*) from fileinfo where deleteat=0")),
        "file_bytes": int(sql("select coalesce(sum(size),0) from fileinfo where deleteat=0") or 0),
        "thumbnails": int(sql("select count(*) from fileinfo where deleteat=0 and thumbnailpath<>''")),
        "by_team": json.loads(sql("select coalesce(json_object_agg(name, n),'{}') from (select t.name, count(*) n from channels c join teams t on t.id=c.teamid where c.deleteat=0 group by t.name) x") or "{}"),
        "busy_user_channels": int(sql("select count(*) from channelmembers cm join users u on u.id=cm.userid join channels c on c.id=cm.channelid where u.username='busy' and c.type in ('O','P')") or 0),
        "busy_user_dms": int(sql("select count(*) from channelmembers cm join users u on u.id=cm.userid join channels c on c.id=cm.channelid where u.username='busy' and c.type='D'") or 0),
        "busy_team_members": int(sql("select count(*) from teammembers tm join teams t on t.id=tm.teamid where t.name='busy' and tm.deleteat=0") or 0),
        "long_channel_posts": int(sql("select count(*) from posts p join channels c on c.id=p.channelid where c.name='bc-001' and p.deleteat=0") or 0),
        "sessions": int(sql("select count(*) from sessions")),
    }
    print(json.dumps(out))


def cmd_finalize_busy(_):
    pw = os.environ["BENCH_PW"]
    tok, me = login("busy", pw)
    set_prefs(tok, me["id"])
    team = call("GET", "/teams/name/busy", tok)
    chans = my_channels(tok, team["id"])
    for c in chans:
        call("POST", "/channels/members/me/view", tok, {"channel_id": c["id"]})
    pub = sorted([c for c in chans if c["type"] in ("O", "P")], key=lambda c: -c["last_post_at"])
    dms = sorted([c for c in chans if c["type"] == "D"], key=lambda c: -c["last_post_at"])
    others = {}
    for i in range(1, 11):
        u = "u%03d" % i
        t, info = login(u, pw)
        others[u] = (t, info["id"])
    plain = pub[40:60]
    mention = pub[20:32]
    state = {"plain_unread": [], "mention_unread": [], "dm_unread": []}
    k = 0

    def post_as(user, channel, message):
        t, uid = others[user]
        subprocess.run(MMCTL + ["channel", "users", "add", "busy:" + channel["name"], user], capture_output=True)
        return call("POST", "/posts", t, {"channel_id": channel["id"], "message": message})

    for c in plain:
        k += 1
        post_as("u%03d" % (1 + k % 5), c, "Unread update %d: status changed, no action needed." % k)
        state["plain_unread"].append(c["name"])
        time.sleep(0.05)
    for c in dms[10:15]:
        other_id = [x for x in c["name"].split("__") if x != me["id"]][0]
        other = call("GET", "/users/%s" % other_id, tok)
        t, _ = login(other["username"], pw)
        call("POST", "/posts", t, {"channel_id": c["id"], "message": "Unread direct message for the benchmark."})
        state["dm_unread"].append(other["username"])
        time.sleep(0.05)
    for c in mention:
        k += 1
        post_as("u%03d" % (1 + k % 5), c, "@busy please review item %d when you have a moment." % k)
        state["mention_unread"].append(c["name"])
        time.sleep(0.05)
    chans = my_channels(tok, team["id"])
    pub = sorted([c for c in chans if c["type"] in ("O", "P")], key=lambda c: -c["last_post_at"])
    state["top20_recent"] = [c["name"] for c in pub[:20]]
    state["channels_joined"] = len(pub)
    state["dms"] = len([c for c in chans if c["type"] == "D"])
    members = call("GET", "/users/me/teams/%s/channels/members" % team["id"], tok)
    state["mention_total"] = sum(m.get("mention_count", 0) for m in members)
    print(json.dumps(state))


def cmd_light_prefs(_):
    tok, me = login("tester", os.environ["BENCH_PW"])
    set_prefs(tok, me["id"])
    print(json.dumps({"ok": True}))


def cmd_seed_second(_):
    pw = os.environ["BENCH_PW"]
    run = lambda *a: subprocess.run(MMCTL + list(a), capture_output=True, text=True)
    run("user", "create", "--email", "tester2@example.test", "--username", "tester2", "--password", pw, "--system-admin")
    for u in ("dave", "erin"):
        run("user", "create", "--email", u + "@example.test", "--username", u, "--password", pw)
    run("team", "create", "--name", "second", "--display-name", "Second Server Team")
    run("team", "users", "add", "second", "tester2", "dave", "erin")
    run("config", "set", "EmailSettings.EnablePreviewModeBanner", "false")
    run("config", "set", "ServiceSettings.EnableLinkPreviews", "false")
    tok, me = login("tester2", pw)
    set_prefs(tok, me["id"])
    team = call("GET", "/teams/name/second", tok)
    existing = {c["name"] for c in my_channels(tok, team["id"])}
    for i in range(1, 13):
        name = "second-%02d" % i
        if name in existing:
            continue
        c = call("POST", "/channels", tok, {"team_id": team["id"], "name": name, "display_name": "Second %02d" % i, "type": "O"})
        for j in range(3):
            call("POST", "/posts", tok, {"channel_id": c["id"], "message": "second server seed %d in channel %d" % (j + 1, i)})
    for u in ("dave", "erin"):
        t, info = login(u, pw)
        dm = call("POST", "/channels/direct", t, [info["id"], me["id"]])
        if dm.get("total_msg_count", 0) == 0:
            call("POST", "/posts", t, {"channel_id": dm["id"], "message": "hello from %s on the second server" % u})
    chans = my_channels(tok, team["id"])
    print(json.dumps({"channels": len([c for c in chans if c["type"] in ("O", "P")]), "dms": len([c for c in chans if c["type"] == "D"])}))


def cmd_traffic(a):
    """Posts messages on a fixed schedule from a pool of users. Prints one JSON object at the end."""
    pw = os.environ["BENCH_PW"]
    r = random.Random(a.seed)
    target_tok, target = login(a.target, pw)
    team = call("GET", "/teams/name/%s" % a.team, target_tok)
    chans = {c["name"]: c for c in my_channels(target_tok, team["id"])}
    senders = []
    for u in a.senders.split(","):
        t, info = login(u, pw)
        senders.append((u, t, info["id"]))
    names = [n for n in a.channels.split(",") if n in chans]
    dm = None
    if a.dm:
        _, dinfo = login(a.dm, pw)
        dm = call("POST", "/channels/direct", senders[0][1], [senders[0][2], target["id"]]) if a.dm == senders[0][0] else None
    for n in names:
        subprocess.run(MMCTL + ["channel", "users", "add", a.team + ":" + n] + [u for u, _, _ in senders], capture_output=True)
    total = max(1, int(a.duration * a.rate / 60.0))
    gap = a.duration / float(total)
    start = time.monotonic()
    posts = []
    for i in range(total):
        due = start + i * gap + r.uniform(0, gap * 0.3)
        delay = due - time.monotonic()
        if delay > 0:
            time.sleep(delay)
        u, t, uid = senders[i % len(senders)]
        kind = "channel"
        mention = a.mention_every and (i + 1) % a.mention_every == 0
        if dm is not None and a.dm_every and (i + 1) % a.dm_every == 0:
            cid, cname, kind = dm["id"], "dm:" + a.dm, "dm"
            u, t, uid = senders[0]
        else:
            cname = names[i % len(names)]
            cid = chans[cname]["id"]
        msg = "%s %s traffic %s #%d" % ("@%s" % a.target if mention else "", a.tag, kind, i + 1)
        p = call("POST", "/posts", t, {"channel_id": cid, "message": msg.strip()})
        posts.append({"i": i + 1, "channel": cname, "id": p["id"], "at": p["create_at"], "mention": bool(mention), "user": u})
    print(json.dumps({"posts": posts, "elapsed": time.monotonic() - start}))


def cmd_unreads(a):
    """Server-side truth for the target user's unread state, for comparison with what the app shows."""
    tok, me = login(a.target, os.environ["BENCH_PW"])
    team = call("GET", "/teams/name/%s" % a.team, tok)
    chans = {c["id"]: c for c in my_channels(tok, team["id"])}
    members = call("GET", "/users/me/teams/%s/channels/members" % team["id"], tok)
    out = {}
    for m in members:
        c = chans.get(m["channel_id"])
        if not c:
            continue
        unread = c["total_msg_count"] - m["msg_count"]
        if unread > 0 or m.get("mention_count", 0) > 0:
            out[c["name"]] = {"type": c["type"], "unread": unread, "mentions": m.get("mention_count", 0), "last_post_at": c["last_post_at"]}
    recent = sorted([c for c in chans.values() if c["type"] in ("O", "P")], key=lambda c: -c["last_post_at"])
    print(json.dumps({"unread": out, "recent": [c["name"] for c in recent[:60]], "user_id": me["id"]}))


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("counts")
    sub.add_parser("finalize-busy")
    sub.add_parser("light-prefs")
    sub.add_parser("seed-second")
    t = sub.add_parser("traffic")
    t.add_argument("--duration", type=float, required=True)
    t.add_argument("--rate", type=float, default=6.0, help="messages per minute")
    t.add_argument("--seed", type=int, default=1)
    t.add_argument("--team", default="busy")
    t.add_argument("--target", default="busy")
    t.add_argument("--senders", default="u001,u002,u003")
    t.add_argument("--channels", required=True)
    t.add_argument("--dm", default="")
    t.add_argument("--dm-every", type=int, default=0)
    t.add_argument("--mention-every", type=int, default=0)
    t.add_argument("--tag", default="bench")
    u = sub.add_parser("unreads")
    u.add_argument("--team", default="busy")
    u.add_argument("--target", default="busy")
    a = ap.parse_args()
    {"counts": cmd_counts, "finalize-busy": cmd_finalize_busy, "light-prefs": cmd_light_prefs,
     "seed-second": cmd_seed_second, "traffic": cmd_traffic, "unreads": cmd_unreads}[a.cmd](a)


if __name__ == "__main__":
    main()

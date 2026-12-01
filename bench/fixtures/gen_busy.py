#!/usr/bin/env python3
"""Deterministic generator for the "busy single server" fixture.

Writes a Mattermost bulk-import archive (import.jsonl + data/ attachments) and a manifest of
what it contains. Same seed -> byte-identical jsonl. The account password is taken from the
BENCH_PW environment variable and only ever lands in the local archive, never in the repo.

Usage: gen_busy.py --out DIR [--seed N] [--scale F]
"""
import argparse
import json
import os
import random
import struct
import zipfile
import zlib

SEED = 20261201
T0 = 1790812800000        # 2026-10-01T00:00:00Z
T_END = 1796040000000     # 2026-11-30T12:00:00Z
TEAM = "busy"
N_USERS = 100             # including the signed-in user "busy"
N_CHANNELS = 250
N_DMS = 30
TARGET_POSTS = 50000
LONG_POSTS = 8000
N_IMAGES = 60
N_FILES = 20
N_THREADS = 150

WORDS = ("deploy build review latency cache index queue retry merge rollback metric alert "
         "budget snapshot release branch pipeline socket render thread buffer schema shard "
         "replica token session window layout scroll paint frame bundle chunk module worker "
         "channel message history sidebar unread mention draft search filter result team "
         "meeting notes agenda follow up decision owner deadline estimate risk scope plan").split()
EMOJI = [":rocket:", ":white_check_mark:", ":eyes:", ":tada:", ":warning:", ":thinking:", ":+1:"]


def text(r, lo=5, hi=45):
    n = r.randint(lo, hi)
    out = " ".join(r.choice(WORDS) for _ in range(n)).capitalize() + "."
    k = r.random()
    if k < 0.08:
        out += "\n```\n" + "\n".join("step %d: %s %s" % (i, r.choice(WORDS), r.choice(WORDS)) for i in range(r.randint(2, 6))) + "\n```"
    elif k < 0.16:
        out += "\n" + "\n".join("- %s %s %s" % (r.choice(WORDS), r.choice(WORDS), r.choice(WORDS)) for _ in range(r.randint(2, 5)))
    elif k < 0.30:
        out += " " + r.choice(EMOJI)
    elif k < 0.34:
        out = "**%s** %s" % (r.choice(WORDS).upper(), out)
    return out


def png(r, w, h):
    """A deterministic RGB PNG: coloured blocks over a gradient, so it neither compresses to nothing nor is pure noise."""
    block = 16
    cols = [[(r.randint(0, 255), r.randint(0, 255), r.randint(0, 255)) for _ in range(w // block + 1)] for _ in range(h // block + 1)]
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        row = cols[y // block]
        line = bytearray()
        for bx in range(w // block + 1):
            c = row[bx]
            g = (y * 255) // h
            px = bytes(((c[0] + g) // 2, (c[1] + bx) % 256, (c[2] + (y % 7) * 9) % 256))
            line += px * block
        raw += line[:w * 3]
    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) +
            chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b""))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--seed", type=int, default=SEED)
    ap.add_argument("--scale", type=float, default=1.0, help="shrink post counts for a quick test")
    a = ap.parse_args()
    pw = os.environ.get("BENCH_PW")
    if not pw:
        raise SystemExit("BENCH_PW not set")
    r = random.Random(a.seed)
    os.makedirs(os.path.join(a.out, "data"), exist_ok=True)
    scale = a.scale

    users = ["busy"] + ["u%03d" % i for i in range(1, N_USERS)]
    chans = ["bc-%03d" % i for i in range(1, N_CHANNELS + 1)]
    ctype = {c: ("P" if i % 6 == 5 else "O") for i, c in enumerate(chans)}
    LONG, IMG, THR = chans[0], chans[1], chans[2]

    # Recency: a seeded permutation decides which channel was active last. Rank 0 is most recent.
    order = chans[:]
    r.shuffle(order)
    last_at = {c: T_END - rank * 600000 for rank, c in enumerate(order)}

    # Channel membership for the other users.
    member = {c: set(["busy"]) for c in chans}
    for u in users[1:]:
        for c in [LONG, IMG, THR] + r.sample(chans[3:], 20):
            member[c].add(u)

    # Post budget per channel (skewed), after fixed allocations.
    dm_counts = [r.randint(20, 60) for _ in range(N_DMS)]
    thread_replies = [r.randint(5, 40) for _ in range(N_THREADS)]
    fixed = LONG_POSTS + sum(dm_counts) + 600 + N_THREADS + sum(thread_replies)
    rest = [c for c in chans if c not in (LONG, IMG, THR)]
    weights = [1.0 / ((i + 1) ** 0.7) for i in range(len(rest))]
    r.shuffle(weights)
    wsum = sum(weights)
    budget = {c: max(3, int((TARGET_POSTS - fixed) * w / wsum)) for c, w in zip(rest, weights)}
    budget[LONG] = LONG_POSTS
    budget[IMG] = 600
    budget[THR] = N_THREADS

    lines = [{"type": "version", "version": 1},
             {"type": "team", "team": {"name": TEAM, "display_name": "Busy Team", "type": "O", "allow_open_invite": False}}]
    for i, c in enumerate(chans):
        label = {LONG: "Long history", IMG: "Image heavy", THR: "Active threads"}.get(c, r.choice(WORDS).capitalize())
        lines.append({"type": "channel", "channel": {"team": TEAM, "name": c, "display_name": "Busy %03d %s" % (i + 1, label), "type": ctype[c], "header": "", "purpose": ""}})
    for u in users:
        mine = [c for c in chans if u in member[c]]
        lines.append({"type": "user", "user": {
            "username": u, "email": "%s@example.test" % u, "password": pw, "first_name": u.capitalize(), "last_name": "Mock",
            "roles": "system_user", "tutorial_step": "999",
            "teams": [{"name": TEAM, "roles": "team_user", "channels": [{"name": c, "roles": "channel_user"} for c in mine]}]}})

    # Attachments.
    images, files = [], []
    for i in range(N_IMAGES):
        w, h = r.choice([(800, 600), (1280, 720), (1600, 1200), (1024, 1024)])
        name = "img-%03d.png" % (i + 1)
        with open(os.path.join(a.out, "data", name), "wb") as f:
            f.write(png(r, w, h))
        images.append(name)
    for i in range(N_FILES):
        name = "file-%03d.%s" % (i + 1, r.choice(["txt", "csv", "log"]))
        with open(os.path.join(a.out, "data", name), "w") as f:
            for _ in range(r.randint(400, 2500)):
                f.write(",".join(r.choice(WORDS) for _ in range(8)) + "\n")
        files.append(name)

    n_posts = 0
    n_replies = 0
    n_mentions_hist = 0
    for c in chans:
        n = max(1, int(budget[c] * scale))
        mem = sorted(member[c])
        end = last_at[c]
        span = end - T0
        stamps = sorted(r.sample(range(0, span // 1000), min(n, span // 1000)))
        stamps = [T0 + s * 1000 for s in stamps]
        stamps[-1] = end
        img_slots = set(r.sample(range(n), min(n, N_IMAGES))) if c == IMG else set()
        file_slots = set(r.sample(sorted(set(range(n)) - img_slots), min(N_FILES, max(0, n - len(img_slots))))) if c == IMG else set()
        ii = fi = 0
        for k, ts in enumerate(stamps):
            author = r.choice(mem)
            msg = text(r)
            if author != "busy" and r.random() < 0.01:
                msg = "@busy " + msg
                n_mentions_hist += 1
            post = {"team": TEAM, "channel": c, "user": author, "message": msg, "create_at": ts}
            if k in img_slots and ii < len(images):
                post["attachments"] = [{"path": images[ii]}]
                ii += 1
                if r.random() < 0.3 and ii < len(images):
                    post["attachments"].append({"path": images[ii]})
                    ii += 1
            elif k in file_slots and fi < len(files):
                post["attachments"] = [{"path": files[fi]}]
                fi += 1
            if c == THR:
                reps = []
                gap = max(1000, (stamps[k + 1] - ts) // 50) if k + 1 < len(stamps) else 60000
                for j in range(max(1, int(thread_replies[k % N_THREADS] * scale))):
                    reps.append({"user": r.choice(mem), "message": text(r, 3, 25), "create_at": ts + (j + 1) * gap})
                post["replies"] = reps
                n_replies += len(reps)
            elif c == IMG and k % 40 == 0:
                post["replies"] = [{"user": r.choice(mem), "message": text(r, 3, 20), "create_at": ts + (j + 1) * 1000} for j in range(6)]
                n_replies += 6
            lines.append({"type": "post", "post": post})
            n_posts += 1

    dms = []
    for i in range(N_DMS):
        other = users[i + 1]
        lines.append({"type": "direct_channel", "direct_channel": {"members": ["busy", other]}})
        dms.append(other)
    n_dm_posts = 0
    for i, other in enumerate(dms):
        n = max(1, int(dm_counts[i] * scale))
        end = T_END - (i + 1) * 420000
        for k in range(n):
            ts = end - (n - 1 - k) * 3600000 - r.randint(0, 900) * 1000
            lines.append({"type": "direct_post", "direct_post": {"channel_members": ["busy", other], "user": r.choice(["busy", other]), "message": text(r, 3, 30), "create_at": ts}})
            n_dm_posts += 1

    jsonl = os.path.join(a.out, "import.jsonl")
    with open(jsonl, "w") as f:
        for line in lines:
            f.write(json.dumps(line, separators=(",", ":")) + "\n")
    zpath = os.path.join(a.out, "busy-import.zip")
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_STORED) as z:
        z.write(jsonl, "import.jsonl")
        for name in images + files:
            z.write(os.path.join(a.out, "data", name), "data/" + name)

    sizes = {n: os.path.getsize(os.path.join(a.out, "data", n)) for n in images + files}
    manifest = {
        "seed": a.seed, "scale": scale, "team": TEAM, "users": len(users), "channels": len(chans),
        "private_channels": sum(1 for c in chans if ctype[c] == "P"), "dms": len(dms),
        "channel_posts": n_posts, "thread_replies": n_replies, "dm_posts": n_dm_posts,
        "messages_total": n_posts + n_replies + n_dm_posts, "historical_mentions_of_busy": n_mentions_hist,
        "long_channel": {"name": LONG, "posts": max(1, int(LONG_POSTS * scale))},
        "image_channel": IMG, "thread_channel": THR, "threads": N_THREADS,
        "images": len(images), "image_bytes": sum(sizes[n] for n in images),
        "files": len(files), "file_bytes": sum(sizes[n] for n in files),
        "recency_order_top20": order[:20], "archive_bytes": os.path.getsize(zpath),
    }
    with open(os.path.join(a.out, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=1)
    print(json.dumps(manifest))


if __name__ == "__main__":
    main()

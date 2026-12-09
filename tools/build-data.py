"""Build the compact replay index from the attachment's long session.

The attachment ships `session.json` (3.75 MB): 180 records, each carrying a
20 800-byte duplicated "interface material" blob.  Replaying one step used to
download the whole file.  This script keeps only what a read-only replay needs:

* the ordered action log (one small pair per step) -- the same observable
  actions the participant performed,
* a state checkpoint every 10 steps (model / preference / view triplet),
* notes (host hints / participant explanations) kept *outside* the action log.

It also verifies, for all 180 steps, that reducing the action log reproduces
exactly the `state` string recorded in the attachment.

Usage:  python3 tools/build-data.py
Writes: dist/replay-index.json, dist/new-round.json, dist/sessions.json
"""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
DIST = ROOT / "dist"

CHECKPOINT_EVERY = 10

# ---------------------------------------------------------------- semantics
# Mirrors the reducer implemented in dist/app.js.  Keep the two in sync.


def initial_state() -> dict:
    return {"model": "", "pref": "上午", "view": "目录"}


def apply_action(state: dict, action) -> dict:
    """Apply one observable action to the prototype state (pure)."""
    kind = action[0]
    arg = action[1] if len(action) > 1 else None
    if kind == "enter":
        state["view"] = "目录"
    elif kind == "error":
        state["view"] = "配件"
    elif kind == "back":
        state["view"] = "目录"
    elif kind == "model":
        state["model"] = arg
        state["pref"] = "上午"  # a new virtual order always starts in the morning
        state["view"] = "目录"
    elif kind == "order":
        state["pref"] = arg
        state["view"] = "订单"
    elif kind == "done":
        state["view"] = "完成"
    elif kind == "exit":
        pass  # recorded marker only; the session simply stops growing
    else:  # pragma: no cover - defensive
        raise ValueError(f"unknown action kind: {action!r}")
    return state


def label(state: dict) -> str:
    """Human-readable scene label, matching the attachment's `state` strings."""
    model, pref, view = state["model"], state["pref"], state["view"]
    if view == "完成":
        return f"完成 · {model} · {pref}"
    if view == "订单":
        return f"订单 · {model} · {pref}"
    if view == "退出":
        return f"退出 · {model} · {pref}" if model else "退出"
    if view == "配件":
        return f"配件 · 保护套 · {pref}"
    if model == "M17":
        return f"目录 · {model} · {pref}"
    if model:
        return f"浏览 · {model} · {pref}"
    return "目录 · 上午"


def state_triplet(state: dict) -> list:
    return [state["model"], state["pref"], state["view"]]


def state_from_triplet(triplet) -> dict:
    return {"model": triplet[0], "pref": triplet[1], "view": triplet[2]}


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def dedupe_source(session_path: Path) -> list:
    """Return actions + labels from the attachment session, checking integrity."""
    records = json.loads(session_path.read_text(encoding="utf-8"))
    actions = json.loads((TOOLS / "actions.json").read_text(encoding="utf-8"))
    if len(records) != len(actions):
        raise SystemExit(f"session/actions length mismatch: {len(records)} vs {len(actions)}")
    state = initial_state()
    labels = []
    for i, action in enumerate(actions, 1):
        apply_action(state, action)
        got = label(state)
        want = records[i - 1]["state"]
        if got != want:
            raise SystemExit(
                f"reducer mismatch at action {i}: got {got!r}, want {want!r}, action {action!r}"
            )
        labels.append(got)
    return actions, labels


def build_index(session_id: str, title: str, actions, labels, notes, *, ended=True):
    state = initial_state()
    checkpoints = {"0": state_triplet(state)}
    for i, action in enumerate(actions, 1):
        apply_action(state, action)
        if i % CHECKPOINT_EVERY == 0:
            checkpoints[str(i)] = state_triplet(state)
    return {
        "version": 1,
        "id": session_id,
        "title": title,
        "total": len(actions),
        "checkpointEvery": CHECKPOINT_EVERY,
        "initial": state_triplet(initial_state()),
        "actions": actions,
        "checkpoints": checkpoints,
        "notes": notes,
        "ended": ended,
        "integrity": {
            "sha256": sha256("\n".join(labels)),
            "states": len(labels),
        },
    }


def main() -> None:
    DIST.mkdir(exist_ok=True)
    long_actions, long_labels = dedupe_source(TOOLS / "session.json")

    # 1) the attachment's long session, compacted (the 142/143/144 flow lives here)
    long_index = build_index(
        "long-archive",
        "附件长会次（180 动作）",
        long_actions,
        long_labels,
        notes=[
            {"atAction": 141, "role": "主持", "text": "先到这里，我做个标记。"},
            {"atAction": 142, "role": "主持", "text": "请确认一下目前看到的目录与型号。"},
            {"atAction": 143, "role": "本人", "text": "订单先放上午，之后想改到晚间。"},
            {"atAction": 144, "role": "主持", "text": "完成后我会退出采集。"},
        ],
    )
    (DIST / "replay-index.json").write_text(
        json.dumps(long_index, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )

    # 2) the newly recorded round (目录 -> 误入配件 -> 返回 -> M17 -> 上午改晚间 -> 退出)
    actions = [
        ["enter"],
        ["error"],
        ["back"],
        ["model", "M17"],
        ["order", "晚间"],
        ["done"],
        ["exit"],
    ]
    state = initial_state()
    labels = []
    for action in actions:
        apply_action(state, action)
        labels.append(label(state))
    new_index = build_index(
        "new-round",
        "本轮新会次：目录 → 误入配件 → 返回 → M17 → 晚间",
        actions,
        labels,
        notes=[
            {"atAction": 1, "role": "主持", "text": "请从中控台进入产品目录。"},
            {"atAction": 2, "role": "本人", "text": "我先点进了配件页，那里没有 M17。"},
        ],
    )
    (DIST / "new-round.json").write_text(
        json.dumps(new_index, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )

    # 3) session metadata index (seeded sessions + runtime local sessions are merged in the UI)
    sessions = [
        {
            "id": "new-round",
            "title": new_index["title"],
            "total": new_index["total"],
            "recorded": True,
            "ended": True,
            "data": "new-round.json",
            "summary": "进入目录 → 误入配件页 → 返回目录 → 选择 M17 → 订单上午改晚间 → 完成 → 退出",
        },
        {
            "id": "long-archive",
            "title": long_index["title"],
            "total": long_index["total"],
            "recorded": True,
            "ended": True,
            "data": "replay-index.json",
            "summary": "180 个动作；第 142 目录·M17·上午，第 143 订单·M17·晚间，第 144 完成·M17·晚间",
        },
    ]
    (DIST / "sessions.json").write_text(
        json.dumps(sessions, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )

    for path in ("replay-index.json", "new-round.json", "sessions.json"):
        size = (DIST / path).stat().st_size
        print(f"{path}: {size} bytes")
    print(f"reducer reproduced all {len(long_labels)} recorded states")
    print(f"checkpoints: {sorted(int(k) for k in long_index['checkpoints'])}")


if __name__ == "__main__":
    main()

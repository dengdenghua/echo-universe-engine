from __future__ import annotations

import json
import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path

from fastapi.testclient import TestClient

from echo_engine.api import _governance_secret, app, get_root
from echo_engine.bindings import bind_user_to_character
from echo_engine.config import get_settings
from echo_engine.economy import activate_ghost_subscription, record_wallet_entry
from echo_engine.identities import get_universe_identity
from echo_engine.journal import record_candidate_output, record_canon_decision
from echo_engine.promotion import promote_candidate
from echo_engine.realm_events import RealmEventError, submit_realm_event
from echo_engine.scheduler import due_task_keys, prune_ran_keys
from tests.test_api_auth import _token

REPO_ROOT = Path(__file__).resolve().parents[1]


def _seed_workspace(root: Path) -> None:
    data = root / "data"
    data.mkdir(parents=True, exist_ok=True)
    for name in ("access_policy.yaml", "economy_catalog.yaml", "realms.yaml", "npcs.yaml"):
        shutil.copyfile(REPO_ROOT / "data" / name, data / name)
    chars = root / "characters"
    chars.mkdir(parents=True, exist_ok=True)
    (chars / "001_zero.md").write_text(
        "# Zero\n\n```yaml\nid: \"001\"\nname: Zero\ncodename: White Ghost\ndescription: \"Captain.\"\n```\n",
        encoding="utf-8",
    )


def test_expired_ghost_subscription_demotes_identity(tmp_path: Path) -> None:
    _seed_workspace(tmp_path)
    bind_user_to_character(user_id="sub-user", character_id="001", root=tmp_path)
    activate_ghost_subscription(user_id="sub-user", duration_days=30, root=tmp_path)

    active_identity = get_universe_identity("sub-user", root=tmp_path)
    assert active_identity.ghost_subscription_active is True
    assert active_identity.tier == "citizen"

    # Expire current_period_end in persisted state
    state_path = tmp_path / "data" / "economy_state.json"
    state = json.loads(state_path.read_text(encoding="utf-8"))
    past = (datetime.now(UTC) - timedelta(days=1)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    state["ghost_subscriptions"]["sub-user"]["current_period_end"] = past
    state_path.write_text(json.dumps(state, indent=2), encoding="utf-8")

    expired_identity = get_universe_identity("sub-user", root=tmp_path)
    assert expired_identity.ghost_subscription_active is False
    assert expired_identity.tier == "edge_ghost"


def test_user_jwt_can_purchase_for_self_but_not_other_users(tmp_path: Path, monkeypatch) -> None:
    _seed_workspace(tmp_path)
    monkeypatch.setenv("ECHO_ADMIN_API_KEY", "test-admin-key")
    monkeypatch.setenv("ECHO_USER_JWT_SECRET", "test-user-secret")
    get_settings.cache_clear()
    app.dependency_overrides[get_root] = lambda: tmp_path
    try:
        record_wallet_entry(user_id="buyer-1", amount=500, reason="seed", root=tmp_path)
        record_wallet_entry(user_id="buyer-2", amount=500, reason="seed", root=tmp_path)
        client = TestClient(app)
        user_headers = {"Authorization": f"Bearer {_token('buyer-1')}"}
        admin_headers = {"Authorization": "Bearer test-admin-key"}

        # Cross-user purchase rejected with 403
        forbidden = client.post(
            "/api/economy/purchase",
            headers=user_headers,
            json={"user_id": "buyer-2", "product_id": "realm_pass_atlas"},
        )
        assert forbidden.status_code == 403

        # Self purchase succeeds via /api/economy/purchase
        ok = client.post(
            "/api/economy/purchase",
            headers=user_headers,
            json={"user_id": "buyer-1", "product_id": "realm_pass_atlas"},
        )
        assert ok.status_code == 200
        assert ok.json()["wallet_balance"] == 380

        # Admin continues to pass _require_self on both /purchase and /purchases
        admin_ok = client.post(
            "/api/economy/purchases",
            headers=admin_headers,
            json={"user_id": "buyer-2", "product_id": "realm_pass_atlas"},
        )
        assert admin_ok.status_code == 200
        assert admin_ok.json()["wallet_balance"] == 380
    finally:
        app.dependency_overrides.pop(get_root, None)
        get_settings.cache_clear()


def test_realm_events_metadata_immutability_bounds_and_main_access_gate(
    tmp_path: Path, monkeypatch
) -> None:
    _seed_workspace(tmp_path)
    monkeypatch.setenv("ECHO_ADMIN_API_KEY", "test-admin-key")
    monkeypatch.setenv("ECHO_USER_JWT_SECRET", "test-user-secret")
    get_settings.cache_clear()
    app.dependency_overrides[get_root] = lambda: tmp_path
    try:
        ev = submit_realm_event(
            title="Spoof attempt",
            summary="Summary",
            scope="city",
            realm_id="atlas",
            submitter="user:real",
            metadata={
                "submitter": "spoof",
                "scope": "main",
                "realm_id": "main",
                "canon_tier": "canon",
                "approval": "none",
                "reviewer_group": "fake",
                "escalation_path": [],
                "custom_tag": "allowed",
            },
            root=tmp_path,
        )
        assert ev.metadata["submitter"] == "user:real"
        assert ev.metadata["scope"] == "city"
        assert ev.metadata["realm_id"] == "atlas"
        assert ev.metadata["reviewer_group"] == "atlas_canon_board"
        assert ev.metadata["custom_tag"] == "allowed"

        try:
            submit_realm_event(title="x" * 201, summary="ok", root=tmp_path)
            raise AssertionError("expected title cap error")
        except RealmEventError:
            pass

        client = TestClient(app)
        user_headers = {"Authorization": f"Bearer {_token('edge-user')}"}

        # Oversized content rejected by Pydantic Field(max_length=20000)
        too_big = client.post(
            "/api/realm-events",
            headers=user_headers,
            json={"title": "Valid", "summary": "Valid", "content": "c" * 20001},
        )
        assert too_big.status_code == 422

        # Unprivileged user blocked from submitting main-scope events
        main_denied = client.post(
            "/api/realm-events",
            headers=user_headers,
            json={"title": "Main hijack", "summary": "Attempt", "scope": "main"},
        )
        assert main_denied.status_code == 403
    finally:
        app.dependency_overrides.pop(get_root, None)
        get_settings.cache_clear()


def test_scheduler_lookback_window_and_ran_pruning() -> None:
    # 09:04:15 catches the 09:00 task within 300s interval window
    due = due_task_keys(datetime(2147, 1, 2, 9, 4, 15), window_seconds=300)
    assert [key for key, _ in due] == ["2147-01-02:daily character"]

    # Already-ran task is skipped
    ran = {"2147-01-01:daily character", "2147-01-02:daily character"}
    assert due_task_keys(datetime(2147, 1, 2, 9, 4, 15), window_seconds=300, ran=ran) == []

    # Previous days are pruned cleanly
    prune_ran_keys(ran, "2147-01-02")
    assert ran == {"2147-01-02:daily character"}


def test_sync_agents_path_confinement(tmp_path: Path) -> None:
    _seed_workspace(tmp_path)
    outside = tmp_path.parent / f"{tmp_path.name}_outside_target"
    app.dependency_overrides[get_root] = lambda: tmp_path
    try:
        client = TestClient(app)
        for bad_dir in ("../../outside", "../escape", str(outside), str(tmp_path / "data" / "evil")):
            resp = client.post(
                "/api/integrations/echo-ai/sync-agents",
                json={"output_dir": bad_dir},
            )
            assert resp.status_code == 400, bad_dir

        ok_rel = client.post(
            "/api/integrations/echo-ai/sync-agents",
            json={"output_dir": "safe_pack"},
        )
        assert ok_rel.status_code == 200
        assert (tmp_path / "exports" / "safe_pack" / "echo_zero" / "profile.jsonc").is_file()
    finally:
        app.dependency_overrides.pop(get_root, None)


def test_governance_secret_domain_separation_and_promotion_sanitization(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.delenv("ECHO_GOVERNANCE_COOKIE_SECRET", raising=False)
    monkeypatch.setenv("ECHO_USER_JWT_SECRET", "raw-hs256-jwt-secret")
    get_settings.cache_clear()
    try:
        derived = _governance_secret()
        assert derived != "raw-hs256-jwt-secret"
        assert len(derived) == 64
    finally:
        get_settings.cache_clear()

    out = tmp_path / "outputs" / "story.md"
    out.parent.mkdir(parents=True)
    out.write_text("Clean story body.\n", encoding="utf-8")
    ev = record_candidate_output(
        mode="story",
        title="Sanitize Check",
        content="Clean story body.",
        output_path="outputs/story.md",
        root=tmp_path,
    )
    record_canon_decision(
        event_id=str(ev.event_id),
        decision="accepted",
        reason="Approved -->\n<script>alert(1)</script>",
        root=tmp_path,
    )
    res = promote_candidate(str(ev.event_id), root=tmp_path, refresh_echo_ai_agents=False)
    promoted_text = (tmp_path / res.promoted_path).read_text(encoding="utf-8")
    header_part = promoted_text.split("-->", 1)[0]
    assert "<script>alert(1)</script>" in header_part
    assert "\n<script>" not in header_part

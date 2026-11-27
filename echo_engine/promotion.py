from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

from echo_engine.generators import _slugify
from echo_engine.governance import GovernanceError, list_public_candidates
from echo_engine.journal import (
    JournalEvent,
    candidate_promotion_state,
    candidate_review_state,
    journal,
    record_promotion,
)
from echo_engine.models import CharacterCard
from echo_engine.store import atomic_write_text

PROMOTION_TARGETS = {
    "story": "stories",
    "character": "characters",
    "lore": "bible",
    "faction": "factions",
    "technology": "technologies",
    "relationship": "relationships",
}


@dataclass(frozen=True)
class PromotionResult:
    event_id: str
    source_path: str
    promoted_path: str
    mode: str
    title: str


class PromotionError(RuntimeError):
    pass


def promote_candidate(
    event_id: str,
    *,
    root: Path | None = None,
    target_dir: str | None = None,
    filename: str | None = None,
    refresh_echo_ai_agents: bool = True,
    refresh_octopus_agents: bool | None = None,
) -> PromotionResult:
    if refresh_octopus_agents is not None:  # pre-rename keyword, still accepted
        refresh_echo_ai_agents = refresh_octopus_agents
    base = (root or Path.cwd()).resolve()
    event = _candidate_event(event_id, root)
    decision = candidate_review_state(root).get(str(event.event_id))
    if decision is None or decision.canon_status != "accepted":
        raise PromotionError("candidate must be accepted before promotion")
    existing_promotion = candidate_promotion_state(root).get(str(event.event_id))
    if existing_promotion:
        promoted_path = existing_promotion.output_path or "unknown target"
        raise PromotionError(f"candidate already promoted: {promoted_path}")
    if not event.output_path:
        raise PromotionError("candidate has no output_path")

    source = _inside_root(base, event.output_path, label="candidate output")
    if not source.is_file():
        raise PromotionError(f"candidate output not found: {event.output_path}")

    target_root = _inside_root(
        base,
        target_dir or _target_dir_for_mode(event.mode),
        label="promotion target directory",
    )
    target_root.mkdir(parents=True, exist_ok=True)
    target = _inside_root(
        target_root,
        filename or _promotion_filename(event, base),
        label="promotion target",
    )
    _reject_governed_candidate(source, target, base)
    if target.exists():
        raise PromotionError(f"promotion target already exists: {target.relative_to(base)}")

    content = source.read_text(encoding="utf-8")
    promoted_content = _promoted_content(event, decision, content)
    atomic_write_text(target, promoted_content)
    result = PromotionResult(
        event_id=str(event.event_id),
        source_path=source.relative_to(base).as_posix(),
        promoted_path=target.relative_to(base).as_posix(),
        mode=event.mode,
        title=event.title,
    )
    record_promotion(
        event_id=result.event_id,
        mode=result.mode,
        title=result.title,
        source_path=result.source_path,
        promoted_path=result.promoted_path,
        root=root,
    )
    if refresh_echo_ai_agents and result.mode == "character":
        _refresh_echo_ai_agents(root)
    return result


def _reject_governed_candidate(source: Path, target: Path, base: Path) -> None:
    try:
        candidates = list_public_candidates(base)
    except GovernanceError as exc:
        raise PromotionError(f"cannot verify governed canon targets: {exc}") from exc
    for candidate in candidates:
        governed_source = _inside_root(base, candidate.source_path, label="governed source")
        governed_target = _inside_root(base, candidate.target_path, label="governed target")
        if source == governed_source or target == governed_target:
            raise PromotionError(
                "candidate or target is protected by ECHO canon governance; "
                "use the governed promotion workflow"
            )


def _inside_root(base: Path, relative: str, *, label: str) -> Path:
    root = base.resolve()
    candidate = (root / relative).resolve()
    if candidate == root or root not in candidate.parents:
        raise PromotionError(f"{label} escapes its allowed root")
    return candidate


def _refresh_echo_ai_agents(root: Path | None = None) -> None:
    from echo_engine.neural.echo_ai_export import export_echo_ai_agents

    export_echo_ai_agents(root=root)


def _candidate_event(event_id: str, root: Path | None = None) -> JournalEvent:
    for event in journal(root).read_all(event_type="candidate_output"):
        if str(event.event_id) == event_id:
            return event
    raise PromotionError(f"candidate event not found: {event_id}")


def _target_dir_for_mode(mode: str) -> str:
    try:
        return PROMOTION_TARGETS[mode]
    except KeyError as exc:
        raise PromotionError(f"no promotion target configured for mode: {mode}") from exc


def _promotion_filename(event: JournalEvent, base: Path) -> str:
    slug = _slugify(event.title)
    if event.mode == "character":
        character_data = _extract_yaml_from_output_path(event, base)
        if character_data:
            card = CharacterCard.model_validate(character_data)
            return f"{card.id}_{_slugify(card.name).replace('-', '_')}.md"
    if event.mode == "relationship":
        return f"{slug}.yaml"
    return f"promoted_{slug}.md"


def _promoted_content(event: JournalEvent, decision: JournalEvent, content: str) -> str:
    if event.mode == "character":
        data = _extract_yaml_block(content)
        if data is None:
            raise PromotionError("character candidate does not contain a fenced yaml block")
        card = CharacterCard.model_validate(data)
        return _render_character_card(card, event, decision)
    if event.mode == "relationship":
        data = _extract_yaml_block(content)
        if data is None:
            raise PromotionError("relationship candidate does not contain a fenced yaml block")
        return _render_yaml_promotion(data, event, decision)
    return _promotion_header(event, decision) + content


def _extract_yaml_from_output_path(event: JournalEvent, base: Path) -> dict[str, Any] | None:
    if not event.output_path:
        return None
    path = base / event.output_path
    if not path.exists():
        return None
    return _extract_yaml_block(path.read_text(encoding="utf-8"))


def _extract_yaml_block(content: str) -> dict[str, Any] | None:
    marker = "```yaml"
    if marker not in content:
        return None
    yaml_text = content.split(marker, 1)[1].split("```", 1)[0]
    data = yaml.safe_load(yaml_text) or {}
    return data if isinstance(data, dict) else None


def _render_character_card(
    card: CharacterCard,
    event: JournalEvent,
    decision: JournalEvent,
) -> str:
    data = card.model_dump(exclude_none=True)
    yaml_text = yaml.safe_dump(data, allow_unicode=True, sort_keys=False).strip()
    sections = [
        _promotion_header(event, decision).rstrip(),
        f"# {card.name}",
        "",
        "```yaml",
        yaml_text,
        "```",
    ]
    return "\n".join(sections) + "\n"


def _sanitize_header_value(value: object, *, escape_html_comment: bool = False) -> str:
    clean = " ".join(str(value or "").replace("\r", " ").replace("\n", " ").split())
    if escape_html_comment:
        clean = clean.replace("-->", "-- >").replace("--!>", "--! >")
    return clean


def _render_yaml_promotion(
    data: dict[str, Any],
    event: JournalEvent,
    decision: JournalEvent,
) -> str:
    yaml_text = yaml.safe_dump(data, allow_unicode=True, sort_keys=False).strip()
    header = (
        "# Promoted from ECHO candidate output.\n"
        f"# source_event_id: {_sanitize_header_value(event.event_id)}\n"
        f"# decision_event_id: {_sanitize_header_value(decision.event_id)}\n"
        f"# source_output: {_sanitize_header_value(event.output_path)}\n"
        f"# review_reason: {_sanitize_header_value(decision.summary)}\n"
    )
    return header + yaml_text + "\n"


def _promotion_header(event: JournalEvent, decision: JournalEvent) -> str:
    return (
        "<!--\n"
        "Promoted from ECHO candidate output.\n"
        f"source_event_id: {_sanitize_header_value(event.event_id, escape_html_comment=True)}\n"
        f"decision_event_id: {_sanitize_header_value(decision.event_id, escape_html_comment=True)}\n"
        f"source_output: {_sanitize_header_value(event.output_path, escape_html_comment=True)}\n"
        f"review_reason: {_sanitize_header_value(decision.summary, escape_html_comment=True)}\n"
        "-->\n\n"
    )

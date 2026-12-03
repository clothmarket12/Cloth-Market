#!/usr/bin/env python3
"""Validate the v3.16/v3.19 project-control records against the actual files.

Replaces the phantom validator previously referenced by
run_static_m0_m3.sh and LOCAL_CHECK_RESULTS_v3_19.txt (SYS5-CI-003).
Every check is computed from the current tree; no hardcoded PASS lines.
Exit code 0 only when every check passes.
"""
import csv
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FAILURES = []


def check(name: str, ok: bool, detail: str) -> None:
    print(f"{'PASS' if ok else 'FAIL'}: {detail}")
    if not ok:
        FAILURES.append(name)


def rows_csv(rel: str):
    with open(ROOT / rel, newline="", encoding="utf-8-sig") as fh:
        return list(csv.DictReader(fh))


def main() -> int:
    # 1. RTM: 161 unique requirements, 158 MUST / 3 SHOULD.
    rtm = rows_csv("00_AI_AGENT_GUIDE/REQUIREMENT_TRACEABILITY_v3_16.csv")
    req_ids = [r["requirement_id"].strip() for r in rtm if r["requirement_id"].strip()]
    prio = {}
    for r in rtm:
        p = (r.get("priority") or "").strip()
        prio[p] = prio.get(p, 0) + 1
    check(
        "rtm-count",
        len(set(req_ids)) == 161,
        f"{len(set(req_ids))} unique SRS requirements; priority counts "
        f"{prio.get('MUST', 0)} MUST / {prio.get('SHOULD', 0)} SHOULD",
    )

    # 2. Owner approval SRS-APP-000 recorded on 2026-12-04.
    reg = rows_csv("10_PROJECT_CONTROL_v3_19/SRS_FORMAL_APPROVAL_REGISTER_v3_19.csv")
    owner = [r for r in reg if r.get("approval_id", "").strip() == "SRS-APP-000"
             and "Owner" in r.get("approver_role", "")]
    check(
        "owner-approval",
        bool(owner) and owner[0].get("decision", "").strip().upper().startswith("APPROVED")
        and owner[0].get("approval_date", "").strip() == "2026-12-04",
        "SRS-APP-000 owner approval recorded on 2026-12-04",
    )

    # 3. Independent role/country approvals remain pending.
    pending = [r for r in reg if r.get("approval_id", "").strip() != "SRS-APP-000"
               and not r.get("decision", "").strip().upper().startswith("APPROVED")]
    check("independent-pending", len(pending) >= 1,
          f"{len(pending)} independent role/country approvals remain pending")

    # 4. All 17 gate closure plans owner-authorized; states remain OPEN/PROPOSED.
    gates = rows_csv("10_PROJECT_CONTROL_v3_19/OPEN_GATE_ACTION_TRACKER_v3_19.csv")
    auth_ok = all("APPROVED IN PRINCIPLE" in (g.get("project_owner_authorization") or "")
                  for g in gates)
    state_ok = all((g.get("gate_closure_status_after_owner_approval") or "").startswith("OPEN")
                   or "PROPOSED" in (g.get("gate_closure_status_after_owner_approval") or "")
                   for g in gates)
    check("gates", len(gates) == 17 and auth_ok and state_ok,
          f"all {len(gates)} gate closure plans owner-authorized; all gate closure states remain OPEN/PROPOSED")

    # 5. Acceptance-test register: unique plans, all NOT_RUN.
    acc = rows_csv("10_PROJECT_CONTROL_v3_19/ACCEPTANCE_TEST_EXECUTION_REGISTER_v3_19.csv")
    tc_ids = [r["test_case_id"].strip() for r in acc if r.get("test_case_id", "").strip()]
    not_run = all((r.get("execution_status") or "").strip() == "NOT_RUN" for r in acc)
    check("acceptance", len(set(tc_ids)) == len(tc_ids) and not_run,
          f"{len(set(tc_ids))} unique acceptance-test plans; all remain NOT_RUN")

    # 6. Owner reservations preserve required approvals.
    reserv = "independent" in (owner[0].get("conditions_or_reservations") or "").lower() if owner else False
    check("reservations", reserv,
          "owner reservations preserve required legal/provider/domain/runtime approvals")

    # 7. Document-register paths resolve (non-section rows).
    dreg = rows_csv("DOCUMENT_REGISTER_v3_19.csv")
    paths = [r["path"].strip() for r in dreg
             if r.get("path", "").strip() and not r["path"].startswith("(section")]
    missing = [p for p in paths if not (ROOT / p).exists()]
    check("register-paths", not missing,
          f"{len(paths) - len(missing)} current document-register paths resolve"
          + (f"; missing: {missing}" if missing else ""))

    print("NOT CLAIMED: independent sign-offs, runtime tests, PostgreSQL/RLS, PHPUnit, "
          "provider certification or release acceptance")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    sys.exit(main())

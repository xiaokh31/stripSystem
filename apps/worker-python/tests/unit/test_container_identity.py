"""FILE-UPLOAD-03 container number / consolidated rule.

Synthetic container numbers only cover boundary logic; the real-sample proofs
(ECMU6316061B.xls, ZCSU9025988B) belong in the parser tests.
"""

from worker_python.parser.container_identity import (
    CONTAINER_NO_FILENAME_MISMATCH,
    CONTAINER_NO_SUFFIX_UNKNOWN,
    resolve_container_identity,
)


def test_filename_b_marks_consolidated_and_is_dropped() -> None:
    identity = resolve_container_identity("TEST1234567", "TEST1234567B.xls")
    assert identity.containerNo == "TEST1234567"
    assert identity.containerSource == "content"
    assert identity.consolidated is True
    assert identity.consolidatedSource == "filename"
    assert identity.issues == ()


def test_content_b_marks_consolidated() -> None:
    identity = resolve_container_identity("CONTAINERS TEST1234567B", "plan.xlsx")
    assert identity.containerNo == "TEST1234567"
    assert identity.consolidatedSource == "content"


def test_filename_only_fallback() -> None:
    identity = resolve_container_identity(None, "TEST1234567B unloading plan.xlsx")
    assert identity.containerNo == "TEST1234567"
    assert identity.containerSource == "filename"
    assert identity.consolidated is True


def test_no_b_is_not_consolidated() -> None:
    identity = resolve_container_identity("TEST1234567", "TEST1234567 UNLOADING PLAN.xlsx")
    assert identity.containerNo == "TEST1234567"
    assert identity.consolidated is False
    assert identity.consolidatedSource is None


def test_content_wins_on_mismatch_and_ignores_filename_marker() -> None:
    identity = resolve_container_identity("TEST1234567", "TEST7654321B.xls")
    assert identity.containerNo == "TEST1234567"
    assert identity.consolidated is False
    assert identity.issue_codes == (CONTAINER_NO_FILENAME_MISMATCH,)


def test_other_suffix_letter_is_kept_and_warned() -> None:
    identity = resolve_container_identity(None, "TEST1234567C.xlsx")
    assert identity.containerNo == "TEST1234567C"
    assert identity.consolidated is False
    assert identity.issue_codes == (CONTAINER_NO_SUFFIX_UNKNOWN,)


def test_missing_everywhere() -> None:
    identity = resolve_container_identity(None, "plan.xlsx")
    assert identity.containerNo is None
    assert identity.consolidated is False

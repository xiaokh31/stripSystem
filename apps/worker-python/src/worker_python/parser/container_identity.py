"""Container number and consolidated-container marker (FILE-UPLOAD-03).

Business rule confirmed 2026-12-11, for every parser (built-in and parser profile):

1. The system container number is always the 11-character number without the
   trailing ``B``. ``ECMU6316061B`` in a file name and ``ECMU6316061`` in the
   sheet are the same container.
2. A ``B`` directly after the 11 characters, in the file name or in the content,
   marks a consolidated container (goods partly unloaded in the US and carried on
   by 53-foot trailer). No ``B`` in either place means not consolidated.
   - When content and file name carry different 11-character numbers, the content
     wins and ``CONTAINER_NO_FILENAME_MISMATCH`` is reported.
   - Any other trailing letter is kept as part of the number, is not a
     consolidated marker, and is reported as ``CONTAINER_NO_SUFFIX_UNKNOWN``.

``filename`` must be the user's original upload file name, never the storage name.
This module is the only implementation of the rule; parsers must call it instead of
matching container numbers themselves.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

CONSOLIDATED_SUFFIX = "B"
CONTAINER_NO_FILENAME_MISMATCH = "CONTAINER_NO_FILENAME_MISMATCH"
CONTAINER_NO_SUFFIX_UNKNOWN = "CONTAINER_NO_SUFFIX_UNKNOWN"
CONTAINER_IDENTITY_WARNING_CODES = frozenset(
    {CONTAINER_NO_FILENAME_MISMATCH, CONTAINER_NO_SUFFIX_UNKNOWN}
)

# Four owner letters, seven digits, then at most one letter. The letter is only
# captured when no further letter or digit follows, so "ECMU6316061BX" is not read
# as "ECMU6316061" + "B".
CONTAINER_TOKEN_PATTERN = re.compile(
    r"(?<![A-Z0-9])([A-Z]{4}\d{7})([A-Z])?(?![A-Z0-9])"
)

Source = Literal["content", "filename"]


@dataclass(frozen=True)
class ContainerToken:
    base: str
    suffix: str | None

    @property
    def consolidated(self) -> bool:
        return self.suffix == CONSOLIDATED_SUFFIX

    @property
    def system_number(self) -> str:
        """Number stored by the system: ``B`` dropped, other letters kept."""

        if self.suffix is None or self.consolidated:
            return self.base
        return f"{self.base}{self.suffix}"


@dataclass(frozen=True)
class ContainerIdentityIssue:
    code: str
    source: Source


@dataclass(frozen=True)
class ContainerIdentity:
    containerNo: str | None
    containerSource: Source | None
    consolidated: bool
    consolidatedSource: Source | None
    issues: tuple[ContainerIdentityIssue, ...]

    @property
    def issue_codes(self) -> tuple[str, ...]:
        return tuple(issue.code for issue in self.issues)


def find_container_token(text: object) -> ContainerToken | None:
    """Return the first container token in ``text`` (case-insensitive)."""

    if text is None:
        return None
    match = CONTAINER_TOKEN_PATTERN.search(str(text).upper())
    if match is None:
        return None
    return ContainerToken(base=match.group(1), suffix=match.group(2))


def resolve_container_identity(
    content: object | None,
    filename: str | None,
) -> ContainerIdentity:
    """Apply the container number / consolidated rule to content and file name.

    ``content`` is the raw text the parser found next to the container label (or a
    mapped cell); ``filename`` is the original upload file name.
    """

    content_token = find_container_token(content)
    filename_token = find_container_token(_filename_stem(filename))
    issues: list[ContainerIdentityIssue] = []

    sources: tuple[tuple[ContainerToken | None, Source], ...] = (
        (content_token, "content"),
        (filename_token, "filename"),
    )
    for token, source in sources:
        if token is not None and token.suffix is not None and not token.consolidated:
            issues.append(
                ContainerIdentityIssue(code=CONTAINER_NO_SUFFIX_UNKNOWN, source=source)
            )

    if content_token is not None:
        primary: ContainerToken | None = content_token
        container_source: Source | None = "content"
        if filename_token is not None and filename_token.base != content_token.base:
            issues.append(
                ContainerIdentityIssue(
                    code=CONTAINER_NO_FILENAME_MISMATCH, source="filename"
                )
            )
            # A file name that names a different container says nothing about
            # this one, so its marker is not used.
            filename_token = None
    else:
        primary = filename_token
        container_source = "filename" if filename_token is not None else None

    consolidated_source: Source | None = None
    if content_token is not None and content_token.consolidated:
        consolidated_source = "content"
    elif filename_token is not None and filename_token.consolidated:
        consolidated_source = "filename"

    return ContainerIdentity(
        containerNo=primary.system_number if primary is not None else None,
        containerSource=container_source,
        consolidated=consolidated_source is not None,
        consolidatedSource=consolidated_source,
        issues=tuple(issues),
    )


def _filename_stem(filename: str | None) -> str | None:
    if not filename:
        return None
    # Only the last path component counts, and the extension is not part of it.
    name = re.split(r"[\\/]", filename)[-1]
    return re.sub(r"\.(xlsx|xlsm|xls)$", "", name, flags=re.IGNORECASE)

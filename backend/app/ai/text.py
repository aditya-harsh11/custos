"""Text helpers: matching quotes fairly and wrapping untrusted text."""

import re
import secrets
import unicodedata

_QUOTES = str.maketrans(
    {
        "‘": "'",
        "’": "'",
        "‚": "'",
        "‛": "'",
        "“": '"',
        "”": '"',
        "„": '"',
        "‟": '"',
        "–": "-",
        "—": "-",
        "−": "-",
        " ": " ",
    }
)
_MARKDOWN = re.compile(r"[*_`#>~]+")
_SPACES = re.compile(r"\s+")
_NON_WORD = re.compile(r"[^a-z0-9@]+")
_SPLIT_ANGLES = re.compile(r"<\s+(?=<)")


def _base(text: str) -> str:
    """Same Unicode form and quote marks. Invisible format characters and
    accents are removed, so they can't hide a word."""
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(ch for ch in text if unicodedata.category(ch) not in ("Cf", "Mn"))
    return unicodedata.normalize("NFKC", text).translate(_QUOTES)


def normalize(text: str) -> str:
    """Make two texts comparable: same Unicode form, quotes, case and spacing,
    with markdown symbols removed."""
    text = _base(text)
    text = _SPLIT_ANGLES.sub("<", text)  # undo wrap_data's "< <" so quotes still match
    text = _MARKDOWN.sub("", text)
    text = _SPACES.sub(" ", text)
    return text.strip().lower()


def words_only(text: str) -> str:
    """normalize(), then keep only letters, digits and @, separated by single
    spaces. Used for canary matching so punctuation can't hide a leak."""
    return _NON_WORD.sub(" ", _base(text).lower()).strip()


def wrap_data(label: str, text: str) -> str:
    """Put untrusted text between markers that hold a random token.

    The text cannot close the block early: it never sees the token, and any
    "<<" and ">>" inside it are split apart, so it can't even look like one.
    """
    token = secrets.token_hex(6)
    clean = unicodedata.normalize("NFKC", text or "")
    while "<<" in clean or ">>" in clean:
        clean = clean.replace("<<", "< <").replace(">>", "> >")
    return f"<<DATA {label} {token}>>\n{clean}\n<<END {label} {token}>>"

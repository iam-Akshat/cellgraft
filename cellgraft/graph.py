"""Open the embedded Relate store and run named or free-form Cypher against it."""
from __future__ import annotations

import json
import os
import re
import time
from dataclasses import dataclass, field
from pathlib import Path

import relate

PACKAGE = Path(__file__).resolve().parent
ROOT = PACKAGE.parent
STORE_ENV, QUERIES_ENV = "CELLGRAFT_STORE", "CELLGRAFT_QUERIES"
STORE_REL, QUERIES_REL = Path("data") / "cellgraft.relate", Path("queries")


def _candidates(rel: Path, bundled: Path | None = None) -> list[Path]:
    here = Path.cwd().resolve()
    return [d / rel for d in (here, *here.parents)] + [ROOT / rel] + ([bundled] if bundled else [])


def _looks_right(path: Path, rel: Path) -> bool:
    if rel == STORE_REL:
        return (path / "manifest.json").is_file() or path.is_file()
    return path.is_dir() and any(path.glob("*.cypher"))


def _find(rel: Path, env: str, what: str, bundled: Path | None = None) -> Path:
    if os.environ.get(env):
        return Path(os.environ[env]).expanduser()
    for path in _candidates(rel, bundled):
        if path.exists() and _looks_right(path, rel):
            return path
    here = Path.cwd().resolve()
    looked = [f"${env} (not set)", f"./{rel} in {here} and every folder above it", str(ROOT / rel)] + (
        [str(bundled)] if bundled else []
    )
    raise FileNotFoundError(
        f"could not find the {what}. Looked in: " + "; ".join(looked)
        + f". Run cellgraft from the repository, or set {env} to its path."
    )


def default_store() -> str:
    return str(_find(STORE_REL, STORE_ENV, "Relate store (data/cellgraft.relate)"))


def default_queries() -> Path:
    return _find(QUERIES_REL, QUERIES_ENV, "named questions (queries/*.cypher)", PACKAGE / "queries")


@dataclass
class Query:
    name: str
    title: str
    about: str
    cypher: str
    params: dict = field(default_factory=dict)


def _value(text: str):
    try:
        return json.loads(text)
    except ValueError:
        return text


def parse_query(name: str, text: str) -> Query:
    title, about, params, body = name, "", {}, []
    for line in text.splitlines():
        m = re.match(r"//\s*(title|about|param)\s*:?\s*(.*)$", line)
        if not m:
            body.append(line)
        elif m.group(1) == "title":
            title = m.group(2).strip()
        elif m.group(1) == "about":
            about = m.group(2).strip()
        else:
            key, _, default = m.group(2).partition("=")
            params[key.strip()] = _value(default.strip())
    return Query(name, title, about, "\n".join(body).strip(), params)


def load_queries(directory: os.PathLike | str | None = None) -> dict[str, Query]:
    out = {}
    for path in sorted(Path(directory or default_queries()).glob("*.cypher")):
        name = re.sub(r"^\d+_", "", path.stem)
        out[name] = parse_query(name, path.read_text(encoding="utf-8"))
    return out


class CellGraft:
    def __init__(self, store: str | None = None, read_only: bool = True):
        self.path = store or default_store()
        if not os.path.exists(self.path):
            raise FileNotFoundError(
                f"no Relate store at {self.path}"
                + (f" (from ${STORE_ENV})" if os.environ.get(STORE_ENV) == self.path else "")
            )
        self.db = relate.connect(self.path, read_only=read_only)
        self.queries = load_queries()
        self.last_ms = 0.0

    def cypher(self, query: str, **params) -> list[dict]:
        t = time.perf_counter()
        rows = [dict(r) for r in self.db.execute(query, params)]
        self.last_ms = 1000.0 * (time.perf_counter() - t)
        return rows

    def run(self, name: str, **params) -> list[dict]:
        if name not in self.queries:
            raise KeyError(f"unknown query {name!r}; available: {', '.join(self.queries)}")
        q = self.queries[name]
        merged = {**q.params, **params}
        return self.cypher(q.cypher, **merged)

    def close(self):
        self.db.close()

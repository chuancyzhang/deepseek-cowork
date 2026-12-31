"""Compatibility for saved calls to the older keyword/date search skill."""

import json
from datetime import datetime


def query_history(keywords=None, start_date=None, end_date=None, limit=10, _context=None):
    from core.long_context import history_search

    terms = keywords if isinstance(keywords, list) else str(keywords or "").split(",")
    terms = list(dict.fromkeys(str(term).strip() for term in terms if str(term).strip()))
    rows = {}
    for term in terms[:8] or [""]:
        page = history_search(term, scope="all", start_date=start_date, end_date=end_date, limit=limit, _context=_context)
        if page.get("error"):
            return page
        for hit in page["matches"]:
            stamp = hit.get("created_at")
            rows[hit["id"]] = {**hit, "message_id": hit["id"], "content": hit["excerpt"],
                               "created_at_iso": datetime.fromtimestamp(stamp).isoformat() if stamp else None}
    ordered = sorted(rows.values(), key=lambda item: item.get("created_at") or 0, reverse=True)
    return json.dumps(ordered[:max(1, int(limit))], ensure_ascii=False)

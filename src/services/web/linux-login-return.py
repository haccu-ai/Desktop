"""Observe only the top-level document address of MIRA's sign-in browser."""
import os
import re
import sys
import time
from urllib.parse import urlsplit

import gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi

pid = int(sys.argv[1])
origin = urlsplit(sys.argv[2])
desktop = Atspi.get_desktop(0)
Atspi.set_timeout(800, 1500)


def reached_account(node, remaining):
    if node.get_role() == Atspi.Role.DOCUMENT_WEB:
        # A redirect changes the address before the document has finished.
        # Never close Chromium while the account landing is still loading.
        if node.get_state_set().contains(Atspi.StateType.BUSY):
            return False
        address = urlsplit(node.get_document_attribute_value("URI") or "")
        return ((address.scheme, address.netloc) == (origin.scheme, origin.netloc)
                and re.fullmatch(r"/(?:u/[0-9]+/?)?", address.path) is not None)
    if remaining <= 0:
        return False
    return any(reached_account(child, remaining - 1)
               for i in range(min(node.get_child_count(), 100))
               if (child := node.get_child_at_index(i)) is not None)


# Chromium may still be completing sign-in after the first non-busy
# document. Require a stable landing, not a timer started by a redirect.
settle_seconds = 4
landed_at = None
while os.path.exists(f"/proc/{pid}"):
    for index in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(index)
        try:
            if app and app.get_process_id() == pid and reached_account(app, 12):
                now = time.monotonic()
                if landed_at is None:
                    landed_at = now
                elif now - landed_at >= settle_seconds:
                    sys.exit(0)
                break
        except Exception:
            continue
    else:
        landed_at = None
    time.sleep(0.6)
sys.exit(1)

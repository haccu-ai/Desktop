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
        address = urlsplit(node.get_document_attribute_value("URI") or "")
        return ((address.scheme, address.netloc) == (origin.scheme, origin.netloc)
                and re.fullmatch(r"/(?:u/[0-9]+/?)?", address.path) is not None)
    if remaining <= 0:
        return False
    return any(reached_account(child, remaining - 1)
               for i in range(min(node.get_child_count(), 100))
               if (child := node.get_child_at_index(i)) is not None)


while os.path.exists(f"/proc/{pid}"):
    for index in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(index)
        try:
            if app and app.get_process_id() == pid and reached_account(app, 12):
                sys.exit(0)
        except Exception:
            continue
    time.sleep(0.6)
sys.exit(1)

"""Resume a session that was started in the terminal interface, then fork it."""
import sys
from drive import *

sid = sys.argv[1]
common = ["--resume", sid, "--model", "haiku", "--permission-prompt-tool", "stdio"]

r = Run("headless-resume-terminal-session", common)
r.control({"subtype": "initialize", "hooks": None})
r.turn("What is the secret word? Reply with only the word.")
r.close()
original = r.session_id

r = Run("headless-fork", common + ["--fork-session"])
r.control({"subtype": "initialize", "hooks": None})
r.turn("Now remember KIWI instead. Reply with only ok.")
r.close()
r.note(f"original={original} fork={r.session_id} same={original == r.session_id}")

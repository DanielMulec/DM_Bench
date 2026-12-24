"""The other two routes to ultracode, without any model call."""
from drive import *

r = Run("headless-ultracode-flag", ["--model", "haiku", "--effort", "ultracode"])
r.control({"subtype": "initialize", "hooks": None})
r.control({"subtype": "get_settings"})
r.close()

r = Run("headless-ultracode-command", ["--model", "haiku", "--replay-user-messages"])
r.control({"subtype": "initialize", "hooks": None})
r.turn("/effort ultracode on")
r.control({"subtype": "get_settings"})
r.close()

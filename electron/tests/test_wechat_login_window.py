import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wechat-runtime"))

import vm_console as ui


class LoginWindowTest(unittest.TestCase):
    settings = {"window_class": "wechat", "window": [280, 180, 880, 640],
                "size": [1440, 1000], "ocr": "ocr", "search": [340, 215, 190, 36]}
    login_window = (580, 310, 280, 380)

    def recover(self, label, *, geometry=login_window, current=7, text_at=(675, 597), button=True):
        window = ui.WeChatWindow(7, geometry, True, True)
        desktop = ui.WeChatDesktop(7, (window,))
        # Only the native button, window background and OCR bounds from the observed login dialog.
        image = Image.new("RGB", tuple(self.settings["size"]), (250, 250, 250))
        if button:
            ImageDraw.Draw(image).rounded_rectangle((636, 587, 803, 622), 4, fill=(0, 195, 117))
        line = {"text": label, "x": text_at[0], "y": text_at[1], "width": 93, "height": 15}
        with (tempfile.TemporaryDirectory() as folder,
              patch.object(ui, "wechat_desktop", return_value=desktop),
              patch.object(ui, "snapshot", return_value=self.settings["size"]),
              patch.object(ui, "active_window_id", return_value=current),
              patch.object(ui, "points", return_value=[line]),
              patch.object(ui, "guest") as guest):
            path = Path(folder) / "screen.png"
            image.save(path)
            outcome = ui.recover_window(self.settings, path)
            guest.assert_not_called()
            return outcome

    def test_remembered_account_button_requests_user_login(self):
        for label in ("Enter Weixin", "进入微信"):
            with self.subTest(label=label):
                self.assertEqual(self.recover(label), "login_required")

    def test_small_window_chat_text_does_not_impersonate_a_login_button(self):
        for options in ({"text_at": (598, 410)}, {"text_at": (585, 597)}, {"button": False}):
            with self.subTest(options=options):
                self.assertEqual(self.recover("Enter Weixin", **options), "layout_changed")

    def test_existing_login_labels_keep_their_previous_behavior(self):
        self.assertEqual(self.recover("Switch Account", text_at=(630, 649), button=False), "login_required")

    def test_similar_text_main_chat_and_changed_focus_do_not_indicate_login(self):
        for label, options in (
            ("Press Enter Weixin to continue", {}),
            ("进入微信群", {}),
            ("Enter Weixin", {"geometry": tuple(self.settings["window"])}),
            ("Enter Weixin", {"current": 8}),
        ):
            with self.subTest(label=label, options=options):
                self.assertEqual(self.recover(label, **options), "layout_changed")


if __name__ == "__main__":
    unittest.main()

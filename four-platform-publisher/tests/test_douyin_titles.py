"""Offline boundaries for desktop planning, single-channel and shared CLI titles."""
import asyncio
import io
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from publish_all import desktop, digest, options
from sau_commands.arguments import validate_copy

LENGTHS = (15, 16, 30, 31)
OTHERS = ("tencent", "bilibili", "kuaishou")


def title(n):
    return "AI 2" + "字" * (n - 4)


class Titles(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.video = Path(work.name) / "test.mp4"
        self.video.write_bytes(b"offline fixture")
        env = patch.dict("os.environ", HOME=work.name, BILIBILI_THUMBNAIL="")
        env.start()
        self.addCleanup(env.stop)
        errors = patch("sys.stderr", io.StringIO())
        errors.start()
        self.addCleanup(errors.stop)

    def test_cli_shared_and_single(self):
        for n in LENGTHS:
            for p in ("douyin", *OTHERS, None):
                flags = ["--only", p] if p else []
                argv = [*flags, "--dry-run", "--", str(self.video), title(n), "正文"]
                with self.subTest(platform=p, length=n):
                    if n <= 15:
                        self.assertEqual(options(argv).title, title(n))
                    else:
                        with self.assertRaises(SystemExit):
                            options(argv)

    def test_bili_video_original_copy(self):
        full = "同一张发票，为什么差点付两次？30秒看懂AI怎么拦单"
        for text in (full[:15], "中" * 14 + "？"):
            argv = ["--only", "bilibili", "--dry-run", "--", str(self.video), text, "正文"]
            self.assertEqual(options(argv).title, text)
        for text in ("中" * 16, "标题\n换行", "标题\u202e"):
            with self.assertRaises(ValueError):
                validate_copy(text, "", allow_exit=False, upload_platform="bilibili")

    def test_desktop_multiple_and_upload(self):
        from sau_commands import douyin
        def assemble(n):
            targets = {p: dict(title=title(n if p == "douyin" else 15), desc="正文", tags=[])
                       for p in ("douyin", *OTHERS)}
            return desktop(dict(mode="prepare", video=str(self.video), sha256=digest(self.video),
                                targets=targets))[1]

        with patch.object(douyin, "publish_douyin_video", return_value={"prepared_only": True}) as fake:
            for n in LENGTHS:
                with self.subTest(length=n), redirect_stdout(io.StringIO()):
                    fake.reset_mock()
                    if n > 15:
                        with self.assertRaises(SystemExit):
                            assemble(n)
                        cmd = assemble(15)["douyin"]
                        cmd.title = title(n)
                        with self.assertRaises(SystemExit):
                            asyncio.run(douyin.run(cmd))
                        fake.assert_not_called()
                        continue
                    commands = assemble(n)
                    for p in OTHERS:
                        self.assertEqual(commands[p].title, title(15))
                    self.assertEqual(asyncio.run(douyin.run(commands["douyin"])), 0)
                    fake.assert_called_once()
                    self.assertEqual(fake.call_args.kwargs["title"], title(n))

    def test_fifteen_and_five(self):
        for platform in ("douyin", *OTHERS):
            validate_copy(title(15),"甲,乙,丙,丁,戊",allow_exit=False,upload_platform=platform)
            with self.assertRaises(ValueError):
                validate_copy(title(15),"甲,乙,丙,丁,戊,己",allow_exit=False,upload_platform=platform)
        for n in LENGTHS[1:]:
            with self.assertRaisesRegex(ValueError, "15 字"):
                validate_copy(title(n), "", allow_exit=False)
        for text,tags in [("标点！", ""), (title(30), "甲,乙,丙,丁")]:
            with self.assertRaises(ValueError):
                validate_copy(text, tags, allow_exit=False, upload_platform="douyin")


if __name__ == "__main__":
    unittest.main()

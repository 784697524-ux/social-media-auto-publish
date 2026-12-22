"""Local desktop payload → CLI → simulated bridge → real receipts and duplicate guard."""
import asyncio
from contextlib import redirect_stderr, redirect_stdout
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

if __package__:
    from .test_bili_handoff import NAME, bili_fields, bili_image
else:
    from test_bili_handoff import NAME, bili_fields, bili_image
import publish_all as jobs
import sau_cli
from uploader import opencli_backend as bridge


LABEL = {"kuaishou": "内容为AI生成", "tencent": "含AI生成内容", "bilibili": "含AI生成内容"}
POST = dict(method="POST", path="/rest/cp/works/video/pc/isolation/submit", status=200, result=1)
PRE = dict(ok=False, err="file_transfer_failed", stage="file_transfer", submitted=False,
           upload_attempted=False, ai_attempted=False, accepted=False, detail="文件未交给页面")


def ready(p):
    return dict(ok=True, prepared_only=True, submitted=False, stage="ready",
                ai_attempted=True, upload_attempted=True, accepted=False,
                fields=dict(ai_declared=True, ai_label=LABEL[p], title="模拟上传验证"))


def received(p):
    evidence = {
        "tencent": dict(object_id="123", verified_in_list=True),
        "bilibili": dict(bvid="BV1abcdefghj", verified_in_list=True,
                         submission_response=dict(success=True, kind="success_notice_and_new_bvid", bvid="BV1abcdefghj")),
        "kuaishou": dict(submission_response=POST),
    }
    return dict(ready(p), prepared_only=False, accepted=True, submitted=True, stage="received",
                platform_status="待审核", **evidence[p])


class ReceiptContract(unittest.TestCase):
    def test_channels_export_id_is_one_key(self):
        evidence = received("tencent")
        native = "export/" + "Ab_-9"*10
        self.assertTrue(bridge.verified_submission("tencent", dict(evidence, object_id=native)))
        for invalid in ("0", "null", "x/y", "export/..", "export/x", native+"/more",
                        native+"?q", native+"#fragment", native+" ", native.replace("/", "%2F")):
            self.assertFalse(bridge.verified_submission("tencent", dict(evidence, object_id=invalid)), invalid)

    def test_bili_needs_success_notice_and_matching_new_bv(self):
        good = received("bilibili")
        self.assertTrue(bridge.verified_submission("bilibili", good))
        for proof in (None, {}, {"success": True}, dict(good["submission_response"], success=False),
                      dict(good["submission_response"], kind="list_only")):
            self.assertFalse(bridge.verified_submission("bilibili", dict(good, submission_response=proof)))
        wrong = dict(good, bvid="BV1", submission_response=dict(good["submission_response"], bvid="BV1"))
        self.assertFalse(bridge.verified_submission("bilibili", wrong))

    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.video = self.root / "离线模拟.mp4"
        self.video.write_bytes(b"fixture, no media")
        self.key = jobs.digest(self.video)
        self.job = self.root / self.key / "summary.json"
        self.calls = []
        self.log = io.StringIO()
        self.start_patcher(patch.object(bridge, "find_node", return_value="offline-stub"))
        # Limit mocking to the bridge. Local cover preflight uses real Node.
        proxy = self.start_patcher(patch.object(bridge, "subprocess"))
        proxy.TimeoutExpired = subprocess.TimeoutExpired
        self.process = proxy.run

    def start_patcher(self, mock):
        self.addCleanup(mock.stop)
        return mock.start()

    def run_desktop(self, replies, mode="publish"):
        target = dict(title="模拟上传验证", desc="本视频为 AI 生成", aiGenerated=True, tags=["测试"])
        args, commands = jobs.desktop(dict(video=str(self.video), sha256=self.key, mode=mode,
                                           targets={p: dict(target, categoryName=NAME, landscape=bili_image(self.root))
                                                    if p=="bilibili" else target.copy() for p in replies}))

        def reply(argv, **kwargs):
            platform = Path(argv[1]).name.split("_")[0]
            request = json.loads(Path(argv[2]).read_text())
            self.calls.append((platform, request))
            result = replies[platform]
            if platform == "bilibili" and result.get("ok"):
                result = dict(result, fields=dict(result["fields"], **bili_fields()))
            return subprocess.CompletedProcess(argv, 0, "RESULT:" + json.dumps(result), "")

        self.process.side_effect = reply
        with redirect_stderr(self.log), redirect_stdout(io.StringIO()):
            return jobs.execute(args, commands, lambda cmd: asyncio.run(sau_cli.dispatch(cmd)), root=self.root)

    def test_only_matching_platform_evidence_is_received(self):
        for p in LABEL:
            valid = received(p)
            self.assertEqual(jobs.classify(p, valid, False, ai_required=True), "received")
            self.assertEqual(jobs.classify(p, valid, True, ai_required=True), "uncertain")
            missing = valid.copy()
            del missing["upload_attempted"]
            self.assertEqual(jobs.classify(p, missing, False), "uncertain")
            for extra in (dict(stage="ready"), dict(stage="upload"), dict(accepted=False),
                          dict(accepted=1), dict(confirmation_required=True), dict(submitted=None),
                          dict(identity_required=True), dict(ai_attempted=False), dict(prepared_only=True),
                          dict(upload_attempted=False), dict(uploaded=False)):
                with self.subTest(p=p, extra=extra):
                    self.assertEqual(jobs.classify(p, dict(valid, **extra), False, ai_required=True), "uncertain")
            if p != "kuaishou":
                for extra in (dict(verified_in_list=False), {jobs.IDS[p]: ""},
                              {"submission_response": {jobs.IDS[p]: "other"}}):
                    self.assertEqual(jobs.classify(p, dict(valid, **extra), False), "uncertain")

    def test_kuaishou_post_witness_does_not_accept_generic_responses(self):
        def classify(response):
            return jobs.classify("kuaishou", dict(received("kuaishou"), submission_response=response), False)
        for path in ("/video/pc/submit", "/rest/cp/video/pc/isolation/submit"):
            self.assertEqual(classify(dict(POST, path=path)), "received")
        for bad in (None, {}, dict(status=200, result=1), dict(POST, method="GET"),
                    dict(POST, path="/video/pc/submit-preview"), dict(POST, path="/upload"),
                    dict(POST, status=503), dict(POST, result=True), dict(POST, result="1")):
            self.assertEqual(classify(bad), "uncertain", bad)

    def test_preparation_requires_ready_fields_and_no_submit_evidence(self):
        for p in LABEL:
            self.assertEqual(jobs.classify(p, ready(p), True), "prepared")
            self.assertEqual(jobs.classify(p, ready(p), False), "uncertain")
            for extra in (dict(fields={}), dict(fields="ok"), dict(clicked=True), dict(accepted=True),
                          dict(stage="upload"), dict(verified_in_list=True), dict(submitted=True)):
                self.assertEqual(jobs.classify(p, dict(ready(p), **extra), True), "uncertain")

    def test_only_pre_dispatch_receipt_allows_new_user_initiated_attempt(self):
        for phase in ("connect", "open", "file_control", "file_transfer", "file_verify"):
            self.assertEqual(jobs.classify("kuaishou", dict(PRE, stage=phase), False), "not_submitted")
        self.assertEqual(jobs.classify("bilibili", dict(PRE, stage="dedup"), False), "not_submitted")
        for phase in ("connect", "editor", "upload"):
            failure = dict(PRE, err="not_submitted", stage=phase)
            self.assertEqual(jobs.classify("tencent", failure, False), "not_submitted")
            self.assertNotEqual(jobs.classify("tencent", dict(failure, upload_attempted=True), False),
                                "not_submitted")
        for p in LABEL:
            for extra in (dict(err="exception"), dict(err=""), dict(upload_attempted=True),
                          dict(ai_attempted=True), dict(stage="processing"), dict(stage="fields"),
                          dict(stage="future_stage"), dict(accepted=True), dict(upload_attempted=None),
                          dict(confirmation_required=True), dict(identity_required=True)):
                self.assertNotEqual(jobs.classify(p, dict(PRE, **extra), False), "not_submitted")

    def test_failed_file_handoff_retains_diagnostics_not_ai_blame(self):
        replies = {"kuaishou": PRE}
        item = self.run_desktop(replies)["channels"]["kuaishou"]
        self.assertEqual(item["state"], "not_submitted")
        for k in ("err", "detail", "stage", "upload_attempted", "ai_attempted", "accepted"):
            self.assertEqual(item[k], PRE[k])
        self.assertIn("file_transfer", self.log.getvalue())
        self.assertIn("尚未执行 AI 声明", self.log.getvalue())
        self.assertNotIn("AI 声明未核实", self.log.getvalue())
        self.assertEqual(len(self.calls), 1)
        first = Path(item["receipt"])
        new = self.run_desktop({"kuaishou": received("kuaishou")})["channels"]["kuaishou"]
        self.assertEqual(new["state"], "received")
        self.assertEqual(len(self.calls), 2)
        self.assertNotEqual(str(first), new["receipt"])
        self.assertEqual(jobs.digest(first), item["receipt_sha256"])

    def test_summary_alone_cannot_reopen_preflight_failure(self):
        report = self.run_desktop({"kuaishou": PRE})
        report["channels"]["kuaishou"]["clicked"] = True
        jobs.write_json(self.job, report)
        check = self.run_desktop({"kuaishou": received("kuaishou")})
        self.assertEqual(check["channels"]["kuaishou"]["state"], "uncertain")
        self.assertEqual(len(self.calls), 1)

    def test_prepare_then_publish_keeps_the_original_form_and_skips_dispatch(self):
        prepared = self.run_desktop({p: ready(p) for p in LABEL}, "prepare")
        self.assertEqual(prepared["prepared"], 3)
        self.assertEqual(prepared["received"], 0)
        stopped = self.run_desktop({p: received(p) for p in LABEL})
        self.assertEqual(stopped["channels"], prepared["channels"])
        self.assertFalse(stopped["complete"])
        self.assertEqual(len(self.calls), 3)

    def test_unknown_wechat_moderation_status_does_not_invent_publication(self):
        result = dict(received("tencent"), platform_status=None)
        for _ in range(2):
            item = self.run_desktop({"tencent": result})["channels"]["tencent"]
            self.assertEqual(item["state"], "received")
            self.assertIsNone(item["platform_status"])
            self.assertNotIn("published", item)
        self.assertEqual(len(self.calls), 1)

    def test_legacy_extension_error_without_phase_remains_locked(self):
        replies = {"kuaishou": dict(ok=False, submitted=False, err="exception",
                                    detail='{"code":-32000,"message":"Not allowed"}')}
        for _ in range(2):
            item = self.run_desktop(replies)["channels"]["kuaishou"]
            self.assertEqual(item["state"], "confirmation_required")
            self.assertEqual(item["err"], "exception")
        self.assertEqual(len(self.calls), 1)

    def test_v2_desktop_summaries_bind_raw_receipts_and_reject_corruption(self):
        replies = {p: received(p) for p in LABEL}
        for _ in range(2):
            report = self.run_desktop(replies)
            self.assertEqual(report["received"], 3)
            self.assertEqual(report["prepared"], 0)
        for p, item in report["channels"].items():
            file = Path(item["receipt"])
            self.assertEqual(jobs.digest(file), item["receipt_sha256"])
            self.assertEqual(item["receipt_version"], 2)
            self.assertEqual(json.loads(file.read_text())["receipt_version"], 2)
            self.assertEqual(item["platform_status"], "待审核")
            self.assertTrue(item["accepted"] and item["upload_attempted"] and item["ai_attempted"])
            if p == "tencent":
                file.unlink()
            elif p == "kuaishou":
                file.write_text(json.dumps(PRE))
            else:
                file.write_text("{")
        check = self.run_desktop(replies)
        self.assertEqual(check["received"], 0)
        self.assertTrue(all(i["state"] == "uncertain" for i in check["channels"].values()))
        self.assertEqual(len(self.calls), 3)

    def test_mixed_desktop_outcomes_hold_all_touched_editors(self):
        replies = dict(kuaishou=dict(PRE, upload_attempted=True, err="upload_timeout", stage="processing"),
                       tencent=dict(PRE, stage="ai_declaration", err="ai_declaration_unverified",
                                    upload_attempted=True, ai_attempted=True),
                       bilibili=dict(PRE, stage="receipt", err="submission_uncertain", submitted=None,
                                     upload_attempted=True, ai_attempted=True))
        for _ in range(2):
            report = self.run_desktop(replies)
            self.assertFalse(report["complete"])
            self.assertEqual([report["channels"][p]["state"] for p in replies],
                             ["confirmation_required", "confirmation_required", "uncertain"])
        self.assertEqual(len(self.calls), 3)

    def test_single_platform_cli_stops_on_wrong_mode_and_unproven_success(self):
        for p in LABEL:
            for prepare, result in ((False, ready(p)), (True, received(p)), (False, dict(ok=True)),
                                    (False, dict(received(p), accepted=False))):
                self.process.return_value = subprocess.CompletedProcess([], 0, "RESULT:" + json.dumps(result), "")
                with self.assertRaises(bridge.OpenCliError):
                    bridge._run_bridge(p, dict(prepareOnly=prepare), timeout_s=1)

    def test_original_agreement_needs_proof_in_both_cli_modes(self):
        result = dict(received("tencent"), fields=dict(original_checked=True, original_source="dialog"))
        self.assertEqual(jobs.classify("tencent", result, False, True, True), "uncertain")
        self.process.return_value = subprocess.CompletedProcess([], 0, "RESULT:" + json.dumps(result), "")
        with self.assertRaises(bridge.OpenCliError):
            bridge._run_bridge("tencent", dict(autoOriginal=True, requireOriginal=True), timeout_s=1)
        result["fields"].update(original_terms_checked=True, original_confirmed=True)
        self.assertEqual(jobs.classify("tencent", result, False, True, True), "received")
        self.process.return_value = subprocess.CompletedProcess([], 0, "RESULT:" + json.dumps(result), "")
        self.assertTrue(bridge._run_bridge(
            "tencent", dict(autoOriginal=True, requireOriginal=True), timeout_s=1)["accepted"])

    def test_timeout_marker_and_prior_receipts_are_never_overwritten(self):
        for p in LABEL:
            file = self.root / (p + ".json")
            payload = dict(receipt=str(file), title="离线")
            self.process.side_effect = subprocess.TimeoutExpired("offline-stub", 1)
            with self.assertRaises(bridge.OpenCliError):
                bridge._run_bridge(p, payload, timeout_s=1)
            raw = file.read_bytes()
            self.assertEqual(json.loads(raw)["err"], "submission_uncertain")
            self.process.reset_mock()
            with self.assertRaises(bridge.OpenCliError):
                bridge._run_bridge(p, payload, timeout_s=1)
            self.process.assert_not_called()
            self.assertEqual(file.read_bytes(), raw)

    def test_duplicate_stdout_proof_stays_uncertain(self):
        for p in LABEL:
            file = self.root / (p + ".json")
            result = "RESULT:" + json.dumps(received(p)) + "\n"
            self.process.return_value = subprocess.CompletedProcess([], 0, result * 2, "")
            with self.assertRaises(bridge.OpenCliError):
                bridge._run_bridge(p, dict(receipt=str(file)), timeout_s=1)
            self.assertEqual(json.loads(file.read_text())["err"], "submission_uncertain")

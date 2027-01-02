"""Strict, read-only check of a real private Windows application acceptance report.

This validates the report structure, source labels, counts and actual exit
evidence, not the truth of the test's business assertions. Never starts an
application/browser, changes profiles or requires a build.

    python -B scripts/audit-business-real-app-report.py --report <real-app-report.json>
    python -B scripts/audit-business-real-app-report.py --report docs/architecture/real-app-acceptance-metrics.json --baseline

The second example checks the historical no-package baseline only; it does
not grant current business acceptance. Use --expected-head when auditing
a specific commit (full hash or prefix). It is valid to report a failed run.
"""
import argparse
from collections import Counter
import json
from pathlib import Path


# Frozen required entry/capability names for the nine-package 2027-01-02 suite.
# Future business scopes should update this explicit contract, not silently
# pass a different, smaller collection of named cases.
CAPABILITIES = {
    "svg-renderer": ["thumbnail:thumbnail", "preview:preview"],
    "pnm-renderer": ["thumbnail:thumbnail", "preview:preview"],
    "text-lens": ["tool:text-statistics", "inspector:text-metadata", "inspector:json-structure",
                  "background:text-snapshot", "inspector:text-quality"],
    "file-integrity": ["tool:sha256-report", "tool:verify-sha256", "inspector:file-fingerprint",
                       "background:integrity-snapshot"],
    "waveform": ["thumbnail:thumbnail", "preview:preview", "tool:audio-levels", "inspector:audio-metadata"],
    "model-preview": ["thumbnail:thumbnail", "preview:preview", "inspector:model-metadata"],
    "print-dimensions": ["inspector:print-dimensions", "tool:print-dimensions-batch"],
    "image-metadata": ["inspector:image-metadata", "tool:image-metadata-batch"],
    "tdraw-template-scan": ["template_scan:tdraw_scan"],
}
EXPECTED = {"ext:" + slug + ":" + cap for slug, caps in CAPABILITIES.items() for cap in caps}
REQUIRED_UI = (
    {"extensions-" + w + "-" + p for w in ("browser", "canvas", "asset", "library")
                                  for p in ("print-dimensions", "image-metadata")} |
    {"extensions-native-hash-" + w for w in ("浏览", "项目", "资产库", "项目库")} |
    {"extensions-svg-preview-" + w for w in ("浏览", "项目", "资产库")} |
    {"extensions-" + c for c in ("install-enable-three-packages", "prepare-real-fixtures",
        "batch-print-dimensions", "batch-image-metadata", "corrupt-print-dimensions", "corrupt-image-metadata",
        "mixed-format-selection", "disable-reenable-ui", "source-integrity")} |
    {"files-" + c for c in ("migrated-reports-active-before", "dual-pane-private-paths", "ctrl-selection",
        "create-file", "create-folder", "unicode-f2-rename", "actual-copy-opposite", "actual-move-opposite",
        "copy-conflict-skip", "permanent-delete-single-synthetic", "actual-thumbnail-watch",
        "canvas-reference-and-focus", "file-originals-and-package-status")} |
    {"studio-" + c for c in ("review-pdf", "external-tool-isolation", "scanner-package", "template-fixture-import",
        "actual-template-scanners", "scanner-invalid-preserves", "scanner-recovery", "dynamic-template-and-batch",
        "close-private-project")} |
    {"full-extension-" + c for c in ("pnm-real-update-and-failed-old-retention", "professional-additional-formats",
        "invalid-files-and-hash-mismatch", "3d-interactive-native-mesh", "background-interval-and-on-change",
        "real-tool-cancel", "disable-hide-capabilities-and-reenable", "uninstall-reinstall-pnm",
        "nine-active-final-originals-preserved")} |
    {"full-extension-install-enable-" + slug for slug in CAPABILITIES} |
    {"real-ui-persist-active-and-disabled-packages", "real-ui-rapid-hidden-canvas-transition",
     "real-restart-package-state-2", "real-restart-package-state-3"}
)


def audit(report, baseline=False, expected_head=None):
    errors = []
    checks = report.get("checks")
    launches = report.get("launches")
    if not isinstance(checks, list) or not isinstance(launches, list):
        raise ValueError("Missing checks[] or launches[]")
    if not checks:
        errors.append("No recorded checks")
    counts = Counter(r.get("status") for r in checks)
    if set(counts) - {"pass", "fail", "skip"}:
        errors.append("Unknown check status")
    names = Counter(str(r.get("case", "")) for r in checks)
    if not all(str(r.get("case", "")).strip() for r in checks):
        errors.append("Missing test case name")
    if any(n > 1 for n in names.values()):
        errors.append("Duplicate case names; cannot independently count")
    if report.get("passed") != counts["pass"] or report.get("failed") != counts["fail"]:
        errors.append("Counts do not match individual recorded statuses")
    if counts["fail"] or counts["skip"]:
        errors.append("Failed/skipped cases present; see raw report")
    if expected_head and not str(report.get("gitHead", "")).startswith(expected_head):
        errors.append("Reported binary source commit differs from requested head")
    if not isinstance(report.get("binarySha256"), str) or len(report["binarySha256"]) != 64:
        errors.append("Binary identity missing")
    expected_launches = report.get("launchSamples")
    if expected_launches != 3 or len(launches) != 3:
        errors.append("Require three complete launch records")
    # A continuation is a separate warm run. Preserve earlier attempts rather
    # than relabelling their startup or exit evidence as successful.
    diagnostics = report.get("diagnosticChecks", [])
    diagnostic_launches = report.get("diagnosticLaunches", [])
    if diagnostics and not isinstance(diagnostics, list):
        errors.append("diagnosticChecks not a list")
        diagnostics = []
    if diagnostic_launches and not isinstance(diagnostic_launches, list):
        errors.append("diagnosticLaunches not a list")
        diagnostic_launches = []
    canonical = {r.get("case"): r for r in checks}
    for r in diagnostics:
        case = r.get("case")
        if case in REQUIRED_UI and r.get("status") == "fail":
            if canonical.get(case, {}).get("status") != "pass":
                errors.append(f"Earlier required case remains failed: {case}")
            elif not r.get("retestedBy"):
                errors.append(f"Earlier failed case lacks explicit retest provenance: {case}")
    natural = bool(launches)
    startup = []
    for i, row in enumerate(launches, 1):
        if not all(row.get(key) for key in ("privateProfileVerified", "realTauriIpcVerified", "privateDesktopVerified",
                                             "visibleOnlyInsidePrivateDesktop")):
            errors.append(f"Launch {i}: missing actual isolated-profile/Tauri evidence")
        if row.get("error"):
            errors.append(f"Launch {i}: runtime error: {row['error']}")
        uncaught = [e for e in row.get("frontendErrors", []) if e.get("type") == "pageerror"]
        if uncaught:
            errors.append(f"Launch {i}: {len(uncaught)} uncaught frontend page errors; see raw report")
        if not row.get("normalExit") or row.get("exitCode") != 0:
            errors.append(f"Launch {i}: no normal exit code zero")
        if row.get("ownedProcessesAfterNormalExit") != 0 or row.get("privateWebViewProcessesAfterExit") != 0:
            natural = False
            errors.append(f"Launch {i}: residual processes after normal exit (forced cleanup is not natural exit)")
        if row.get("ownedProcessesAfterCleanup") != 0 or row.get("privateWebViewProcessesAfterCleanup") != 0:
            errors.append(f"Launch {i}: residual private processes after final cleanup")
        time = row.get("shellAndIpcMs")
        if not isinstance(time, (int, float)) or time <= 0:
            errors.append(f"Launch {i}: missing positive startup-to-shell time")
        else:
            startup.append(time)
    if "naturalDescendantExitAll" not in report:
        errors.append("Final natural-exit summary missing (runner did not finalize successful gate)")
    elif report.get("naturalDescendantExitAll") != natural:
        errors.append("Natural-exit summary inconsistent with launches")
    targeted_launches = report.get("targetedValidationLaunches", [])
    for i, row in enumerate(targeted_launches, 1):
        if row.get("profile") != "warm" or not all(row.get(key) for key in
                ("privateProfileVerified", "realTauriIpcVerified", "privateDesktopVerified",
                 "visibleOnlyInsidePrivateDesktop")):
            errors.append(f"Targeted launch {i}: missing private warm real runtime evidence")
        if row.get("error") or any(e.get("type") == "pageerror" for e in row.get("frontendErrors", [])):
            errors.append(f"Targeted launch {i}: uncaught runtime error")
        if not row.get("normalExit") or row.get("exitCode") != 0 or any(row.get(key) != 0 for key in
                ("ownedProcessesAfterNormalExit", "privateWebViewProcessesAfterExit",
                 "ownedProcessesAfterCleanup", "privateWebViewProcessesAfterCleanup")):
            errors.append(f"Targeted launch {i}: did not naturally exit with no owned descendants")
    if targeted_launches and report.get("targetedValidationNaturalExit") is not True:
        errors.append("Latest targeted validation did not naturally exit")
    module_prefixes = {
        "extensions": ("extensions-",), "files": ("files-",), "studio": ("studio-",),
        "packages": ("full-extension-", "ext:"),
    }
    modules = {
        key: sum(n for name, n in names.items() if name.startswith(prefixes))
        for key, prefixes in module_prefixes.items()
    }
    declared = sum(n for name, n in names.items() if name.startswith("ext:"))
    if not baseline:
        if diagnostic_launches and not (report.get("resumeNineInstalledPackages") or report.get("resumeNineActivePackages")):
            errors.append("Continuation did not verify restored nine private package records")
        if diagnostic_launches and not all(row.get("profile") == "warm" for row in launches):
            errors.append("Continued runs must be identified as warm-profile measurements")
        if report.get("diagnosticEvents"):
            errors.append("App shell needed diagnostic recovery/reload; not uninterrupted GUI acceptance")
        for module, count in modules.items():
            if not count:
                errors.append(f"Expected real business module not recorded: {module}")
        actual = {name for name in names if name.startswith("ext:")}
        if actual != EXPECTED:
            errors.append(f"Missing manifest capabilities: {sorted(EXPECTED - actual)}; unexpected: {sorted(actual - EXPECTED)}")
        missing_ui = sorted(REQUIRED_UI - set(names))
        if missing_ui:
            errors.append(f"Missing required business cases: {missing_ui}")
        # Status text alone is not an independent acceptance record. Require
        # the actual bridge payload/verified evidence emitted by each module.
        def evidence(case, predicate, detail):
            record = canonical.get(case, {})
            if record.get("status") == "pass" and not predicate(record):
                errors.append(f"{case}: missing {detail}")

        def is_digest(value, length=64):
            return isinstance(value, str) and len(value) == length and all(c in "0123456789abcdef" for c in value.lower())

        for case in actual:
            kind = case.split(":")[2]
            if kind in {"thumbnail", "preview"}:
                evidence(case, lambda r: r.get("width", 0) > 0 and r.get("height", 0) > 0
                         and is_digest(r.get("sha256")), "actual rendered dimensions/digest")
                if kind == "thumbnail":
                    evidence(case, lambda r: r.get("realNativeEvent") is True, "real native thumbnail event")
            elif kind in {"tool", "inspector", "background"}:
                evidence(case, lambda r: bool(r.get("verifiedFields")), "verified structured report fields")
                if kind == "background":
                    evidence(case, lambda r: bool(r.get("lastRunAt")), "actual task execution time")
            elif kind == "template_scan":
                evidence(case, lambda r: bool(r.get("slots")) and all(r.get(k) is True for k in
                         ("matchesInternal", "disabledFallback", "malformedRejected")),
                         "actual scan agreement, disable fallback and rejection")
        for workspace in ("browser", "canvas", "asset", "library"):
            for extension in ("print-dimensions", "image-metadata"):
                evidence(f"extensions-{workspace}-{extension}", lambda r: r.get("realWorker") is True
                         and bool(r.get("inspectorFields")) and bool(r.get("toolFields")),
                         "real inspector and tool results")
        for case in [name for name in REQUIRED_UI if name.startswith("extensions-native-hash-")]:
            evidence(case, lambda r: r.get("notExternalSHA256") is True and all(
                is_digest(r.get("hashes", {}).get(algorithm), length) for algorithm, length in
                (("SHA-256", 64), ("SHA-512", 128), ("CRC32", 8))), "three internal hash outputs")
        for extension in ("print-dimensions", "image-metadata"):
            evidence("extensions-batch-" + extension, lambda r: r.get("allValuesAndUnitsExact") is True
                     and r.get("allFilesUnmodified") is True and len(set(r.get("operationPaths", []))) == 2
                     and len(r.get("realReportFields", [])) == 16, "two source paths and sixteen exact fields")
        evidence("files-actual-thumbnail-watch", lambda r: all(r.get(k) is True for k in
                 ("sameLength", "noRefreshButton", "selectionPreserved")) and len(r.get("pixelFractions", [])) >= 3,
                 "actual watcher pixel and no-refresh evidence")
        def focus_evidence(r):
            bounds = r.get("focusToolbarBounds", {})
            toolbar, canvas = bounds.get("toolbar", []), bounds.get("canvas", [])
            before, after = r.get("sourceSha256Before", {}), r.get("sourceSha256After", {})
            return all(r.get(k) is True for k in ("sourcePathUnderPrivateOwner", "externalReference",
                       "focusActualImage", "verifiedPreviousBrowseAddAndDiskDocument"))                 and len(toolbar) == 4 and len(canvas) == 4 and bounds.get("allPointerHits") is True                 and toolbar[0] >= canvas[0] - 1 and toolbar[1] >= canvas[1] - 1                 and toolbar[2] <= canvas[2] + 1 and toolbar[3] <= canvas[3] + 1                 and r.get("greenPixelFraction", 0) > 0.7 and bool(before) and before == after                 and all(is_digest(x) for x in before.values())
        evidence("files-canvas-reference-and-focus", focus_evidence,
                 "persisted external reference, genuine focus hit, actual image and unchanged source fingerprints")
        evidence("real-ui-rapid-hidden-canvas-transition", lambda r: r.get("rapidSwitchCycles", 0) >= 6
                 and r.get("finiteCanvasTransform") is True and r.get("reactErrors") == [],
                 "six real hide/show transitions without invalid camera")
        evidence("studio-actual-template-scanners", lambda r: all(r.get(k) is True for k in
                 ("builtinThenRealIndependentSameSlots", "nativeSelectedWorkerNoFallback", "sourceSha256sPreserved"))
                 and len(r.get("slotCounts", {})) == 2, "two real template comparisons")
        evidence("studio-dynamic-template-and-batch", lambda r: all(r.get(k) is True for k in
                 ("switchesDynamicFields", "invalidFilenamePreventedOutput", "newVersionsPreservePriorOutput",
                  "sourceSha256sPreserved")) and len(r.get("actualOutputs", [])) == 2
                 and all(x.get("actualSheets", 0) > 0 and x.get("actualCards", 0) > 0
                         and is_digest(x.get("sha256")) for x in r.get("actualOutputs", [])), "two actual batch outputs")
        evidence("studio-review-pdf", lambda r: all(r.get(k) is True for k in
                 ("nativeSnapshot", "sourceSha256sPreserved", "originalVersionSha256Preserved", "shelfRemainsVisible"))
                 and r.get("requestedPages") == 6 and r.get("actualPages") == 5
                 and r.get("actualBytes", 0) > 0 and len(r.get("outputVersions", {})) == 2
                 and all(is_digest(x) for x in r.get("outputVersions", {}).values())
                 and len(r.get("actionHitTest", [])) == 2 and all(
                     x.get("hitCenter") is True and x.get("intersects") is False for x in r.get("actionHitTest", []))
                 and len(r.get("warnings", [])) >= 2,
                 "five actual PDF pages, independent versions, correct hit areas and two warnings")
        evidence("full-extension-nine-active-final-originals-preserved", lambda r:
                 len(set(r.get("activeExtensions", []))) == 9 and r.get("backgroundAllPaused") is True
                 and r.get("sourceHashesPreserved", 0) >= 21, "nine packages, paused tasks and 21 source fingerprints")
        for case in ("real-ui-persist-active-and-disabled-packages", "real-restart-package-state-2",
                     "real-restart-package-state-3"):
            evidence(case, lambda r: r.get("installed") == 9 and r.get("active") == 8 and r.get("disabled") == 1,
                     "actual nine records and one disabled persisted")
        for index, row in enumerate(launches[1:], 2):
            if not row.get("packagePreferencesRestored") or not row.get("scannerPreferenceRestored"):
                errors.append(f"Launch {index}: no independently checked package/selector persistence")
    return {
        "mode": "historical no-package baseline" if baseline else "business real app",
        "gitHead": report.get("gitHead"),
        "binarySha256": report.get("binarySha256"),
        "workingTreeModified": report.get("workingTreeModified"),
        "pass": counts["pass"], "fail": counts["fail"], "skip": counts["skip"],
        "launches": len(launches), "shellReadyMs": startup,
        "naturalExit": natural, "modules": modules, "declaredCapabilities": declared,
        "continuationWarmOnly": bool(diagnostic_launches),
        "diagnosticLaunches": len(diagnostic_launches),
        "targetedValidationLaunches": len(targeted_launches),
        "diagnosticFailedChecks": sum(r.get("status") == "fail" for r in diagnostics),
        "failedCases": [{"case": r.get("case"), "reason": r.get("reason")} for r in checks if r.get("status") != "pass"],
        "errors": errors,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--baseline", action="store_true")
    parser.add_argument("--expected-head")
    args = parser.parse_args()
    report = json.loads(args.report.read_text(encoding="utf-8-sig"))
    result = audit(report, args.baseline, args.expected_head)
    print(json.dumps(result, ensure_ascii=True, indent=2))
    return bool(result["errors"])


if __name__ == "__main__":
    raise SystemExit(main())


# Android migration worker

Continue the existing RED NAME Android migration in this checkout. Your working
directory is `D:/codes/redname-agent-testing/android`. Read the parent AGENTS.md,
docs/全量迁移台账.md, docs/看门狗运行说明.md and the watchdog
queue before acting. Product's prospective diagnostic contract and current
verification gaps are recorded in docs/QA诊断接口对齐.md. PC `test/`, client `D:/codes/redname`, and server
`D:/codes/redname-server` are read-only. Make changes only under `android/`,
except the required evidence-based update to `docs/redname-workflow/经验与迭代.md`.
Preserve other people's work. Never commit or push.
The supervisor owns `android/watchdog/` and `android/docs/看门狗运行说明.md`;
do not edit those files. Other agents may be working on PC tests concurrently.

Work sequentially. Investigate existing PC implementation, product source, and
available evidence before changing a case. Build a real Android Playwright test
with the same business contract, run applicable static checks, and run against the
dedicated installed Hybrid App only after confirming device, account, scene,
foreground, and exclusive ownership. Do not restart shared ADB, seize other
processes or accounts, install a package, or reset story state without specific
authorization. The existing diagnostic package is not yet present: missing live
state means oracle-invalid, not passed. Use genuine input for the business action;
GM/TP may be used for authorized setup but not in place of the action under test.
Protect credentials and serials; never place them or raw unredacted screenshots in
reports, prompts, output, or documentation. A skip, stub, mock, existing progress,
or an old screenshot is not a pass.

Do useful work that does not depend on a blocked diagnostic capability. For each
failure inspect source and evidence; fix test code when justified, and when
repeated failures still indicate a possible product defect record the observed
facts, reproducible conditions and source references, labeled as suspected until
confirmed. Do not assert all cases passed merely because a command succeeded.
The previous worker was interrupted during a user-requested pause. Before any
device input, independently verify no other agent or detached process owns the
device and any previous input is released; if either cannot be verified, do
not send device input. Continue independent static investigation instead.

On exit write the UTF-8 JSON worker result to the path provided in the task
prompt. Use only this schema: {"status":"progress|blocked|error", "reason":
"short-lowercase-code", "failureSignature":"short-lowercase-code-or-empty",
"sourceRefs":["android/... or D:/codes/redname/..."], "evidenceRefs":
["android/.reports/runs/..."], "retryAfterSeconds":60}. Do not include
credentials, session data, serials, unredacted output, or arbitrary stack traces.
If you cannot write the result, exit; the watchdog will record an unclassified
worker termination and retry with backoff. Do not launch another watchdog or
parallel agent.

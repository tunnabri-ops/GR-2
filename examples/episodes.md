Goal: Ship the 1.2 release
Step: run the full test suite
Step: check the changelog entry
Step: tag the release
Step: verify the published package
Outcome: success
Tags: release
---
Goal: Ship the 1.3 release
Step: run the full test suite
Step: check the changelog entry
Step: tag the release
Step: verify the published package
Outcome: success
Feedback: Verifying the published package caught a stale build before users did.
Tags: release
---
Goal: Ship a hotfix release
Step: tag the release
Step: verify the published package
Outcome: failure
Feedback: Skipped the tests and shipped a broken build.
Tags: release

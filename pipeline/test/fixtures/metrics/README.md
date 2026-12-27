# Fixtures for the metrics reader

Test data for `pipeline/test/metrics.test.mjs`. See [`docs/metrics.md`](../../../../docs/metrics.md).

| Folder | What it holds |
| --- | --- |
| `public/` | Two real run records. They are trimmed copies of the public records on issues 13 and 15 of `mm-camelcase/weather-bridge-mcp`. Each holds the author spend it reported. They are here as test data only. |
| `cohort/` | Made up. One month of runs in a repo that does not exist, `example/service`, with observations. |
| `edges/` | Made up. Edge cases in a repo that does not exist, `example/library`. |

In `cohort/` and `edges/` every amount, rate, time, commit and id is invented for the tests. None describes a real run, a real cost or a real person's time.

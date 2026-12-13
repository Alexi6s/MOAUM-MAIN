# MOAUM Network Intelligence

Version: 3.1.0  
Module type: Additional MOAUM administration module  
Operating mode: Monitor and alert only

## Scope delivered in this upgrade

Network Intelligence is integrated into the existing MOAUM application. It reuses the platform's authentication, role model, asset inventory, local/server probe, notifier, audit chain, HTTP framework and existing JSON persistence. It does not create a second login system or a second web application.

Implemented capabilities:

- Aggregated API request counts, request rate, HTTP 5xx error rate, average latency, p95 latency and maximum observed latency.
- Existing monitored-asset CPU, memory, disk, latency and local-interface throughput measurements surfaced in the intelligence module.
- Tested sustainable capacity profiles for the MOAUM application and registered assets.
- Warning, critical and saturation-risk bands configurable per resource/metric.
- Two-sample confirmation for non-saturation resource threshold events.
- Hysteresis: an open resource capacity event requires two readings below the warning boundary by at least three percentage points before it is resolved.
- Request-rate trend comparison over adjacent five-minute windows and a time-to-capacity estimate when a tested capacity and positive trend are available.
- Baseline anomaly detection after at least ten historical minute buckets and twenty current-minute requests.
- Incident/event acknowledgement, duplicate suppression, resolution, notification and audit entries.
- CSV reporting.
- Role-based visibility and configuration permissions.
- Privacy-preserving HTTP telemetry: no request body, query string, URL path, client IP, session ID, user identity or authentication data is stored in intelligence telemetry.

## Explicitly deferred workstreams

These are not implemented by this upgrade and must not be represented as operational:

- Network device discovery and monitoring (routers, switches, firewalls, SNMPv3, flow telemetry, packet loss and jitter).
- Database monitoring (connection pools, query latency, locks, replication lag, database resource consumption and database-specific retention/storage).
- Dedicated time-series database deployment and long-term telemetry data lake.
- Automatic remediation, traffic blocking, service restart, scaling, firewall changes or failover actions.

The existing local host probe may expose host network-interface throughput when supported. That is not a substitute for network device monitoring.

## Permission model

| Role | Intelligence visibility | Acknowledge events | Configure capacity profiles |
|---|---:|---:|---:|
| ADMIN | Yes | Yes | Yes |
| SUPER_ADMIN | Yes | Yes | Yes |
| IT_OPERATOR | Yes | Yes | Yes |
| OPERATOR | Yes | Yes | No |
| AUDITOR | Yes | No | No |
| VIEWER | Yes | No | No |
| MANAGEMENT | Yes | No | No |
| School and student roles | No | No | No |

Permissions are enforced by API guards, not only by the navigation UI.

## API

All endpoints require an authenticated session and same-origin checks.

- `GET /api/v1/intelligence/overview`
- `GET /api/v1/intelligence/resources`
- `GET /api/v1/intelligence/capacity`
- `GET /api/v1/intelligence/capacity-profiles`
- `POST /api/v1/intelligence/capacity-profiles` (ADMIN, SUPER_ADMIN, IT_OPERATOR)
- `GET /api/v1/intelligence/history?range=1h|6h|24h|7d`
- `GET /api/v1/intelligence/events?status=OPEN|RESOLVED|ALL&limit=100`
- `POST /api/v1/intelligence/events/:id/acknowledge` (ADMIN, SUPER_ADMIN, OPERATOR, IT_OPERATOR)
- `GET /api/v1/intelligence/capabilities`
- `GET /api/v1/intelligence/reports.csv`

Capacity profile metrics:

- `cpuPercent`
- `memoryPercent`
- `diskPercent`
- `networkKBps` (kilobytes per second, as exposed by the existing local probe)
- `requestsPerSecond`

A capacity profile requires an existing monitored resource (or the `MOAUM_APPLICATION` pseudo-resource) and a positive `testedCapacity`. CPU, memory and disk percentage metrics cannot use a tested ceiling above 100%. This must be obtained from a controlled load/capacity test. Do not enter a theoretical maximum or a marketing specification as though it were proven sustainable capacity.

Example application profile:

```json
{
  "resourceId": "MOAUM_APPLICATION",
  "metric": "requestsPerSecond",
  "testedCapacity": 850,
  "warningPercent": 60,
  "criticalPercent": 75,
  "saturationPercent": 90,
  "unit": "requests/s"
}
```

## Capacity interpretation

Utilisation is calculated as:

`current measurement / tested sustainable capacity * 100`

Default starting bands are 60% warning, 75% critical and 90% saturation risk. They are configurable and must be calibrated for each metric using load-test evidence. CPU, memory, storage, bandwidth and request throughput do not share a universal failure threshold.

A time-to-capacity estimate is produced only when there are sufficient recent samples, a configured capacity and a positive observed rate of increase. Application request rate is compared across adjacent five-minute windows; resource forecasts use recent in-memory probe samples. It is a linear short-term estimate, not a guarantee. Volatile traffic, burst patterns and changing workloads can invalidate it. Non-saturation resource warnings/critical events require two consecutive samples; saturation risk is immediate. An open resource event is cleared only after two samples fall at least three percentage points below its warning boundary.

Application 5xx alerts require at least ten requests in the rolling minute and a 5% or greater error rate; rates of 20% or greater are emergency severity. Application p95 latency alerts require at least ten requests and p95 latency of 2,000 ms or more; 5,000 ms or more is emergency severity. Traffic anomaly detection requires at least ten non-empty historical minute buckets and twenty requests in the current minute, and compares the current rate against recent baseline mean and standard deviation.

The current HTTP error alert is based on HTTP 5xx responses. HTTP 4xx responses are not counted as server failures. The request-rate instrumentation observes API requests handled by the MOAUM HTTP application; static assets and health/readiness endpoints are excluded.

## Persistence and database boundary

This upgrade deliberately does not migrate MOAUM's data store. The platform still uses its existing atomic JSON document store. Intelligence configuration, event history and seven days of minute-level API aggregates are currently stored in the existing platform state document. Detailed recent request samples are held in process memory for short-window statistics and are not persisted individually.

This is a transitional implementation appropriate for the current platform architecture, not a claim that JSON persistence is suitable for indefinite high-volume telemetry. The later database workstream should migrate time-series retention, aggregation and analytics storage to a purpose-built design while preserving these API contracts.

## Operational safety

- Monitoring never executes remediation.
- Missing telemetry is not treated as healthy.
- Monitoring callback failures are isolated from the original HTTP request and asset probe.
- Capacity configuration changes are audited.
- Event open, acknowledgement and resolution are audited.
- Notification delivery uses the existing webhook notifier and is best-effort; a webhook failure does not break the application.
- A monitoring event is advisory evidence and does not itself prove that the whole site will crash.

## Validation

Run:

```powershell
npm test
```

The test suite covers capacity calculations, trend calculations, time-to-capacity safeguards, event confirmation and hysteresis, telemetry privacy, API access control, role permissions and the existing MOAUM regression suite.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateUtilization, rateOfChange, estimateTimeToCapacity,
  classifyCapacity, rollingStats, evaluateThreshold,
} from '../src/intelligence/analytics.js';
import { createIntelligence } from '../src/intelligence/engine.js';

 test('capacity utilisation is calculated only with a valid tested capacity', () => {
  assert.equal(calculateUtilization(750, 1000), 75);
  assert.equal(calculateUtilization(10, 0), null);
  assert.equal(calculateUtilization(null, 100), null);
});

test('rate of change uses elapsed time and preserves falling trends', () => {
  assert.equal(rateOfChange(300, 100, 20), 10);
  assert.equal(rateOfChange(50, 100, 10), -5);
  assert.equal(rateOfChange(100, 100, 0), null);
});

test('time to capacity is unavailable for flat or falling demand', () => {
  assert.equal(estimateTimeToCapacity(700, 1000, 10), 30);
  assert.equal(estimateTimeToCapacity(700, 1000, 0), null);
  assert.equal(estimateTimeToCapacity(700, 1000, -2), null);
});

test('capacity classification respects configured ranges', () => {
  assert.equal(classifyCapacity(40), 'NORMAL');
  assert.equal(classifyCapacity(65), 'WARNING');
  assert.equal(classifyCapacity(80), 'CRITICAL');
  assert.equal(classifyCapacity(95), 'SATURATION_RISK');
  assert.equal(classifyCapacity(null), 'UNKNOWN');
});

test('rolling statistics ignore invalid values and calculate error rate', () => {
  const result = rollingStats([
    { at: 1000, durationMs: 100, status: 200 },
    { at: 2000, durationMs: 300, status: 500 },
    { at: 3000, durationMs: 200, status: 404 },
    { at: 4000, durationMs: null, status: 200 },
  ]);
  assert.equal(result.count, 4);
  assert.equal(result.averageLatencyMs, 200);
  assert.equal(result.errorRatePercent, 25);
});

test('threshold evaluation classifies configured capacity bands', () => {
  assert.equal(evaluateThreshold(91, { warning: 60, critical: 75, saturation: 90 }), 'SATURATION_RISK');
  assert.equal(evaluateThreshold(80, { warning: 60, critical: 75, saturation: 90 }), 'CRITICAL');
  assert.equal(evaluateThreshold(65, { warning: 60, critical: 75, saturation: 90 }), 'WARNING');
  assert.equal(evaluateThreshold(55, { warning: 60, critical: 75, saturation: 90 }), 'NORMAL');
});

test('intelligence engine records anonymised application request aggregates', () => {
  const store = { data: { assets: [] }, save() {} };
  const engine = createIntelligence({ store, config: { sampleIntervalSec: 30 }, notifier: { notify() {} }, audit: { record() {} } });
  engine.recordRequest({ method: 'GET', path: '/api/v1/school/students/123?name=private', statusCode: 200, durationMs: 120 });
  engine.recordRequest({ method: 'POST', path: '/api/v1/auth/login', statusCode: 500, durationMs: 480 });
  engine.recordRequest({ method: 'GET', path: '/api/v1/monitoring/analytics', statusCode: 200, durationMs: 4 });
  engine.recordRequest({ method: 'GET', path: '/api/v1/network/overview', statusCode: 200, durationMs: 4 });
  const overview = engine.overview();
  assert.equal(overview.application.requestsLastMinute, 2);
  assert.equal(overview.application.errorRatePercent, 50);
  assert.equal(overview.application.averageLatencyMs, 300);
  assert.equal(JSON.stringify(store.data.intelligence).includes('private'), false);
  assert.equal(JSON.stringify(store.data.intelligence).includes('/123'), false);
});

test('application request telemetry includes ordinary website document requests', () => {
  const store = { data: { assets: [] }, save() {} };
  const engine = createIntelligence({ store, config: { sampleIntervalSec: 10 }, notifier: { notify() {} }, audit: { record() {} } });
  engine.recordRequest({ method: 'GET', path: '/', statusCode: 200, durationMs: 18 });
  engine.recordRequest({ method: 'GET', path: '/assets/app.js', statusCode: 200, durationMs: 8 });
  assert.equal(engine.overview().application.requestsLastMinute, 2);
});

test('intelligence engine flags capacity risks but never performs remediation', () => {
  const store = { data: { assets: [] }, save() {} };
  const engine = createIntelligence({ store, config: { sampleIntervalSec: 30 }, notifier: { notify() {} }, audit: { record() {} } });
  engine.setCapacityProfile({ resourceId: 'MOAUM_APPLICATION', metric: 'requestsPerSecond', testedCapacity: 10, warningPercent: 60, criticalPercent: 75, saturationPercent: 90 });
  engine.recordRequest({ method: 'GET', path: '/api/v1/assets', statusCode: 200, durationMs: 20, at: Date.now() - 30000 });
  for (let i = 0; i < 1000; i++) engine.recordRequest({ method: 'GET', path: '/api/v1/assets', statusCode: 200, durationMs: 20 });
  engine.tick();
  const result = engine.overview();
  assert.ok(result.application.requestsLastMinute > 0);
  assert.ok(engine.listEvents().some((event) => event.metric === 'requestsPerSecond'));
  assert.equal(engine.capabilities().automaticRemediation, false);
});


test('resource capacity events require confirmation samples and clear when utilisation recovers', () => {
  const store = { data: { assets: [{ id: 'node-1', name: 'Node 1', monitoringEnabled: true }] }, save() {} };
  const engine = createIntelligence({ store, config: { sampleIntervalSec: 30 }, notifier: { notify() {} }, audit: { record() {} } });
  engine.setCapacityProfile({ resourceId: 'node-1', metric: 'cpuPercent', testedCapacity: 100, warningPercent: 60, criticalPercent: 75, saturationPercent: 90 });
  engine.recordAssetSample(store.data.assets[0], { cpu: 80, mem: 40, disk: 40, net: 10, latency: 20 });
  assert.equal(engine.listEvents().length, 0, 'single warning sample is not enough to create a noisy event');
  engine.recordAssetSample(store.data.assets[0], { cpu: 82, mem: 40, disk: 40, net: 10, latency: 20 });
  assert.equal(engine.listEvents().length, 1);
  assert.equal(engine.listEvents()[0].metric, 'cpuPercent');
  engine.recordAssetSample(store.data.assets[0], { cpu: 40, mem: 40, disk: 40, net: 10, latency: 20 });
  assert.equal(engine.listEvents().length, 1, 'a single low sample does not clear an event');
  engine.recordAssetSample(store.data.assets[0], { cpu: 40, mem: 40, disk: 40, net: 10, latency: 20 });
  assert.equal(engine.listEvents().length, 0, 'event resolves after two low samples below the hysteresis boundary');
  assert.equal(engine.listEvents({ status: 'ALL' })[0].status, 'RESOLVED');
});


test('overall risk includes existing critical infrastructure health, alerts and incidents', () => {
  const store = { data: { assets: [{ id: 'critical-db', name: 'Critical DB', monitoringEnabled: true, status: 'OFFLINE', criticality: 'CRITICAL' }], alerts: [], incidents: [] }, save() {} };
  const engine = createIntelligence({ store, config: { sampleIntervalSec: 30 }, notifier: { notify() {} }, audit: { record() {} } });
  assert.equal(engine.overview().risk, 'EMERGENCY');
  store.data.assets[0].status = 'ONLINE';
  store.data.alerts.push({ id: 'alert-1', status: 'ACTIVE', severity: 'CRITICAL' });
  assert.equal(engine.overview().risk, 'CRITICAL');
});


test('percentage capacity profiles reject impossible ceilings above 100 percent', () => {
  const store = { data: { assets: [{ id: 'node-1', name: 'Node 1', monitoringEnabled: true }] }, save() {} };
  const engine = createIntelligence({ store, config: { sampleIntervalSec: 30 }, notifier: { notify() {} }, audit: { record() {} } });
  assert.throws(() => engine.setCapacityProfile({ resourceId: 'node-1', metric: 'cpuPercent', testedCapacity: 150 }), /no greater than 100/);
});

// Phase 5 unit tests: YouTube prune logic, onboarding migration,
// bounded daily history, and file-level sync between the shared spec
// and the MAIN-world / bridge implementations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  pruneYouTubeAds, normalizeState, YOUTUBE_COSMETIC_SELECTORS,
  YOUTUBE_MAX_SELECTORS, YOUTUBE_AD_KEYS,
} from '../extension/shared.js';

function playerResponse() {
  return {
    playabilityStatus: { status: 'OK' },
    streamingData: { formats: [{ itag: 18, url: 'https://video.example/v' }] },
    videoDetails: { videoId: 'abc123', title: 'Real video', isLive: false },
    adPlacements: [{ adPlacementRenderer: { config: {} } }],
    playerAds: [{ playerLegacyDesktopWatchAdsRenderer: {} }],
    adSlots: [{ adSlotRenderer: {} }],
  };
}

test('youtube prune removes ad fields, keeps video fields intact', () => {
  const res = playerResponse();
  const removed = pruneYouTubeAds(res);
  assert.equal(removed, 3);
  assert.equal('adPlacements' in res, false);
  assert.equal('playerAds' in res, false);
  assert.equal('adSlots' in res, false);
  assert.equal(res.videoDetails.title, 'Real video');
  assert.equal(res.streamingData.formats[0].itag, 18);
  assert.equal(res.playabilityStatus.status, 'OK');
});

test('youtube prune handles nested playerResponse and SPA second video', () => {
  const first = { playerResponse: playerResponse(), contents: [] };
  assert.equal(pruneYouTubeAds(first), 3);
  const second = { response: { playerResponse: playerResponse() } };
  assert.equal(pruneYouTubeAds(second), 3);
  assert.equal(second.response.playerResponse.videoDetails.videoId, 'abc123');
});

test('youtube prune drops in-feed adSlotRenderer entries only', () => {
  const browse = {
    contents: [
      { videoRenderer: { videoId: 'keep1' } },
      { adSlotRenderer: { ad: true } },
      { richItemRenderer: { content: { adSlotRenderer: {} } } },
      { videoRenderer: { videoId: 'keep2' } },
    ],
  };
  const removed = pruneYouTubeAds(browse);
  assert.ok(removed >= 1);
  const ids = browse.contents
    .map((c) => c.videoRenderer?.videoId)
    .filter(Boolean);
  assert.deepEqual(ids, ['keep1', 'keep2']);
  assert.equal(browse.contents.some((c) => 'adSlotRenderer' in c), false);
});

test('youtube prune leaves premium and live shaped responses untouched', () => {
  const premium = {
    playabilityStatus: { status: 'OK' },
    videoDetails: { videoId: 'p1', isLive: true },
    streamingData: { hlsManifestUrl: 'https://video.example/live.m3u8' },
  };
  const snapshot = structuredClone(premium);
  assert.equal(pruneYouTubeAds(premium), 0);
  assert.deepEqual(premium, snapshot);
});

test('youtube prune is fail-open on malformed shapes', () => {
  assert.equal(pruneYouTubeAds(null), 0);
  assert.equal(pruneYouTubeAds('adPlacements'), 0);
  assert.equal(pruneYouTubeAds(42), 0);
  const frozen = Object.freeze({ adPlacements: [1], videoDetails: { videoId: 'x' } });
  assert.doesNotThrow(() => pruneYouTubeAds(frozen));
  const cyclic = { adSlots: [] };
  cyclic.self = cyclic;
  assert.doesNotThrow(() => pruneYouTubeAds(cyclic));
  assert.equal('adSlots' in cyclic, false);
});

test('youtube prune respects node budget on huge payloads', () => {
  const huge = { items: Array.from({ length: 5000 }, (_, i) => ({ i, adSlots: [i] })) };
  const removed = pruneYouTubeAds(huge, 0, { nodes: 100 });
  assert.ok(removed <= 100);
});

test('onboarding: fresh install unseen, upgrade marked seen', () => {
  assert.equal(normalizeState(null).onboardingSeen, false);
  assert.equal(normalizeState({ mode: 'balanced' }).onboardingSeen, true); // legacy shape
  const upgraded = normalizeState({ schemaVersion: 3, mode: 'max', theme: 'light' });
  assert.equal(upgraded.schemaVersion, 4);
  assert.equal(upgraded.onboardingSeen, true);
  assert.equal(upgraded.mode, 'max');
  const explicit = normalizeState({ schemaVersion: 4, onboardingSeen: false });
  assert.equal(explicit.onboardingSeen, false);
});

test('daily history is sanitized and capped at 90 days', () => {
  const byDay = {};
  for (let i = 0; i < 200; i += 1) {
    const d = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    byDay[d] = i;
  }
  byDay['not-a-date'] = 5;
  byDay['2027-06-01'] = -3;
  const state = normalizeState({ stats: { totalBlocked: 10, byDay, byCategory: { ads: 4.9, bad: 'x' } } });
  assert.equal(Object.keys(state.stats.byDay).length, 90);
  assert.equal(state.stats.byDay['not-a-date'], undefined);
  assert.equal(state.stats.byDay['2027-06-01'], 0);
  assert.equal(state.stats.byCategory.ads, 4);
  assert.equal(state.stats.byCategory.bad, undefined);
});

test('youtube implementations stay in sync with the shared spec', () => {
  const main = readFileSync(new URL('../extension/youtube.js', import.meta.url), 'utf8');
  const bridge = readFileSync(new URL('../extension/youtube-bridge.js', import.meta.url), 'utf8');
  for (const key of YOUTUBE_AD_KEYS) assert.ok(main.includes(`'${key}'`), key);
  for (const sel of [...YOUTUBE_COSMETIC_SELECTORS, ...YOUTUBE_MAX_SELECTORS]) {
    assert.ok(bridge.includes(`'${sel}'`), sel);
  }
  // Safety invariants: no attestation spoofing, no fake premium, no eval.
  for (const banned of ['eval(', 'Function(', 'innerHTML =', 'document.write']) {
    assert.equal(main.includes(banned), false, banned);
    assert.equal(bridge.includes(banned), false, banned);
  }
  assert.ok(main.includes('samrev-youtube'));
  assert.ok(bridge.includes('samrev-youtube'));
});

test('manifest youtube scripts run first, no new permissions', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.version, '1.0.0');
  assert.deepEqual(manifest.permissions, [
    'declarativeNetRequest', 'declarativeNetRequestFeedback', 'storage', 'activeTab',
  ]);
  assert.equal(manifest.content_scripts[0].js[0], 'youtube.js');
  assert.equal(manifest.content_scripts[0].world, 'MAIN');
  assert.equal(manifest.content_scripts[1].js[0], 'youtube-bridge.js');
  const matches = manifest.content_scripts[0].matches.join(' ');
  for (const host of ['www.youtube.com', 'm.youtube.com', 'music.youtube.com']) {
    assert.ok(matches.includes(host), host);
  }
});

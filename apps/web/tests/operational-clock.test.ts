import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import test from "node:test";
import { OperationalClock } from "../src/components/layout/operational-clock";
import {
  DEVICE_CLOCK_DRIFT_THRESHOLD_MS,
  startOperationalClockScheduler,
  type OperationalClockEnvironment,
} from "../src/lib/operational-clock-scheduler";

test("server clock markup preserves the initial value without hydration suppression", () => {
  const initialIso = "2026-07-13T09:29:26.123Z";
  const html = renderToString(createElement(OperationalClock, { initialIso }));

  assert.match(html, /data-operational-clock="true"/);
  assert.match(html, /dateTime="2026-07-13T09:29:26\.123Z"/);
  assert.match(html, /2026-07-13 03:29:26 MDT/);
  assert.doesNotMatch(html, /aria-live/);
  assert.doesNotMatch(html, /suppressHydrationWarning/);
});

test("visible desktop uses one aligned timer for sixty current-time ticks", () => {
  const fake = new FakeClockEnvironment(1_789_331_366_250);
  const ticks: number[] = [];
  const shellRenderCount = 1;
  const cleanup = startOperationalClockScheduler({
    environment: fake,
    initialServerEpochMs: fake.wallNow(),
    onTick: (epochMs) => ticks.push(epochMs),
  });

  assert.deepEqual(ticks, [1_789_331_366_250]);
  assert.equal(fake.activeTimerCount, 1);
  assert.equal(fake.nextDelayMs, 750);

  for (let tick = 0; tick < 60; tick += 1) {
    fake.advanceToNextTimer(tick === 30 ? 1_013 : undefined);
    assert.equal(fake.activeTimerCount, 1);
  }

  assert.equal(ticks.length, 61);
  assert.equal(shellRenderCount, 1);
  assert.equal(ticks.at(-1), fake.wallNow());
  assert.ok(
    fake.scheduledDelays.some((delay) => delay === 987),
    "a delayed callback must realign from Date.now instead of accumulating drift",
  );

  cleanup();
  assert.equal(fake.activeTimerCount, 0);
  assert.equal(fake.documentListenerCount, 0);
  assert.equal(fake.viewportListenerCount, 0);
});

test("hidden and narrow clocks pause, then resume immediately with one timer", () => {
  const fake = new FakeClockEnvironment(1_789_331_366_250);
  const ticks: number[] = [];
  const running: boolean[] = [];
  const cleanup = startOperationalClockScheduler({
    environment: fake,
    initialServerEpochMs: fake.wallNow(),
    onRunningChange: (value) => running.push(value),
    onTick: (epochMs) => ticks.push(epochMs),
  });

  fake.setDocumentVisible(false);
  assert.equal(fake.activeTimerCount, 0);
  fake.elapseWithoutTimers(60_000);
  assert.equal(ticks.length, 1);

  fake.setDocumentVisible(true);
  assert.equal(ticks.at(-1), fake.wallNow());
  assert.equal(fake.activeTimerCount, 1);

  fake.setViewportVisible(false);
  assert.equal(fake.activeTimerCount, 0);
  fake.elapseWithoutTimers(60_000);
  assert.equal(ticks.length, 2);

  fake.setViewportVisible(true);
  assert.equal(ticks.at(-1), fake.wallNow());
  assert.equal(fake.activeTimerCount, 1);
  assert.deepEqual(running, [true, false, true, false, true]);

  cleanup();
  assert.equal(fake.activeTimerCount, 0);
  assert.equal(fake.documentListenerCount, 0);
  assert.equal(fake.viewportListenerCount, 0);

  const tickCountAfterCleanup = ticks.length;
  const runningChangesAfterCleanup = running.length;
  fake.emitDocumentVisibility();
  fake.emitViewportVisibility();
  fake.elapseWithoutTimers(60_000);
  assert.equal(ticks.length, tickCountAfterCleanup);
  assert.equal(running.length, runningChangesAfterCleanup);
});

test("fractional monotonic time and truncated early timers render each displayed second once", () => {
  // Chromium truncates fractional setTimeout delays and performance.now() is
  // fractional, so a timer aligned to the next second can fire just before the
  // boundary (WEB-E2E-02 measured 85-104 renders per 60 s, limit 62).
  const fake = new FakeClockEnvironment(1_789_331_366_250, {
    dispatchLatencyMs: 0.3,
    initialMonotonicMs: 1234.5678,
    truncateDelays: true,
  });
  const ticks: number[] = [];
  const driftStates: boolean[] = [];
  const cleanup = startOperationalClockScheduler({
    environment: fake,
    initialServerEpochMs: fake.wallNow(),
    onDriftChange: (drifted) => driftStates.push(drifted),
    onTick: (epochMs) => ticks.push(epochMs),
  });

  // Fire every timer that falls inside one 60 s window: 60 second boundaries
  // plus the mount render allow at most 61 renders.
  const startedAt = fake.monotonicNow();
  let firedTimers = 0;
  while ((fake.nextDueAt ?? Infinity) - startedAt <= 60_000 && firedTimers < 10_000) {
    fake.advanceToNextTimer();
    firedTimers += 1;
    assert.equal(fake.activeTimerCount, 1);
  }

  assert.ok(ticks.length <= 61, `expected at most 61 renders, got ${ticks.length}`);
  assert.ok(ticks.length >= 59, `expected about one render per second, got ${ticks.length}`);
  const seconds = ticks.map((epochMs) => Math.floor(epochMs / 1000));
  assert.equal(
    new Set(seconds).size,
    seconds.length,
    "no two renders may show the same second",
  );
  assert.deepEqual(driftStates, []);

  // Drift detection keeps running when an early timer skips the render.
  fake.shiftWallClock(DEVICE_CLOCK_DRIFT_THRESHOLD_MS + 1_000);
  let guard = 0;
  while (driftStates.length === 0 && guard < 10) {
    fake.advanceToNextTimer();
    guard += 1;
  }
  assert.deepEqual(driftStates, [true]);

  cleanup();
  assert.equal(fake.activeTimerCount, 0);
});

test("an early timer that fires inside the rendered second reschedules without rendering", () => {
  const fake = new FakeClockEnvironment(1_789_331_366_000, {
    earlyFireMs: 0.6,
  });
  const ticks: number[] = [];
  const cleanup = startOperationalClockScheduler({
    environment: fake,
    initialServerEpochMs: fake.wallNow(),
    onTick: (epochMs) => ticks.push(epochMs),
  });

  assert.deepEqual(ticks, [1_789_331_366_000]);
  fake.advanceToNextTimer();
  assert.equal(ticks.length, 1, "a timer 0.6 ms early must not re-render 366");
  assert.equal(fake.activeTimerCount, 1);
  assert.ok(
    Number.isInteger(fake.nextDelayMs) && (fake.nextDelayMs ?? 0) >= 1,
    `the reschedule waits a whole number of at least 1 ms, got ${fake.nextDelayMs}`,
  );
  let guard = 0;
  while (ticks.length === 1 && guard < 5) {
    fake.advanceToNextTimer();
    guard += 1;
  }
  assert.equal(ticks.length, 2);
  assert.equal(Math.floor((ticks.at(-1) ?? 0) / 1000), 1_789_331_367);
  assert.equal(fake.activeTimerCount, 1);

  cleanup();
});

test("a 2099 client wall clock cannot replace the server epoch and raises localized drift state", () => {
  const serverEpochMs = Date.parse("2026-07-24T18:00:00.000Z");
  const fake = new FakeClockEnvironment(Date.parse("2099-06-18T20:30:00.000Z"));
  const ticks: number[] = [];
  const driftStates: boolean[] = [];
  const cleanup = startOperationalClockScheduler({
    environment: fake,
    initialServerEpochMs: serverEpochMs,
    onDriftChange: (drifted) => driftStates.push(drifted),
    onTick: (epochMs) => ticks.push(epochMs),
  });

  assert.equal(ticks[0], serverEpochMs);
  assert.deepEqual(driftStates, [true]);
  fake.advanceToNextTimer();
  assert.ok((ticks.at(-1) ?? 0) < Date.parse("2027-01-01T00:00:00.000Z"));

  cleanup();
});

interface FakeTimerBehaviour {
  /** Fractional time between the timer being due and its callback running. */
  dispatchLatencyMs?: number;
  /** The timer fires this long before its due time (never before now). */
  earlyFireMs?: number;
  initialMonotonicMs?: number;
  /** Chromium truncates fractional setTimeout delays to whole milliseconds. */
  truncateDelays?: boolean;
}

class FakeClockEnvironment implements OperationalClockEnvironment<number> {
  private currentWallEpochMs: number;
  private currentMonotonicMs: number;
  private readonly behaviour: FakeTimerBehaviour;
  private documentVisible = true;
  private viewportVisible = true;
  private nextTimerHandle = 1;
  private readonly timers = new Map<
    number,
    { callback: () => void; delayMs: number; dueAt: number }
  >();
  private readonly documentListeners = new Set<() => void>();
  private readonly viewportListeners = new Set<() => void>();
  readonly scheduledDelays: number[] = [];

  constructor(initialEpochMs: number, behaviour: FakeTimerBehaviour = {}) {
    this.currentWallEpochMs = initialEpochMs;
    this.behaviour = behaviour;
    this.currentMonotonicMs = behaviour.initialMonotonicMs ?? 0;
  }

  get activeTimerCount(): number {
    return this.timers.size;
  }

  get documentListenerCount(): number {
    return this.documentListeners.size;
  }

  get nextDueAt(): number | undefined {
    return [...this.timers.values()][0]?.dueAt;
  }

  get nextDelayMs(): number | undefined {
    return [...this.timers.values()][0]?.delayMs;
  }

  get viewportListenerCount(): number {
    return this.viewportListeners.size;
  }

  cancelTimer = (handle: number) => {
    this.timers.delete(handle);
  };

  isDocumentVisible = () => this.documentVisible;

  isViewportVisible = () => this.viewportVisible;

  monotonicNow = () => this.currentMonotonicMs;

  scheduleTimer = (callback: () => void, delayMs: number) => {
    const handle = this.nextTimerHandle;
    this.nextTimerHandle += 1;
    this.scheduledDelays.push(delayMs);
    const effectiveDelayMs = this.behaviour.truncateDelays
      ? Math.trunc(delayMs)
      : delayMs;
    const firesAfterMs =
      Math.max(0, effectiveDelayMs - (this.behaviour.earlyFireMs ?? 0)) +
      (this.behaviour.dispatchLatencyMs ?? 0);
    this.timers.set(handle, {
      callback,
      delayMs,
      dueAt: this.currentMonotonicMs + firesAfterMs,
    });
    return handle;
  };

  subscribeDocumentVisibility = (callback: () => void) => {
    this.documentListeners.add(callback);
    return () => this.documentListeners.delete(callback);
  };

  subscribeViewportVisibility = (callback: () => void) => {
    this.viewportListeners.add(callback);
    return () => this.viewportListeners.delete(callback);
  };

  advanceToNextTimer(extraDelayMs = 0): void {
    assert.equal(this.timers.size, 1);
    const [handle, timer] = [...this.timers.entries()][0];
    this.timers.delete(handle);
    const elapsed = timer.dueAt + extraDelayMs - this.currentMonotonicMs;
    this.currentMonotonicMs += elapsed;
    this.currentWallEpochMs += elapsed;
    timer.callback();
  }

  shiftWallClock(offsetMs: number): void {
    this.currentWallEpochMs += offsetMs;
  }

  elapseWithoutTimers(durationMs: number): void {
    this.currentMonotonicMs += durationMs;
    this.currentWallEpochMs += durationMs;
  }

  emitDocumentVisibility(): void {
    for (const callback of this.documentListeners) callback();
  }

  emitViewportVisibility(): void {
    for (const callback of this.viewportListeners) callback();
  }

  setDocumentVisible(visible: boolean): void {
    this.documentVisible = visible;
    this.emitDocumentVisibility();
  }

  setViewportVisible(visible: boolean): void {
    this.viewportVisible = visible;
    this.emitViewportVisibility();
  }

  wallNow = () => this.currentWallEpochMs;
}

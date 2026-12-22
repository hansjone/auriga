import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AurigaBackdrop from './AurigaBackdrop.vue';

function createMockContext() {
  const grad = { addColorStop: vi.fn() };
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    createRadialGradient: vi.fn(() => grad),
    createLinearGradient: vi.fn(() => grad),
    fillRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    setLineDash: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
  };
}

describe('AurigaBackdrop', () => {
  const originalUa = globalThis.navigator.userAgent;
  const originalMatchMedia = globalThis.matchMedia;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(globalThis.navigator, 'userAgent', {
      value: originalUa,
      configurable: true,
    });
    Object.defineProperty(document, 'hidden', {
      value: false,
      configurable: true,
    });
    globalThis.matchMedia = originalMatchMedia;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });

  it('starts animation loop, pauses on hidden, and cleans up on unmount', () => {
    Object.defineProperty(globalThis.navigator, 'userAgent', {
      value: 'Mozilla/5.0 Chrome/130.0.0.0',
      configurable: true,
    });
    const ctx = createMockContext();
    vi.spyOn(
      globalThis.HTMLCanvasElement.prototype,
      'getContext',
    ).mockReturnValue(ctx as unknown as globalThis.CanvasRenderingContext2D);

    const raf = vi.fn(() => 42);
    const cancelRaf = vi.fn();
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = cancelRaf;
    globalThis.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof globalThis.matchMedia;

    const removeWindowSpy = vi.spyOn(globalThis, 'removeEventListener');
    const removeDocSpy = vi.spyOn(document, 'removeEventListener');

    const wrapper = mount(AurigaBackdrop, {
      props: { light: false, variant: 'hero' },
    });
    expect(raf).toHaveBeenCalledTimes(1);

    // Hide document: stops rAF without extra draw
    Object.defineProperty(document, 'hidden', {
      value: true,
      configurable: true,
    });
    document.dispatchEvent(new globalThis.Event('visibilitychange'));
    expect(cancelRaf).toHaveBeenCalledWith(42);
    expect(ctx.clearRect).not.toHaveBeenCalled();

    // Show document again: restarts rAF
    Object.defineProperty(document, 'hidden', {
      value: false,
      configurable: true,
    });
    document.dispatchEvent(new globalThis.Event('visibilitychange'));
    expect(raf).toHaveBeenCalledTimes(2);

    wrapper.unmount();
    expect(cancelRaf).toHaveBeenCalledTimes(2);
    expect(removeWindowSpy).toHaveBeenCalledWith(
      'resize',
      expect.any(Function),
    );
    expect(removeWindowSpy).toHaveBeenCalledWith(
      'pointermove',
      expect.any(Function),
    );
    expect(removeDocSpy).toHaveBeenCalledWith(
      'visibilitychange',
      expect.any(Function),
    );
  });

  it('renders a single static frame without rAF under prefers-reduced-motion', () => {
    Object.defineProperty(globalThis.navigator, 'userAgent', {
      value: 'Mozilla/5.0 Chrome/130.0.0.0',
      configurable: true,
    });
    const ctx = createMockContext();
    vi.spyOn(
      globalThis.HTMLCanvasElement.prototype,
      'getContext',
    ).mockReturnValue(ctx as unknown as globalThis.CanvasRenderingContext2D);

    const raf = vi.fn(() => 99);
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = vi.fn();
    globalThis.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof globalThis.matchMedia;

    const wrapper = mount(AurigaBackdrop, { props: { light: true } });
    expect(raf).not.toHaveBeenCalled();
    expect(ctx.clearRect).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('handles rAF timestamps earlier than performance.now() without crashing', () => {
    Object.defineProperty(globalThis.navigator, 'userAgent', {
      value: 'Mozilla/5.0 Chrome/130.0.0.0',
      configurable: true,
    });
    const ctx = createMockContext();
    vi.spyOn(
      globalThis.HTMLCanvasElement.prototype,
      'getContext',
    ).mockReturnValue(ctx as unknown as globalThis.CanvasRenderingContext2D);

    let capturedTick: ((now: number) => void) | undefined;
    const raf = vi.fn((cb: (now: number) => void) => {
      capturedTick = cb;
      return 7;
    });
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = vi.fn();
    globalThis.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof globalThis.matchMedia;

    const wrapper = mount(AurigaBackdrop, { props: { variant: 'hero' } });
    expect(capturedTick).toBeDefined();
    // Simulate Chromium delivering a frame start timestamp earlier than mount time
    const earlierTs = globalThis.performance.now() - 12;
    expect(() => capturedTick!(earlierTs)).not.toThrow();
    expect(() => capturedTick!(earlierTs - 2)).not.toThrow();
    expect(() => capturedTick!(earlierTs + 16)).not.toThrow();
    expect(raf).toHaveBeenCalledTimes(4);
    wrapper.unmount();
  });
});

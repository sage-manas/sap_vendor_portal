import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ToastNotification from './ToastNotification';

// A toast counts down, waits while someone is reading it, and plays a short
// exit before it is removed — whether it timed out or was dismissed.

const EXIT_MS = 120;
const toast = (overrides = {}) => ({ id: 't1', type: 'success', message: 'Form 16A request copied.', duration: 5000, ...overrides });

describe('a toast', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  // One step per timer that schedules the next: the exit's timer is set by an
  // effect, which React runs only once the act() around the countdown ends.
  const advance = (ms) => act(() => { vi.advanceTimersByTime(ms); });

  it('removes itself once its time is up, after a short exit', () => {
    const removeToast = vi.fn();
    render(<ToastNotification toasts={[toast()]} removeToast={removeToast} />);

    advance(5000);
    // Leaving: already gone for assistive tech, still on screen for the exit.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(removeToast).not.toHaveBeenCalled();

    advance(EXIT_MS);
    expect(removeToast).toHaveBeenCalledWith('t1');
  });

  it('waits while it is hovered, then finishes the time it had left', () => {
    const removeToast = vi.fn();
    render(<ToastNotification toasts={[toast()]} removeToast={removeToast} />);
    const el = screen.getByRole('alert');

    advance(2000);
    fireEvent.mouseEnter(el);
    advance(30_000);
    expect(removeToast).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeInTheDocument();

    fireEvent.mouseLeave(el);
    advance(2999);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    advance(1);
    advance(EXIT_MS);
    expect(removeToast).toHaveBeenCalledWith('t1');
  });

  it('is dismissed at once from Dismiss, with the same exit', () => {
    const removeToast = vi.fn();
    render(<ToastNotification toasts={[toast()]} removeToast={removeToast} />);

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    advance(EXIT_MS);
    expect(removeToast).toHaveBeenCalledTimes(1);
  });

  it('does not restart its countdown when the portal re-renders it', () => {
    const removeToast = vi.fn();
    const { rerender } = render(<ToastNotification toasts={[toast()]} removeToast={removeToast} />);

    advance(4000);
    // The portal passes a new removeToast on each of its renders.
    rerender(<ToastNotification toasts={[toast()]} removeToast={(id) => removeToast(id)} />);
    advance(1000);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    advance(EXIT_MS);
    expect(removeToast).toHaveBeenCalledWith('t1');
  });
});

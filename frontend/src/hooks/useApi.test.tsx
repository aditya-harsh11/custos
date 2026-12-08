import { renderHook, waitFor, act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { useApi } from "./useApi";

describe("useApi", () => {
  it("loads data", async () => {
    const load = vi.fn().mockResolvedValue(["a", "b"]);
    const { result } = renderHook(() => useApi(load));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data).toEqual(["a", "b"]);
    expect(result.current.error).toBeNull();
  });

  it("keeps the readable message from an ApiError and loads again on reload", async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(503, "The model is busy. Try again soon."))
      .mockResolvedValueOnce("ok");
    const { result } = renderHook(() => useApi(load));
    await waitFor(() => expect(result.current.error).toBe("The model is busy. Try again soon."));
    expect(result.current.data).toBeNull();

    act(() => result.current.reload());
    await waitFor(() => expect(result.current.data).toBe("ok"));
    expect(result.current.error).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("hides the details of an unexpected error", async () => {
    const load = vi.fn().mockRejectedValue(new Error("undefined is not a function"));
    const { result } = renderHook(() => useApi(load));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.error).toBe("Something went wrong. Please try again.");
  });

  it("does not load again when re-rendered with the same loader", async () => {
    const load = vi.fn().mockResolvedValue(1);
    const { result, rerender } = renderHook(() => useApi(load));
    await waitFor(() => expect(result.current.loading).toBe(false));
    rerender();
    rerender();
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe("useApi polling", () => {
  afterEach(() => vi.useRealTimers());

  it("refreshes every interval while the condition holds, then stops", async () => {
    vi.useFakeTimers();
    const load = vi
      .fn<() => Promise<{ status: string }>>()
      .mockResolvedValueOnce({ status: "running" })
      .mockResolvedValueOnce({ status: "running" })
      .mockResolvedValue({ status: "completed" });
    const { result } = renderHook(() =>
      useApi(load, { pollWhile: (d) => d.status === "running", pollMs: 3000 }),
    );

    await act(async () => {});
    expect(result.current.data).toEqual({ status: "running" });
    expect(load).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(load).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(result.current.data).toEqual({ status: "completed" });
    expect(load).toHaveBeenCalledTimes(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("keeps showing the last good data, with a message, when a refresh fails, and recovers", async () => {
    vi.useFakeTimers();
    const load = vi
      .fn<() => Promise<{ status: string; n: number }>>()
      .mockResolvedValueOnce({ status: "running", n: 1 })
      .mockRejectedValueOnce(new ApiError(0, "Cannot reach the Custos server."))
      .mockResolvedValue({ status: "running", n: 3 });
    const { result } = renderHook(() =>
      useApi(load, { pollWhile: (d) => d.status === "running", pollMs: 1000 }),
    );

    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(result.current.error).toBe("Cannot reach the Custos server.");
    expect(result.current.data).toEqual({ status: "running", n: 1 });
    expect(result.current.loading).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(result.current.error).toBeNull();
    expect(result.current.data).toEqual({ status: "running", n: 3 });
  });

  it("stops polling when the screen is closed", async () => {
    vi.useFakeTimers();
    const load = vi.fn().mockResolvedValue({ status: "running" });
    const { unmount } = renderHook(() =>
      useApi(load, { pollWhile: () => true, pollMs: 1000 }),
    );
    await act(async () => {});
    unmount();
    await vi.advanceTimersByTimeAsync(10000);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

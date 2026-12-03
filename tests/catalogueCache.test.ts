import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearCachedSongs,
  readCachedSongs,
  writeCachedSongs,
} from "../lib/catalogueCache";

const KEY = "lumbo_catalogue_v1";
const song = (id: string) => ({ id, title: `Song ${id}`, author: "Artist" });

let store: Map<string, string>;

beforeEach(() => {
  store = new Map();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("catalogue cache", () => {
  it("round-trips the last successful song list", () => {
    writeCachedSongs([song("a"), song("b")]);
    expect(readCachedSongs()).toEqual([song("a"), song("b")]);
  });

  it("ignores corrupt, foreign and empty entries", () => {
    store.set(KEY, "not json");
    expect(readCachedSongs()).toEqual([]);

    store.set(KEY, JSON.stringify({ songs: [{ title: "missing id" }] }));
    expect(readCachedSongs()).toEqual([]);

    writeCachedSongs([song("a")]);
    writeCachedSongs([]);
    expect(readCachedSongs()).toEqual([song("a")]);
  });

  it("drops a list older than the freshness window", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    writeCachedSongs([song("a")]);

    vi.setSystemTime(new Date("2026-12-10T00:00:00Z"));
    expect(readCachedSongs()).toEqual([]);
    expect(store.has(KEY)).toBe(false);
  });

  it("clears the cached list on request", () => {
    writeCachedSongs([song("a")]);
    clearCachedSongs();
    expect(readCachedSongs()).toEqual([]);
  });
});

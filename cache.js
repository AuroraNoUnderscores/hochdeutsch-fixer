// S3-FIFO adaptive cache (Yang et al., SOSP 2023: "FIFO queues are all you
// need for cache eviction") with O(1) circular ring buffers, 2-bit access
// frequency counters, and 64-bit avalanche string fingerprinting for ghost entries.
// Eliminates scan-induced cache pollution (e.g., long PDFs or one-hit tokens)
// without pointer-chasing LRU overhead on reads.
(function (root) {
  'use strict';

  // Fast dual-32-bit FNV-1a + MurmurHash3 fmix32 avalanche producing a compact
  // 64-bit BigInt fingerprint with strong bit dispersion and negligible collisions.
  function fmix32(h) {
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
  }

  function fingerprint64(key) {
    const s = typeof key === 'string' ? key : String(key);
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ (c & 0xff), 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ ((c >>> 8) ^ (c & 0xff) ^ i), 0x85ebca6b) >>> 0;
    }
    h1 = fmix32(h1 ^ s.length);
    h2 = fmix32(h2 ^ (h1 >>> 1));
    return (BigInt(h1) << 32n) | BigInt(h2);
  }

  // O(1) amortized circular ring deque avoiding Array.prototype.shift() O(N).
  class RingDeque {
    constructor(initialCap = 64) {
      let cap = 16;
      while (cap < initialCap) cap <<= 1;
      this._buf = new Array(cap);
      this._mask = cap - 1;
      this._head = 0;
      this._tail = 0;
      this._len = 0;
    }

    get length() { return this._len; }

    push(item) {
      if (this._len === this._buf.length) this._grow();
      this._buf[this._tail] = item;
      this._tail = (this._tail + 1) & this._mask;
      this._len++;
    }

    shift() {
      if (this._len === 0) return undefined;
      const item = this._buf[this._head];
      this._buf[this._head] = undefined;
      this._head = (this._head + 1) & this._mask;
      this._len--;
      return item;
    }

    clear() {
      this._buf.fill(undefined);
      this._head = 0;
      this._tail = 0;
      this._len = 0;
    }

    _grow() {
      const old = this._buf;
      const next = new Array(old.length << 1);
      for (let i = 0; i < this._len; i++) {
        next[i] = old[(this._head + i) & this._mask];
      }
      this._buf = next;
      this._mask = next.length - 1;
      this._head = 0;
      this._tail = this._len;
    }
  }

  // Bounded ghost set keyed by 64-bit fingerprints, evicted in strict FIFO order.
  // JS Set preserves insertion order with O(1) has/add/delete and no stale ring entries.
  class GhostQueue {
    constructor(maxSize) {
      this.maxSize = Math.max(1, maxSize | 0);
      this._set = new Set();
    }

    has(fp) { return this._set.has(fp); }

    add(fp) {
      if (this._set.has(fp)) return;
      while (this._set.size >= this.maxSize) {
        const oldest = this._set.values().next().value;
        if (oldest === undefined) break;
        this._set.delete(oldest);
      }
      this._set.add(fp);
    }

    delete(fp) { this._set.delete(fp); }

    clear() { this._set.clear(); }

    get size() { return this._set.size; }
  }

  // S3-FIFO Cache:
  //   - Small queue S: 10% of capacity (filters one-hit wonders from scans)
  //   - Main queue M:  90% of capacity (retains frequently revisited items via 2-bit freq)
  //   - Ghost queue G: 90% of capacity (fingerprints of recently evicted S entries)
  class S3FIFOCache {
    constructor(capacity = 20000, options = {}) {
      this.capacity = Math.max(4, capacity | 0);
      const smallFrac = options.smallRatio ?? 0.1;
      this.smallCap = Math.max(1, Math.floor(this.capacity * smallFrac));
      this.mainCap = Math.max(1, this.capacity - this.smallCap);
      this.ghostCap = Math.max(1, Math.floor(this.capacity * (options.ghostRatio ?? 0.9)));

      this._map = new Map();
      this._small = new RingDeque(Math.min(this.smallCap, 1024));
      this._main = new RingDeque(Math.min(this.mainCap, 4096));
      this._ghost = new GhostQueue(this.ghostCap);
      this._smallLen = 0;
      this._mainLen = 0;

      // Lightweight hit/miss/eviction/promotion telemetry
      this.hits = 0;
      this.misses = 0;
      this.evictions = 0;
      this.promotions = 0;
      this.ghostHits = 0;
    }

    get size() { return this._map.size; }

    has(key) { return this._map.has(key); }

    get(key) {
      const node = this._map.get(key);
      if (!node) {
        this.misses++;
        return undefined;
      }
      this.hits++;
      if (node.freq < 3) node.freq++;
      return node.value;
    }

    peek(key) {
      const node = this._map.get(key);
      return node ? node.value : undefined;
    }

    set(key, value) {
      const existing = this._map.get(key);
      if (existing) {
        existing.value = value;
        if (existing.freq < 3) existing.freq++;
        return this;
      }

      if (this._smallLen + this._mainLen >= this.capacity) {
        this._evict();
      }

      const fp = fingerprint64(key);
      const node = { key, value, freq: 0, fp, queue: 0, alive: true };
      this._map.set(key, node);

      if (this._ghost.has(fp)) {
        this._ghost.delete(fp);
        this.ghostHits++;
        this._insertMain(node);
      } else {
        this._insertSmall(node);
      }
      return this;
    }

    delete(key) {
      const node = this._map.get(key);
      if (!node) return false;
      node.alive = false;
      this._map.delete(key);
      if (node.queue === 1) this._smallLen--;
      else if (node.queue === 2) this._mainLen--;
      return true;
    }

    clear() {
      this._map.clear();
      this._small.clear();
      this._main.clear();
      this._ghost.clear();
      this._smallLen = 0;
      this._mainLen = 0;
    }

    stats() {
      const total = this.hits + this.misses;
      return {
        size: this._map.size,
        capacity: this.capacity,
        small: this._smallLen,
        main: this._mainLen,
        ghost: this._ghost.size,
        hits: this.hits,
        misses: this.misses,
        hitRate: total ? this.hits / total : 0,
        promotions: this.promotions,
        ghostHits: this.ghostHits,
        evictions: this.evictions,
      };
    }

    _insertSmall(node) {
      if (this._smallLen >= this.smallCap) this._evictSmall();
      node.queue = 1;
      this._small.push(node);
      this._smallLen++;
    }

    _insertMain(node) {
      if (this._mainLen >= this.mainCap) this._evictMain();
      node.queue = 2;
      this._main.push(node);
      this._mainLen++;
    }

    _evict() {
      if (this._smallLen >= this.smallCap) this._evictSmall();
      else this._evictMain();
    }

    _evictSmall() {
      while (this._small.length > 0) {
        const node = this._small.shift();
        if (!node || !node.alive) continue;
        this._smallLen--;
        if (node.freq > 0) {
          node.freq = 0;
          this.promotions++;
          this._insertMain(node);
          if (this._smallLen < this.smallCap) return;
        } else {
          node.alive = false;
          this._map.delete(node.key);
          this._ghost.add(node.fp);
          this.evictions++;
          return;
        }
      }
      if (this._mainLen > 0) this._evictMain();
    }

    _evictMain() {
      while (this._main.length > 0) {
        const node = this._main.shift();
        if (!node || !node.alive) continue;
        if (node.freq > 0) {
          node.freq--;
          this._main.push(node);
        } else {
          this._mainLen--;
          node.alive = false;
          this._map.delete(node.key);
          this.evictions++;
          return;
        }
      }
    }
  }

  const api = { S3FIFOCache, RingDeque, GhostQueue, fingerprint64 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HD_CACHE = api;
})(globalThis);
